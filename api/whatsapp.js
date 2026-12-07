// /api/whatsapp — webhook de Meta: lo que la paciente responde por WhatsApp y si los mensajes llegaron.
// GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…  → Meta comprueba la conexión (WHATSAPP_VERIFY_TOKEN)
// POST (Meta)                                                     → botones "Sí, asistiré" / "Necesito cancelar",
//                                                                   mensajes escritos y estado de los envíos
// Los botones llevan el id de la cita firmado con ADMIN_CLAVE: nadie puede confirmar o cancelar una cita ajena.
const { admin, getDb } = require('./_lib/firebase');
const wa = require('./_lib/whatsapp');
const { leerConsultorio } = require('./_lib/consultorio');
const { firma, firmaValida, cuandoTexto } = require('./_lib/confirmacion');
const { regla, cancelarPorPaciente } = require('./_lib/cancelar');

const H = 3600000;
// "9:30 a. m." ya termina en punto: no se agrega otro.
const fin = (t) => (/\.$/.test(t) ? t : t + '.');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    const q = req.query || {};
    const esperado = process.env.WHATSAPP_VERIFY_TOKEN;
    if (q['hub.mode'] === 'subscribe' && esperado && q['hub.verify_token'] === esperado) return res.status(200).send(String(q['hub.challenge'] || ''));
    return res.status(403).send('No autorizado');
  }
  if (req.method !== 'POST') return res.status(405).send('');
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const db = getDb();
  try {
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        for (const s of v.statuses || []) await estado(db, s).catch((e) => console.error('WA estado', e.message));
        for (const m of v.messages || []) await mensaje(db, m, req).catch((e) => console.error('WA mensaje', e.message));
      }
    }
  } catch (e) { console.error('WA webhook', e); }
  // Siempre 200: si no, Meta reintenta el mismo aviso muchas veces.
  return res.status(200).json({ ok: true });
};

// ¿Llegó el mensaje? Si falló, se anota en la cita (el panel lo muestra).
async function estado(db, s) {
  const ref = db.doc(`waMensajes/${s.id}`);
  const snap = await ref.get();
  if (!snap.exists) return;
  const { citaId, tipo } = snap.data();
  await ref.update({ estado: s.status });
  const cita = db.doc(`citas/${citaId}`);
  if (s.status === 'failed') {
    const motivo = (s.errors && s.errors[0] && (s.errors[0].error_data && s.errors[0].error_data.details || s.errors[0].title)) || 'sin detalle';
    await cita.update({ [`whatsapp.${tipo}`]: 'no-llego', 'avisos.errores': admin.firestore.FieldValue.arrayUnion(`WhatsApp (${tipo}) no llegó: ${motivo}`) });
  } else if (['delivered', 'read'].includes(s.status)) {
    await cita.update({ [`whatsapp.${tipo}`]: s.status === 'read' ? 'leido' : 'entregado' });
  }
}

async function mensaje(db, m, req) {
  const de = m.from;
  const payload = m.type === 'button' ? m.button && m.button.payload
    : m.type === 'interactive' && m.interactive.button_reply ? m.interactive.button_reply.id : null;
  const accion = payload && leerPayload(payload);
  if (accion) return responderBoton(db, de, accion, req);
  return respuestaAutomatica(db, de);
}

// "confirmar.<citaId>.<firma>" → { a, id }
function leerPayload(p) {
  const [a, id, f] = String(p).split('.');
  if (!['confirmar', 'cancelar', 'si', 'no'].includes(a) || !id || id.includes('/')) return null;
  return firmaValida(id, 'wa-' + a, f) ? { a, id } : null;
}
const boton = (a, id, titulo) => ({ id: `${a}.${id}.${firma(id, 'wa-' + a)}`, titulo });

async function responderBoton(db, de, { a, id }, req) {
  const ref = db.doc(`citas/${id}`);
  const snap = await ref.get();
  if (!snap.exists) return wa.enviarTexto(de, 'No encontramos esa cita. Si necesitas ayuda, escríbenos al consultorio.');
  const c = snap.data();
  const nombre = (c.paciente && c.paciente.nombres || '').split(' ')[0];
  const cuando = cuandoTexto(c.inicio.toMillis());
  if (c.estado === 'cancelada') return wa.enviarTexto(de, `Tu cita del ${cuando} ya está cancelada.${c.abonoAFavor ? ` Tienes S/ ${c.abonoAFavor} a favor para tu próxima cita.` : ''}`);
  if (c.estado !== 'confirmada' || c.inicio.toMillis() <= Date.now()) return wa.enviarTexto(de, 'Esta cita ya no se puede cambiar por aquí. Escríbenos al consultorio.');

  if (a === 'confirmar') {
    if (!(c.asistencia && c.asistencia.estado === 'confirmada')) {
      await ref.update({ asistencia: { estado: 'confirmada', en: admin.firestore.FieldValue.serverTimestamp(), via: 'whatsapp' } });
    }
    return wa.enviarTexto(de, `¡Gracias, ${nombre}! Te esperamos el ${fin(cuando)}`);
  }

  if (a === 'cancelar') {
    const { pagado, aFavor } = regla(c);
    const texto = aFavor
      ? `Entendido. Como faltan *más de 24 horas*, tu abono de S/ ${aFavor} queda *a tu favor* para tu próxima cita.\n\n¿Confirmas que quieres cancelar tu cita del ${cuando}?`
      : `Faltan *menos de 24 horas* para tu cita. Según la regla que aceptaste al pagar, ${pagado ? `el abono de S/ ${pagado} no se devuelve` : 'no hay abono a favor'}.\n\n¿Igual quieres cancelar tu cita del ${cuando}?`;
    return wa.enviarBotones(de, texto, [boton('si', id, 'Sí, cancelar'), boton('no', id, 'No, mantener cita')]);
  }

  if (a === 'no') return wa.enviarTexto(de, `¡Perfecto! Mantenemos tu cita del ${fin(cuando)} Te esperamos.`);

  // a === 'si'
  const r = await cancelarPorPaciente(db, ref, { via: 'whatsapp', req });
  if (!r.ok) return wa.enviarTexto(de, 'No se pudo cancelar la cita. Escríbenos al consultorio.');
  return wa.enviarTexto(de, `Listo, tu cita fue cancelada.${r.aFavor ? ` Tienes S/ ${r.aFavor} a favor: cuando vuelvas a reservar con tu documento, se descontará solo.` : ''} Gracias por avisarnos.`);
}

// Si la paciente escribe algo: se le indica el WhatsApp del consultorio (una vez cada 12 h por número).
async function respuestaAutomatica(db, de) {
  const ref = db.doc(`waContactos/${de}`);
  const ahora = Date.now();
  const enviar = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (s.exists && s.data().autoEn && s.data().autoEn.toMillis() > ahora - 12 * H) return false;
    tx.set(ref, { autoEn: admin.firestore.Timestamp.fromMillis(ahora) }, { merge: true });
    return true;
  });
  if (!enviar) return;
  const consultorio = await leerConsultorio(db);
  const num = String(consultorio.whatsapp || '');
  return wa.enviarEnlace(de,
    `Hola. Este número solo envía avisos de citas y no lee mensajes.\n\nPara cualquier consulta, escríbenos al *${num.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')}*.`,
    'Escribir al consultorio', `https://wa.me/51${num}`);
}

module.exports.leerPayload = leerPayload;
