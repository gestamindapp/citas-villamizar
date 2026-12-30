// /api/whatsapp — webhook de Meta: lo que la paciente responde por WhatsApp y si los mensajes llegaron.
// GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…  → Meta comprueba la conexión (WHATSAPP_VERIFY_TOKEN)
// POST (Meta)                                                     → botones "Sí, asistiré" / "Necesito cancelar",
//                                                                   mensajes escritos y estado de los envíos
// Los botones llevan el id de la cita firmado con ADMIN_CLAVE: nadie puede confirmar o cancelar una cita ajena.
// Los textos de las respuestas se editan en el panel (watextos.js).
const { admin, getDb } = require('./_lib/firebase');
const wa = require('./_lib/whatsapp');
const { leerConsultorio } = require('./_lib/consultorio');
const { firma, firmaValida, cuandoTexto, leerTodo } = require('./_lib/confirmacion');
const { regla, cancelarPorPaciente } = require('./_lib/cancelar');
const watextos = require('./_lib/watextos');
const { puedeReprogramar } = require('./_lib/reprogramar');
const bandeja = require('./_lib/bandeja');

const H = 3600000;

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
  // Diagnóstico (sin datos de pacientes): cuándo llegó el último aviso de Meta y si algo falló. Se ve en /estado.
  const diag = { en: admin.firestore.Timestamp.now(), mensajes: 0, estados: 0, error: null };
  try {
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        for (const s of v.statuses || []) { diag.estados++; await estado(db, s).catch((e) => { diag.error = 'estado: ' + e.message; console.error('WA estado', e.message); }); }
        for (const m of v.messages || []) { diag.mensajes++; diag.campos = { mensaje: Object.keys(m).sort(), contacto: Object.keys((v.contacts || [])[0] || {}).sort() }; await mensaje(db, m, req, v.contacts).catch((e) => { diag.error = 'respuesta: ' + e.message; console.error('WA mensaje', e.message); }); }
      }
    }
  } catch (e) { diag.error = e.message; console.error('WA webhook', e); }
  await db.doc('tareas/whatsapp').set(diag.mensajes ? { ultimoMensaje: diag } : { ultimoEstado: diag }, { merge: true }).catch(() => {});
  // Siempre 200: si no, Meta reintenta el mismo aviso muchas veces.
  return res.status(200).json({ ok: true });
};

// ¿Llegó el mensaje? Si falló, se anota en la cita (el panel lo muestra).
async function estado(db, s) {
  const ref = db.doc(`waMensajes/${s.id}`);
  const snap = await ref.get();
  if (!snap.exists) return;
  const { citaId, tipo, limite, chat, msg } = snap.data();
  await ref.update({ estado: s.status });
  // Mensaje de la bandeja (Panel › Mensajes): se marca enviado / entregado / leído / no llegó.
  if (chat && msg) {
    const orden = ['enviado', 'sent', 'delivered', 'read'];
    const m = db.doc(`waChats/${chat}/mensajes/${msg}`);
    const actual = ((await m.get()).data() || {}).estado;
    if (s.status === 'failed' || orden.indexOf(s.status) > orden.indexOf(actual)) await m.update({ estado: s.status }).catch(() => {});
    return;
  }
  const cita = db.doc(`citas/${citaId}`);
  if (s.status === 'failed') {
    const motivo = (s.errors && s.errors[0] && (s.errors[0].error_data && s.errors[0].error_data.details || s.errors[0].title)) || 'sin detalle';
    await cita.update({ [`whatsapp.${tipo}`]: 'no-llego', 'avisos.errores': admin.firestore.FieldValue.arrayUnion(`WhatsApp (${tipo}) no llegó: ${motivo}`) });
  } else if (['delivered', 'read'].includes(s.status)) {
    // Le llegó un mensaje con la hora límite para confirmar: desde ahora su hora se puede liberar si no confirma.
    await cita.update({ [`whatsapp.${tipo}`]: s.status === 'read' ? 'leido' : 'entregado', ...(limite ? { limiteEntregado: true } : {}) });
  }
}

