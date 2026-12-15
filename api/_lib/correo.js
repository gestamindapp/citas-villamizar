// Correos desde el Gmail del consultorio, con una "contraseña de aplicación".
// Variables en Vercel: GMAIL_USUARIO (ej. ginecologodanielvillamizar@gmail.com) y GMAIL_CLAVE_APP (16 letras).
const nodemailer = require('nodemailer');
const Formato = require('../../js/formato.js');
const fmt = (t) => Formato.html(t, 'margin:4px 0;padding-left:18px');

let transporte = null;
const configurado = () => !!(process.env.GMAIL_USUARIO && process.env.GMAIL_CLAVE_APP);

function transportar() {
  if (!transporte) {
    transporte = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.GMAIL_USUARIO, pass: process.env.GMAIL_CLAVE_APP.replace(/\s/g, '') },
    });
  }
  return transporte;
}

// Para /api/salud: entra a Gmail sin enviar nada.
async function probar() {
  if (!configurado()) return { ok: false, error: 'falta GMAIL_USUARIO y GMAIL_CLAVE_APP' };
  try { await transportar().verify(); return { ok: true }; }
  catch (e) { return { ok: false, error: /535|Username and Password|BadCredentials/i.test(e.message) ? 'Gmail rechazó la contraseña de aplicación: revisa GMAIL_USUARIO y GMAIL_CLAVE_APP en Vercel.' : 'Gmail: ' + e.message }; }
}

function enviar({ para, asunto, html, texto, adjuntos, nombre }) {
  if (!configurado()) throw new Error('Faltan GMAIL_USUARIO y GMAIL_CLAVE_APP en Vercel.');
  return transportar().sendMail({
    from: { name: nombre || 'Consultorio', address: process.env.GMAIL_USUARIO },
    to: para, subject: asunto, html, text: texto, attachments: adjuntos,
  });
}

// ---------- Plantillas ----------
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const AZUL = '#3B7A91';

function marco(titulo, cuerpo) {
  return `<!doctype html><html><body style="margin:0;background:#F5F9FB;font-family:Arial,Helvetica,sans-serif;color:#33322F">
<div style="max-width:560px;margin:0 auto;padding:20px 14px">
<div style="background:#fff;border:1px solid #E7EBEC;border-radius:14px;padding:22px">
<h1 style="margin:0 0 14px;font-size:21px;color:#2b2b2a">${esc(titulo)}</h1>
${cuerpo}
</div></div></body></html>`;
}
const filas = (pares) => `<table style="width:100%;border-collapse:collapse;font-size:15px">${pares.filter(Boolean).map(([k, v]) =>
  `<tr><td style="padding:7px 0;border-top:1px solid #EEF2F4;color:#5A5A59;width:42%">${esc(k)}</td><td style="padding:7px 0;border-top:1px solid #EEF2F4;font-weight:bold">${esc(v)}</td></tr>`).join('')}</table>`;
const boton = (url, txt, color = AZUL, borde = false) => borde
  ? `<a href="${esc(url)}" style="display:block;margin-top:10px;padding:13px;border-radius:10px;border:2px solid ${color};color:${color};text-align:center;font-weight:bold;text-decoration:none">${esc(txt)}</a>`
  : `<a href="${esc(url)}" style="display:block;margin-top:10px;padding:13px;border-radius:10px;background:${color};color:#fff;text-align:center;font-weight:bold;text-decoration:none">${esc(txt)}</a>`;
const parrafo = (t, extra = '') => `<p style="margin:12px 0 0;font-size:15px;line-height:1.5;${extra}">${t}</p>`;

