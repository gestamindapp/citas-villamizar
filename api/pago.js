// /api/pago — botones del correo al consultorio: "Pago recibido" y "No llegó · cancelar cita".
// GET muestra una página para confirmar (los correos a veces abren los enlaces solos; así nada cambia sin tocar el botón).
// POST hace el cambio. Los enlaces van firmados con ADMIN_CLAVE.
const { admin, getDb } = require('./_lib/firebase');
const { firmaValida, alPagoRecibido, alCancelar, cuandoTexto } = require('./_lib/confirmacion');
const { esc } = require('./_lib/correo');

function pagina(titulo, cuerpo) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(titulo)}</title>
<style>body{margin:0;background:#F6F8F9;font:16px/1.5 Arial,Helvetica,sans-serif;color:#33322F}main{max-width:460px;margin:0 auto;padding:24px 16px}
.card{background:#fff;border:1px solid #E7EBEC;border-radius:16px;padding:20px}h1{font-size:21px;margin:0 0 10px}p{margin:8px 0}
button,.btn{display:block;width:100%;margin-top:14px;padding:14px;border:0;border-radius:12px;font:bold 16px Arial,sans-serif;cursor:pointer;text-align:center;text-decoration:none}
.azul{background:#3B7A91;color:#fff}.rojo{background:#a52f22;color:#fff}.gris{background:#fff;border:1.5px solid #E7EBEC;color:#3B7A91}.s{color:#5A5A59;font-size:14px}
img{max-width:100%;border-radius:10px;border:1px solid #E7EBEC;margin-top:10px}</style></head><body><main><div class="card">${cuerpo}</div></main></body></html>`;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('content-type', 'text/html; charset=utf-8');
  const q = req.method === 'POST' ? (typeof req.body === 'string' ? Object.fromEntries(new URLSearchParams(req.body)) : req.body || {}) : req.query;
  const { id, a, f } = q;
  if (!id || typeof id !== 'string' || id.includes('/') || !['recibido', 'nollego'].includes(a) || !firmaValida(id, a, f)) {
    return res.status(400).send(pagina('Enlace no válido', '<h1>Enlace no válido</h1><p>Abre el botón directamente desde el correo, o revisa la cita en el panel.</p><a class="btn gris" href="/panel">Ir al panel</a>'));
  }
  try {
    const db = getDb();
    const ref = db.doc(`citas/${id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).send(pagina('Cita no encontrada', '<h1>Cita no encontrada</h1>'));
    const c = snap.data();
    const p = c.paciente || {};
    const quien = `${esc(p.nombres)} ${esc(p.apellidos)}`;
    const resumen = `<p><strong>${quien}</strong><br>${esc(c.servicioNombre)} · ${esc(cuandoTexto(c.inicio.toMillis()))}<br>Abono S/ ${esc(c.pago ? c.pago.monto : c.abono)} · Op. ${esc(c.pago ? c.pago.operacion : '—')} · ${esc(c.codigo)}</p>`;

    if (c.estado === 'cancelada') return res.send(pagina('Cita cancelada', `<h1>Esta cita ya está cancelada</h1>${resumen}<a class="btn gris" href="/panel">Ir al panel</a>`));
    if (c.pago && c.pago.revision === 'recibido' && a === 'recibido') return res.send(pagina('Listo', `<h1>✓ Pago ya marcado como recibido</h1>${resumen}<a class="btn gris" href="/panel">Ir al panel</a>`));

    if (req.method !== 'POST') {
      const form = (clase, texto) => `<form method="post"><input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="a" value="${esc(a)}"><input type="hidden" name="f" value="${esc(f)}"><button class="${clase}" type="submit">${texto}</button></form>`;
      const pagoSnap = await db.doc(`pagos/${id}`).get();
      const captura = pagoSnap.exists && /^data:image\/(jpeg|png|webp);base64,/.test(pagoSnap.data().captura || '') ? `<img src="${pagoSnap.data().captura}" alt="Captura del pago">` : '';
      return res.send(a === 'recibido'
        ? pagina('Pago recibido', `<h1>¿Confirmas que recibiste el pago?</h1>${resumen}${form('azul', '✓ Sí, el pago llegó')}${captura}`)
        : pagina('No llegó', `<h1>¿El pago no llegó?</h1>${resumen}<p class="s">Se cancelará la cita, la hora quedará libre y se avisará a la paciente por correo${p.correo ? '' : ' (no dejó correo: avísale por WhatsApp)'}.</p>${form('rojo', '✗ Sí, cancelar la cita')}${captura}`));
    }

    const marca = admin.firestore.FieldValue.serverTimestamp();
    if (a === 'recibido') {
      await ref.update({ 'pago.revision': 'recibido', 'pago.revisadoEn': marca });
      await alPagoRecibido(db, id).catch(() => {});
      return res.send(pagina('Listo', `<h1>✓ Pago recibido</h1>${resumen}<p class="s">En tu Google Calendar la cita pasó a verde.</p><a class="btn gris" href="/panel">Ir al panel</a>`));
    }
    await ref.update({ estado: 'cancelada', canceladaEn: marca, motivoCancelacion: 'pago-no-llego', 'pago.revision': 'no-llego', 'pago.revisadoEn': marca });
    await alCancelar(db, id, { pagoNoLlego: true }).catch(() => {});
    const wa = p.celular ? `<a class="btn gris" href="https://wa.me/51${esc(p.celular)}" target="_blank" rel="noopener">Escribirle por WhatsApp</a>` : '';
    return res.send(pagina('Cita cancelada', `<h1>Cita cancelada</h1>${resumen}<p class="s">La hora quedó libre${p.correo ? ' y le avisamos por correo' : ''}.</p>${wa}<a class="btn gris" href="/panel">Ir al panel</a>`));
  } catch (e) {
    console.error(e);
    res.status(500).send(pagina('Error', `<h1>No se pudo completar</h1><p>${esc(e.message)}</p>`));
  }
};
