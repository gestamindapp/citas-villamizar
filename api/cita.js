// /api/cita — lo que hace la paciente desde el correo de recordatorio, y la tarea horaria de recordatorios.
// GET  ?t=<token>&a=confirmar|cancelar → página para confirmar asistencia o cancelar (nada cambia sin tocar el botón)
// POST t, a                                → hace el cambio
// GET  ?tarea=bandeja                    → aviso al doctor de mensajes sin leer en la bandeja (cada 15 min)
// GET  ?tarea=recordatorios              → libera las horas sin confirmar y envía los recordatorios que tocan (cada hora; no hace nada dos veces)
const { admin, getDb } = require('./_lib/firebase');
const { esc } = require('./_lib/correo');
const { cuandoTexto } = require('./_lib/confirmacion');
const { enviarRecordatorios } = require('./_lib/recordatorios');
const { liberarSinConfirmar } = require('./_lib/liberar');
const { avisar: avisarBandeja } = require('./_lib/bandeja');
const { regla: reglaCancelar, cancelarPorPaciente } = require('./_lib/cancelar');

function pagina(titulo, cuerpo) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(titulo)}</title>
<style>body{margin:0;background:#F5F9FB;font:16px/1.5 Arial,Helvetica,sans-serif;color:#33322F}main{max-width:460px;margin:0 auto;padding:24px 16px}
.card{background:#fff;border:1px solid #E7EBEC;border-radius:16px;padding:20px}h1{font-size:22px;margin:0 0 12px}p{margin:8px 0}
.cita{background:#F5F9FB;border-radius:12px;padding:12px 14px;margin:10px 0}
.ok{background:#EAF5EE;color:#1E5F38;border-radius:12px;padding:12px 14px;margin:10px 0}.warn{background:#FDF3E1;color:#7A4F08;border-radius:12px;padding:12px 14px;margin:10px 0}
button,.btn{display:block;width:100%;margin-top:12px;padding:14px;border:0;border-radius:12px;font:bold 16px Arial,sans-serif;cursor:pointer;text-align:center;text-decoration:none;box-sizing:border-box}
.azul{background:#3B7A91;color:#fff}.rojo{background:#a52f22;color:#fff}.gris{background:#fff;border:1.5px solid #85B2C4;color:#3B7A91}.s{color:#5A5A59;font-size:14px}</style></head>
<body><main><div class="card">${cuerpo}</div></main></body></html>`;
}

async function buscar(db, t) {
  if (!t || typeof t !== 'string' || t.length < 20 || t.length > 40) return null;
  const snap = await db.collection('citas').where('tokenGestion', '==', t).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const db = getDb();
  try {
    // Aviso de mensajes sin leer de la bandeja (GitHub Actions cada 15 min; la app respeta la frecuencia elegida).
    if (req.query && req.query.tarea === 'bandeja') return res.status(200).json({ ok: true, ...(await avisarBandeja(db)) });
    if (req.query && req.query.tarea === 'recordatorios') {
      // Primero se liberan las horas sin confirmar (así no sale un recordatorio a una cita que se libera).
      const liberadas = await liberarSinConfirmar(db, req).catch((e) => ({ error: e.message }));
      const r = await enviarRecordatorios(db, req);
      const bandeja = await avisarBandeja(db).catch((e) => ({ error: e.message }));
      return res.status(200).json({ ok: true, ...r, liberadas, bandeja });
    }

    res.setHeader('content-type', 'text/html; charset=utf-8');
    const q = req.method === 'POST' ? (typeof req.body === 'string' ? Object.fromEntries(new URLSearchParams(req.body)) : req.body || {}) : req.query;
    const { t, a } = q;
    if (!['confirmar', 'cancelar'].includes(a)) return res.status(400).send(pagina('Enlace no válido', '<h1>Enlace no válido</h1><p>Abre el botón directamente desde tu correo.</p>'));
    const d = await buscar(db, t);
    if (!d) return res.status(404).send(pagina('Cita no encontrada', '<h1>No encontramos tu cita</h1><p>Revisa el enlace de tu correo o escríbenos por WhatsApp.</p>'));
    const c = d.data();
    const ahora = Date.now();
    const inicio = c.inicio.toMillis();
    const nombre = esc((c.paciente.nombres || '').split(' ')[0]);
    const resumen = `<div class="cita"><strong>${esc(c.servicioNombre)}${c.conConsulta ? ' + consulta' : ''}</strong><br>${esc(cuandoTexto(inicio))}<br><span class="s">Código ${esc(c.codigo)}</span></div>`;
    const verCita = `<a class="btn gris" href="/?c=${encodeURIComponent(t)}">Ver mi cita e indicaciones</a>`;

    if (c.estado === 'cancelada' && c.motivoCancelacion === 'sin-confirmar') return res.send(pagina('Hora liberada', `<h1>Tu hora se liberó</h1>${resumen}<div class="warn">No recibimos tu confirmación a tiempo y la hora quedó libre para otra paciente.</div><p>Si fue un error, escríbenos por WhatsApp y vemos cómo ayudarte.</p>`));
    if (c.estado === 'cancelada') return res.send(pagina('Cita cancelada', `<h1>Esta cita ya está cancelada</h1>${resumen}${c.abonoAFavor ? `<div class="ok">Tienes <strong>S/ ${esc(c.abonoAFavor)}</strong> a favor para tu próxima cita.</div>` : ''}<a class="btn azul" href="/">Reservar una cita</a>`));
    if (c.estado !== 'confirmada') return res.send(pagina('Cita', `<h1>Esta cita aún no está confirmada</h1>${resumen}${verCita}`));
    if (inicio <= ahora) return res.send(pagina('Cita', `<h1>La hora de esta cita ya pasó</h1>${resumen}`));

    const { pagado, aFavor } = reglaCancelar(c, ahora);
    const form = (clase, texto, extra = '') => `<form method="post" ${extra}><input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="a" value="${esc(a)}"><button class="${clase}" type="submit">${texto}</button></form>`;

    // ----- Confirmar asistencia -----
    if (a === 'confirmar') {
      if (req.method !== 'POST' && !(c.asistencia && c.asistencia.estado === 'confirmada')) {
        // Se envía sola al abrir (un toque menos). Los lectores de correo que abren enlaces no ejecutan JavaScript.
        return res.send(pagina('Confirmar asistencia', `<h1>Confirmando tu asistencia…</h1>${resumen}${form('azul', '✓ Sí, confirmo que asistiré', 'id="f"')}<script>document.getElementById('f').submit()</script>`));
      }
      if (!(c.asistencia && c.asistencia.estado === 'confirmada')) {
        await d.ref.update({ asistencia: { estado: 'confirmada', en: admin.firestore.FieldValue.serverTimestamp(), via: 'correo' } });
      }
      return res.send(pagina('¡Gracias!', `<h1>✓ ¡Gracias, ${nombre}!</h1><p>Te esperamos el <strong>${esc(cuandoTexto(inicio))}</strong>.</p>${verCita}`));
    }

    // ----- Cancelar -----
    const regla = aFavor
      ? `<div class="ok">Faltan más de 24 horas: tu abono de <strong>S/ ${esc(aFavor)}</strong> queda guardado para tu próxima cita. Cuando vuelvas a reservar con tu documento, se usará solo.</div>`
      : `<div class="warn">Faltan menos de 24 horas: según la regla que aceptaste al pagar, ${pagado ? `el abono de <strong>S/ ${esc(pagado)}</strong> no se devuelve` : 'no hay abono a favor'}.</div>`;
    if (req.method !== 'POST') {
      return res.send(pagina('¿Cancelar tu cita?', `<h1>¿Cancelar tu cita?</h1>${resumen}${regla}${form('rojo', 'Sí, cancelar mi cita')}<a class="btn gris" href="/?c=${encodeURIComponent(t)}">No, mantener mi cita</a>`));
    }
    await cancelarPorPaciente(db, d.ref, { via: 'correo', req });
    return res.send(pagina('Cita cancelada', `<h1>Tu cita fue cancelada</h1>${resumen}${aFavor ? `<div class="ok">Tienes <strong>S/ ${esc(aFavor)}</strong> a favor para tu próxima cita.</div>` : ''}<p class="s">Gracias por avisarnos con tiempo. La hora quedó libre para otra paciente.</p><a class="btn azul" href="/">Reservar otra cita</a>`));
  } catch (e) {
    console.error(e);
    res.status(500).send(pagina('Error', `<h1>No se pudo completar</h1><p>Inténtalo de nuevo o escríbenos por WhatsApp.</p>`));
  }
};