// c: { paciente, servicio, cuando, lugar, mapsUrl, codigo, abono, precio, resto, operacion, celular, documento, edad, eg, indicaciones, textoGeneral, whatsapp }
function correoDoctor(c, enlaces) {
  const alerta = c.alertas && c.alertas.length
    ? `<div style="margin:0 0 14px;background:#FDF3E1;color:#7A4F08;border-radius:10px;padding:12px 14px;font-size:14px;line-height:1.5"><strong>⚠ Revisar con cuidado</strong><ul style="margin:6px 0 0;padding-left:18px">${c.alertas.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>`
    : (c.lectura ? `<div style="margin:0 0 14px;background:#EAF5EE;color:#1E5F38;border-radius:10px;padding:10px 14px;font-size:14px">✓ La captura coincide: monto, fecha, nombre y n.º de operación.</div>` : '');
  const cuerpo = alerta + filas([
    ['Paciente', c.paciente],
    ['Documento · edad', [c.documento, c.edad != null ? `${c.edad} años` : null].filter(Boolean).join(' · ')],
    ['Celular', c.celular],
    ['Servicio', c.servicio],
    ['Fecha y hora', c.cuando],
    c.eg ? ['Semanas ese día', c.eg] : null,
    ['Abono declarado', `S/ ${c.abono}` + (c.precio != null ? ` (total S/ ${c.precio})` : '')],
    ['N.º de operación', c.operacion],
    ['Código', c.codigo],
  ]) + parrafo('La captura del pago va adjunta. Revisa en tu app que llegó. <strong>Si todo está bien, no tienes que hacer nada.</strong>')
    + boton(enlaces.recibido, '✓ Pago recibido')
    + boton(enlaces.noLlego, '✗ No llegó · cancelar cita', '#a52f22', true)
    + parrafo('"No llegó" cancela la cita, libera la hora y avisa a la paciente por correo.', 'font-size:13px;color:#5A5A59')
    + parrafo(`${enlaces.calendario ? 'Ya está en tu Google Calendar. · ' : ''}<a href="${esc(enlaces.panel)}" style="color:${AZUL}">Ver en el panel</a>`, 'font-size:13px;color:#5A5A59');
  return marco('Nueva cita confirmada', cuerpo);
}

function correoPaciente(c) {
  const ind = (c.indicaciones || []).map((i) => `<li style="margin-top:8px"><strong>${esc(i.titulo)}</strong><br>${fmt(i.texto)}</li>`).join('');
  const cuerpo = parrafo(`Hola ${esc(c.nombre)}, ${c.abono ? 'recibimos tu abono y ' : ''}tu cita está <strong>confirmada</strong>.`, 'margin-top:0')
    + `<div style="margin-top:12px">${filas([
      ['Servicio', c.servicio],
      ['Fecha y hora', c.cuando],
      c.lugar ? ['Lugar', c.lugar] : null,
      c.abono ? ['Abono pagado', `S/ ${c.abono}`] : null,
      c.saldoUsado ? ['Abono a favor usado', `S/ ${c.saldoUsado}`] : null,
      c.resto != null ? ['Pagas el día de tu cita', `S/ ${c.resto}`] : null,
      ['Código', c.codigo],
    ])}</div>`
    + (c.mapsUrl ? boton(c.mapsUrl, 'Cómo llegar (Google Maps)', AZUL, true) : '')
    + (c.calendarioUrl ? boton(c.calendarioUrl, 'Guardar en mi calendario') : '')
    + (ind || c.textoGeneral ? `<div style="margin-top:16px;background:#FDECEF;border-radius:10px;padding:12px 14px;font-size:14px;line-height:1.5"><strong>Para tu cita</strong>${c.textoGeneral ? `<div style="margin-top:4px">${fmt(c.textoGeneral)}</div>` : ''}${ind ? `<ul style="margin:6px 0 0;padding-left:0;list-style:none">${ind}</ul>` : ''}</div>` : '')
    + (c.politica ? `<div style="margin:12px 0 0;font-size:13px;line-height:1.5;color:#5A5A59"><strong>Si necesitas cancelar</strong><br>${fmt(c.politica)}</div>` : '')
    + parrafo(`¿Dudas o cambios? Escríbenos por WhatsApp al ${esc(c.whatsapp)}.`, 'font-size:13px;color:#5A5A59');
  return marco('¡Tu cita está confirmada!', cuerpo);
}

function correoPagoNoLlego(c) {
  const cuerpo = parrafo(`Hola ${esc(c.nombre)}, no pudimos verificar tu abono de <strong>S/ ${esc(c.abono)}</strong> (operación ${esc(c.operacion)}).`, 'margin-top:0')
    + parrafo(`Por eso tu cita de <strong>${esc(c.servicio)}</strong> del <strong>${esc(c.cuando)}</strong> fue cancelada y la hora quedó libre.`)
    + parrafo(`Si crees que es un error, escríbenos por WhatsApp al ${esc(c.whatsapp)} con la captura de tu pago y lo revisamos.`)
    + (c.waUrl ? boton(c.waUrl, 'Escribir por WhatsApp', '#1E7F45') : '');
  return marco('No pudimos verificar tu abono', cuerpo);
}