async function mensaje(db, m, req, contactos = []) {
  // Número de la paciente; si usa nombre de usuario en WhatsApp, Meta puede mandar solo su BSUID ("PE.1234…").
  const c0 = contactos.find((c) => c.user_id === m.from_user_id || c.wa_id === m.from) || contactos[0] || {};
  const de = (/^\d{8,15}$/.test(String(m.from || '')) && m.from) || c0.wa_id || m.from_user_id || c0.user_id || m.from;
  if (!de) throw new Error('el aviso de Meta no trajo remitente');
  // Desde que la paciente escribe, WhatsApp deja mandarle mensajes libres durante 24 h.
  await db.doc(`waContactos/${de}`).set({ ultimoEn: admin.firestore.Timestamp.now() }, { merge: true }).catch(() => {});
  const payload = m.type === 'button' ? m.button && m.button.payload
    : m.type === 'interactive' && m.interactive.button_reply ? m.interactive.button_reply.id : null;
  const accion = payload && leerPayload(payload);
  // Bandeja de mensajes: todo lo que escribe queda guardado para leerlo y responderlo desde el panel.
  const perfil = c0.profile && c0.profile.name;
  await bandeja.entrante(db, m, de, perfil, accion && accion.id !== 'prueba' ? accion.id : null).catch((e) => console.error('Bandeja', e.message));
  if (accion) await responderBoton(db, de, accion, req);
  else if (m.type !== 'reaction') await respuestaAutomatica(db, de);
  // Aviso a tu celular si hay mensajes sin leer (como máximo 1 cada X minutos).
  await bandeja.avisar(db).catch((e) => console.error('Aviso bandeja', e.message));
}

// Texto general + indicaciones del servicio, en el mismo orden y con el mismo formato que el correo.
function paraTuCita(info) {
  const partes = [];
  if (info.textoGeneral) partes.push(String(info.textoGeneral).trim());
  for (const i of info.indicaciones || []) partes.push(`*${i.titulo}*\n${String(i.texto || '').trim()}`);
  return partes.join('\n\n') || 'Revisa los detalles en tu correo de confirmación.';
}

// "confirmar.<citaId>.<firma>" → { a, id }
function leerPayload(p) {
  const [a, id, f] = String(p).split('.');
  if (!['confirmar', 'reprogramar', 'cancelar', 'si', 'no'].includes(a) || !id || id.includes('/')) return null;
  return firmaValida(id, 'wa-' + a, f) ? { a, id } : null;
}
const boton = (a, id, titulo) => ({ id: `${a}.${id}.${firma(id, 'wa-' + a)}`, titulo });

// Abre el chat del consultorio con la consulta ya empezada (con el código, si se sabe de qué cita habla).
const enlaceConsultorio = (num, codigo) => `https://wa.me/51${num}?text=${encodeURIComponent(`Hola, tengo una consulta sobre mi cita${codigo ? ' ' + codigo : ''}: `)}`;

async function responderBoton(db, de, { a, id }, req) {
  if (id === 'prueba') return responderPrueba(db, de, a);
  const ref = db.doc(`citas/${id}`);
  const snap = await ref.get();
  const consultorio = await leerConsultorio(db);
  const whatsapp = String(consultorio.whatsapp || '').replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  if (!snap.exists) return wa.enviarTexto(de, `No encontramos esa cita. Escríbenos al ${whatsapp}.`);
  const c = snap.data();
  const valores = {
    nombre: (c.paciente && c.paciente.nombres || '').split(' ')[0], servicio: c.servicioNombre + (c.conConsulta ? ' + consulta' : ''),
    fecha: cuandoTexto(c.inicio.toMillis()), codigo: c.codigo, whatsapp,
  };
  const texto = (k, extra) => watextos.respuesta(db, k, { ...valores, ...extra });
  if (c.estado === 'cancelada' && c.motivoCancelacion === 'sin-confirmar') return wa.enviarEnlace(de, await texto('liberadaTarde'), 'Escribir al consultorio', enlaceConsultorio(consultorio.whatsapp, c.codigo));
  if (c.estado === 'cancelada') return wa.enviarTexto(de, `Tu cita del ${valores.fecha} ya está cancelada.${c.abonoAFavor ? ` Tienes S/ ${c.abonoAFavor} a favor para tu próxima cita.` : ''}`);
  if (c.estado !== 'confirmada' || c.inicio.toMillis() <= Date.now()) return wa.enviarTexto(de, `Esta cita ya no se puede cambiar por aquí. Escríbenos al ${whatsapp}.`);

  if (a === 'confirmar') {
    if (!(c.asistencia && c.asistencia.estado === 'confirmada')) {
      await ref.update({ asistencia: { estado: 'confirmada', en: admin.firestore.FieldValue.serverTimestamp(), via: 'whatsapp' } });
    }
    // Mismo bloque "Para tu cita" del correo: texto general del consultorio + indicaciones del servicio.
    const { info } = await leerTodo(db, id);
    return wa.enviarTexto(de, await texto('gracias', { lugar: info.lugar || consultorio.nombre || '', indicaciones: paraTuCita(info) }));
  }

  if (a === 'reprogramar') {
    const { pagado } = regla(c);
    if (!puedeReprogramar(c, consultorio).ok) return wa.enviarEnlace(de, await texto('reprogramarNo', { horas: Number(consultorio.reprogramarHastaHoras) || 12 }), 'Escribir al consultorio', enlaceConsultorio(consultorio.whatsapp, c.codigo));
    return wa.enviarEnlace(de, await texto('reprogramar', { abono: pagado }), 'Elegir nueva hora', `${wa.base()}/?c=${c.tokenGestion}&r=1`);
  }

  if (a === 'cancelar') {
    const { pagado, aFavor } = regla(c);
    const pregunta = aFavor ? await texto('cancelarConFavor', { abono: aFavor })
      : pagado ? await texto('cancelarSinFavor', { abono: pagado })
      : `¿Confirmas que quieres cancelar tu cita del ${valores.fecha}?`;
    return wa.enviarBotones(de, pregunta, [boton('si', id, 'Sí, cancelar'), boton('no', id, 'No, mantener cita')]);
  }

  if (a === 'no') return wa.enviarTexto(de, await texto('mantener'));

  // a === 'si'
  const r = await cancelarPorPaciente(db, ref, { via: 'whatsapp', req });
  if (!r.ok) return wa.enviarTexto(de, `No se pudo cancelar la cita. Escríbenos al ${whatsapp}.`);
  return wa.enviarTexto(de, r.aFavor ? await texto('canceladaConFavor', { abono: r.aFavor }) : await texto('cancelada'));
}

// Botones de un mensaje de prueba (Panel › WhatsApp › "Enviarme una prueba"): mismas respuestas, sin tocar ninguna cita.
async function responderPrueba(db, de, a) {
  const consultorio = await leerConsultorio(db);
  const whatsapp = String(consultorio.whatsapp || '').replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  const lugar = consultorio.direccion ? consultorio.direccion + (consultorio.referencia ? ` (${consultorio.referencia})` : '') : consultorio.nombre || '';
  const valores = { nombre: 'Prueba', servicio: 'Ecografía morfológica 5D', fecha: 'jueves 10 de diciembre, 9:30 a. m.', codigo: 'PRUEBA', whatsapp, lugar, abono: '105' };
  const texto = async (k, extra) => (await watextos.respuesta(db, k, { ...valores, ...extra })) + '\n\n_(prueba)_';
  if (a === 'confirmar') {
    const indicaciones = paraTuCita({ textoGeneral: consultorio.textoGeneral, indicaciones: [{ titulo: 'Ecografía morfológica 5D (ejemplo)', texto: '- Ven con la vejiga llena.\n- Trae tus ecografías anteriores.' }] });
    return wa.enviarTexto(de, await texto('gracias', { indicaciones }));
  }
  if (a === 'reprogramar') return wa.enviarEnlace(de, await texto('reprogramar'), 'Elegir nueva hora', wa.base());
  if (a === 'cancelar') return wa.enviarBotones(de, await texto('cancelarConFavor'), [boton('si', 'prueba', 'Sí, cancelar'), boton('no', 'prueba', 'No, mantener cita')]);
  if (a === 'no') return wa.enviarTexto(de, await texto('mantener'));
  return wa.enviarTexto(de, await texto('canceladaConFavor'));
}

// Si la paciente escribe algo: con la bandeja apagada se le indica el WhatsApp del consultorio; con la bandeja activa,
// el texto de Panel › WhatsApp › Bandeja. Por número: una vez cada hora con la bandeja apagada
// (si insiste, vuelve a ver a dónde escribir) y una vez cada 12 h con la bandeja activa (para no interrumpir la conversación).
async function respuestaAutomatica(db, de) {
  const ref = db.doc(`waContactos/${de}`);
  const s = await ref.get();
  const espera = ((await bandeja.leerConfig(db)).activa ? 12 : 1) * H;
  if (s.exists && s.data().autoRespuestaEn && s.data().autoRespuestaEn.toMillis() > Date.now() - espera) return;
  // Con la bandeja activa: "te respondemos pronto" (o el horario de atención si escribe fuera de horario).
  if (await bandeja.respuestaAutomatica(db, de)) return ref.set({ autoRespuestaEn: admin.firestore.Timestamp.now() }, { merge: true });
  const consultorio = await leerConsultorio(db);
  const num = String(consultorio.whatsapp || '');
  const texto = await watextos.respuesta(db, 'automatica', { whatsapp: num.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3') });
  const r = await wa.enviarEnlace(de, texto, 'Escribir al consultorio', enlaceConsultorio(num));
  await bandeja.anotarSaliente(db, bandeja.chatId(de), { tipo: 'automatica', texto, waId: r && r.messages && r.messages[0] && r.messages[0].id, por: 'auto' }).catch(() => {});
  // Solo se anota si salió bien: si falló, la próxima vez se vuelve a intentar.
  await ref.set({ autoRespuestaEn: admin.firestore.Timestamp.now() }, { merge: true });
}

module.exports.leerPayload = leerPayload;