// Bloque "Para tu cita" (texto general + indicaciones), reutilizado en los recordatorios.
function paraTuCita(c) {
  const ind = (c.indicaciones || []).map((i) => `<li style="margin-top:8px"><strong>${esc(i.titulo)}</strong><br>${fmt(i.texto)}</li>`).join('');
  if (!ind && !c.textoGeneral) return '';
  return `<div style="margin-top:14px;background:#FDECEF;border-radius:10px;padding:12px 14px;font-size:14px;line-height:1.5"><strong>Para tu cita</strong>${c.textoGeneral ? `<div style="margin-top:4px">${fmt(c.textoGeneral)}</div>` : ''}${ind ? `<ul style="margin:6px 0 0;padding-left:0;list-style:none">${ind}</ul>` : ''}</div>`;
}
const datosCita = (c) => `<div style="margin-top:12px;background:#F5F9FB;border-radius:10px;padding:12px 14px;font-size:15px;line-height:1.5"><strong>${esc(c.cuandoMayus)}</strong><br>${esc(c.servicio)}${c.lugar ? `<br>${esc(c.lugar)}` : ''}<br><span style="font-size:13px;color:#5A5A59">Código ${esc(c.codigo)}${c.resto ? ` · Pagas el día de tu cita: <strong>S/ ${esc(c.resto)}</strong>` : ''}</span></div>`;

// Recordatorio 24 h antes, con "Confirmo" y "Necesito cancelar"
function correoRecordatorio24(c, enlaces) {
  const cuerpo = parrafo(`Hola ${esc(c.nombre)}, te recordamos tu cita: <strong>${esc(c.cuandoRelativo)}</strong>.`, 'margin-top:0')
    + datosCita(c)
    + parrafo('<strong>¿Podrás asistir?</strong>')
    + limiteAviso(enlaces.limite)
    + boton(enlaces.confirmar, '✓ Sí, confirmo que asistiré')
    + (enlaces.reprogramar ? boton(enlaces.reprogramar, 'Necesito reprogramar', AZUL, true) : '')
    + boton(enlaces.cancelar, 'Necesito cancelar', '#a52f22', true)
    + (c.mapsUrl ? boton(c.mapsUrl, 'Cómo llegar (Google Maps)', AZUL, true) : '')
    + paraTuCita(c)
    + parrafo(enlaces.reprogramar ? `Puedes cambiar tu cita una sola vez, hasta ${esc(enlaces.horas || 12)} horas antes.` : `¿Prefieres cambiar de fecha? Escríbenos por WhatsApp al ${esc(c.whatsapp)}.`, 'font-size:13px;color:#5A5A59');
  return marco(/^mañana/.test(c.cuandoRelativo) ? 'Mañana es tu cita' : /^hoy/.test(c.cuandoRelativo) ? 'Hoy es tu cita' : 'Recordatorio de tu cita', cuerpo);
}

// Hora límite para confirmar (si la regla está activa y la paciente aún no confirma).
const limiteAviso = (limite) => (limite
  ? `<div style="margin-top:10px;background:#FDF3E1;color:#7A4F08;border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.5">Confirma antes del <strong>${esc(limite)}</strong>. Si no confirmas, tu hora se liberará para otra paciente y el abono no se devuelve.</div>`
  : '');

// Recordatorio 12 h antes (sin cancelar). Si aún no confirma y hay hora límite: aviso + botón para confirmar.
function correoRecordatorio12(c, { confirmar, limite } = {}) {
  const cuerpo = parrafo(`Hola ${esc(c.nombre)}, te esperamos <strong>${esc(c.cuandoRelativo)}</strong>.`, 'margin-top:0')
    + datosCita(c)
    + (confirmar && limite ? limiteAviso(limite) + boton(confirmar, '✓ Sí, confirmo que asistiré') : '')
    + (c.mapsUrl ? boton(c.mapsUrl, 'Cómo llegar (Google Maps)', AZUL, true) : '')
    + paraTuCita(c)
    + parrafo(`¿Un imprevisto? Escríbenos por WhatsApp al ${esc(c.whatsapp)}.`, 'font-size:13px;color:#5A5A59');
  return marco('Te esperamos', cuerpo);
}

// Aviso al consultorio: la paciente canceló
function correoCancelo(c, { aFavor, panel }) {
  const cuerpo = filas([
    ['Paciente', c.paciente], ['Celular', c.celular], ['Servicio', c.servicio], ['Fecha y hora', c.cuando], ['Código', c.codigo],
    ['Abono', aFavor ? `S/ ${aFavor} queda a favor para su próxima cita` : 'No se devuelve (canceló con menos de 24 h)'],
  ]) + parrafo('La hora quedó libre y se borró de tu Google Calendar.') + parrafo(`<a href="${esc(panel)}" style="color:${AZUL}">Ver en el panel</a>`, 'font-size:13px');
  return marco('Una paciente canceló su cita', cuerpo);
}

// Hora liberada porque la paciente no confirmó a tiempo: a ella o al consultorio.
function correoLiberada(c, { paraPaciente, panel } = {}) {
  if (paraPaciente) {
    const cuerpo = parrafo(`Hola ${esc(c.nombre)}, como no recibimos la confirmación de tu cita, liberamos tu hora para otra paciente.`, 'margin-top:0')
      + datosCita(c)
      + parrafo(`Según la regla que aceptaste al pagar, el abono no se devuelve. Si fue un error, escríbenos por WhatsApp al ${esc(c.whatsapp)} y vemos cómo ayudarte.`);
    return marco('Tu hora se liberó', cuerpo);
  }
  const cuerpo = filas([['Paciente', c.paciente], ['Celular', c.celular], ['Servicio', c.servicio], ['Fecha y hora', c.cuando], ['Código', c.codigo], ['Abono', 'No se devuelve (no confirmó a tiempo)']])
    + parrafo('La paciente no confirmó su asistencia a tiempo. La hora quedó libre y se borró de tu Google Calendar. Si te escribe, puedes usar "Recuperar cita" en el panel mientras la hora siga libre.')
    + parrafo(`<a href="${esc(panel)}" style="color:${AZUL}">Ver en el panel</a>`, 'font-size:13px');
  return marco('Hora liberada: la paciente no confirmó', cuerpo);
}

// Cita reprogramada por la paciente: a ella (paraPaciente) o al consultorio.
function correoReprogramada(c, { anterior, paraPaciente, panel }) {
  const cuerpo = parrafo(paraPaciente ? `Hola ${esc(c.nombre)}, tu cita cambió de fecha. Mantiene tu abono y tu código.` : `${esc(c.paciente)} cambió su cita desde la app.`, 'margin-top:0')
    + `<div style="margin-top:12px">${filas([
      ['Nueva fecha y hora', c.cuando],
      ['Antes', anterior],
      ['Servicio', c.servicio],
      c.lugar && paraPaciente ? ['Lugar', c.lugar] : null,
      !paraPaciente ? ['Celular', c.celular] : null,
      c.resto != null ? ['Pagas el día de tu cita', `S/ ${c.resto}`] : null,
      ['Código', c.codigo],
    ])}</div>`
    + (paraPaciente
      ? (c.mapsUrl ? boton(c.mapsUrl, 'Cómo llegar (Google Maps)', AZUL, true) : '') + (c.calendarioUrl ? boton(c.calendarioUrl, 'Guardar en mi calendario') : '') + paraTuCita(c)
        + parrafo(`Ya no puedes cambiarla otra vez desde la app. Si lo necesitas, escríbenos por WhatsApp al ${esc(c.whatsapp)}.`, 'font-size:13px;color:#5A5A59')
      : parrafo('Ya se movió en tu Google Calendar. La hora anterior quedó libre.') + (panel ? parrafo(`<a href="${esc(panel)}" style="color:${AZUL}">Ver en el panel</a>`, 'font-size:13px') : ''));
  return marco(paraPaciente ? 'Tu cita cambió' : 'Cita reprogramada', cuerpo);
}

module.exports = { correoLiberada, correoReprogramada, correoRecordatorio24, correoRecordatorio12, correoCancelo, configurado, probar, enviar, correoDoctor, correoPaciente, correoPagoNoLlego, esc };
