// Lo que pasa automáticamente cuando una cita se confirma o se cancela:
// evento en Google Calendar, correo al consultorio (con la captura) y correo a la paciente.
// Si algo falla (p. ej. falta configurar Gmail), la cita igual queda confirmada y el error se anota en la cita.
const crypto = require('crypto');
const { admin } = require('./firebase');
const agenda = require('./agenda');
const correo = require('./correo');
const cal = require('./calendario');
const { leerConsultorio, politicaCompleta } = require('./consultorio');
const { edadEn } = require('./paciente');
const wa = require('./whatsapp');
const watextos = require('./watextos');
const Formato = require('../../js/formato.js');

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const COLOR = { porRevisar: '5', ok: '10' }; // Google Calendar: amarillo = pago por revisar, verde = todo bien

function cuandoTexto(ms) {
  const d = new Date(ms - 5 * 3600000);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}, ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}
const urlBase = (req) => process.env.APP_URL || (req && req.headers && req.headers.host ? `https://${req.headers.host}` : 'https://citas.danielvillamizar.com');

// Enlaces de los botones del correo: firmados, para que nadie más pueda usarlos.
const firma = (id, accion) => crypto.createHmac('sha256', process.env.ADMIN_CLAVE || 'sin-clave').update(`${id}:${accion}`).digest('base64url').slice(0, 32);
function firmaValida(id, accion, f) {
  const a = Buffer.from(firma(id, accion)), b = Buffer.from(String(f || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Enlace "Guardar en mi calendario" (Google Calendar; en iPhone abre la web de Google).
function enlaceCalendario(c, lugar, consultorio) {
  const f = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: `${c.servicioNombre} · ${consultorio.nombre}`,
    dates: `${f(c.inicio.toMillis())}/${f(c.fin.toMillis())}`, details: `Código ${c.codigo}. ${Formato.plano(consultorio.textoGeneral || '')}`.trim(),
    location: lugar || '', ctz: 'America/Lima',
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

async function leerTodo(db, id) {
  const [citaSnap, pagoSnap, consultorio] = await Promise.all([db.doc(`citas/${id}`).get(), db.doc(`pagos/${id}`).get(), leerConsultorio(db)]);
  if (!citaSnap.exists) throw new Error('La cita no existe.');
  const c = citaSnap.data();
  const servSnap = await db.doc(`servicios/${c.servicioId}`).get();
  const servicio = servSnap.exists ? servSnap.data() : {};
  const p = c.paciente || {};
  const lugar = consultorio.direccion ? consultorio.direccion + (consultorio.referencia ? ` (${consultorio.referencia})` : '') : '';
  const pago = pagoSnap.exists ? pagoSnap.data() : null;
  const info = {
    nombre: (p.nombres || '').split(' ')[0],
    paciente: `${p.nombres || ''} ${p.apellidos || ''}`.trim(),
    documento: `${p.tipoDoc && p.tipoDoc !== 'DNI' ? p.tipoDoc : 'DNI'} ${p.dni || ''}`,
    edad: p.fechaNacimiento ? edadEn(p.fechaNacimiento, agenda.fechaLima(Date.now())) : null,
    celular: String(p.celular || '').replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3'),
    celularWa: p.celular || '',
    token: c.tokenGestion || '',
    correo: p.correo || null,
    servicio: c.servicioNombre + (c.conConsulta ? ' + consulta' : ''),
    cuando: cuandoTexto(c.inicio.toMillis()),
    lugar, mapsUrl: consultorio.mapsUrl || '',
    codigo: c.codigo,
    precio: c.precio,
    abono: c.pago ? c.pago.monto : c.abono,
    saldoUsado: c.saldoUsado || 0,
    resto: c.precio != null && c.pago ? Math.max(0, c.precio - c.pago.monto - (c.saldoUsado || 0)) : null,
    operacion: c.pago ? c.pago.operacion : '',
    alertas: (c.pago && c.pago.alertas) || [],
    lectura: (c.pago && c.pago.lectura) || null,
    eg: c.eg ? (c.eg.aprox ? c.eg.texto : `${c.eg.texto} (FUM ${String(p.fum || '').split('-').reverse().join('/')})`) + (c.eg.fueraDeRango ? ' · fuera del rango ideal' : '') : null,
    indicaciones: servicio.indicaciones || [],
    textoGeneral: consultorio.textoGeneral,
    politica: politicaCompleta(consultorio),
    whatsapp: String(consultorio.whatsapp || '').replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3'),
    waUrl: `https://wa.me/51${consultorio.whatsapp}?text=${encodeURIComponent(`Hola, mi cita ${c.codigo} fue cancelada porque no se verificó mi abono. Les envío mi captura.`)}`,
  };
  return { c, pago, consultorio, info, ref: citaSnap.ref, calId: cal.calendarioId(consultorio.correoAvisos) };
}

function descripcionEvento(info, conPago) {
  return [
    `Paciente: ${info.paciente}`, `${info.documento}${info.edad != null ? ` · ${info.edad} años` : ''}`, `Celular: ${info.celular}`,
    info.eg ? `Semanas: ${info.eg}` : null,
    info.precio != null ? `Precio: S/ ${info.precio}` : 'Precio: a consultar',
    conPago ? `Abono: S/ ${info.abono} · Op. ${info.operacion}` : 'Confirmada desde el panel',
    conPago && info.alertas.length ? `⚠ Revisar: ${info.alertas.join(' ')}` : null,
    `Código: ${info.codigo}`,
  ].filter(Boolean).join('\n');
}

// WhatsApp se usa solo cuando el doctor lo activa en el panel (y las variables de Meta están en Vercel).
const whatsappActivo = (consultorio) => !!consultorio.whatsappActivo && wa.configurado();

// Una línea con el pago, para el mensaje de WhatsApp.
function lineaPago(c, info) {
  if (c.pago && c.pago.metodo === 'saldo') return `cubierto con tu saldo a favor (S/ ${info.saldoUsado})${info.resto ? ` · resto a pagar el día de la cita: S/ ${info.resto}` : ''}`;
  if (c.pago) return `abono de S/ ${info.abono} recibido${info.resto != null ? ` · resto a pagar el día de la cita: S/ ${info.resto}` : ''}`;
  return info.precio != null ? `S/ ${info.precio} el día de la cita` : 'en el consultorio';
}

// Valores de las etiquetas [nombre], [servicio]… para los mensajes de WhatsApp.
function valoresWa(c, info, consultorio, extra = {}) {
  return { nombre: info.nombre, servicio: info.servicio, fecha: info.cuando, lugar: info.lugar || consultorio.nombre, pago: lineaPago(c, info), codigo: info.codigo, ...extra };
}

// Guarda a qué cita pertenece cada mensaje, para saber después si llegó o no.
// limite: el mensaje llevaba la hora límite para confirmar (al llegar se anota cita.limiteEntregado).
async function anotarMensaje(db, msj, citaId, tipo, { limite } = {}) {
  if (msj) await db.doc(`waMensajes/${msj}`).set({ citaId, tipo, ...(limite ? { limite: true } : {}), en: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
}

/**
 * Tras confirmar una cita. conPago: true si la paciente subió su abono (manda correo al doctor con la captura).
 * Devuelve { calendario, correoDoctor, correoPaciente } con true/false.
 */
async function alConfirmar(db, id, { conPago, req } = {}) {
  const { c, pago, consultorio, info, ref, calId } = await leerTodo(db, id);
  const base = urlBase(req);
  const prev = c.avisos || {}; // al reintentar, no se repite lo que ya salió bien
  const res = { calendario: !!c.gcalEventId, correoDoctor: !!prev.correoDoctor, correoPaciente: !!prev.correoPaciente, whatsappPaciente: !!prev.whatsappPaciente };
  const errores = [];
  const cambios = {};

  if (!c.gcalEventId) {
    try {
      cambios.gcalEventId = await cal.crearEvento(calId, {
        titulo: `${conPago ? '💲 ' : ''}${info.servicio} · ${info.paciente}`,
        descripcion: descripcionEvento(info, conPago),
        lugar: info.lugar, inicio: c.inicio.toMillis(), fin: c.fin.toMillis(),
        colorId: conPago ? COLOR.porRevisar : COLOR.ok,
      });
      res.calendario = true;
    } catch (e) { errores.push('Calendario: ' + e.message); }
  }

  if (conPago && !res.correoDoctor) {
    try {
      const enlace = (a) => `${base}/api/pago?id=${id}&a=${a}&f=${firma(id, a)}`;
      const manana = agenda.fechaLima(c.inicio.toMillis()) <= agenda.sumarDias(agenda.fechaLima(Date.now()), 1);
      const adjuntos = [];
      const m = pago && /^data:(image\/\w+);base64,(.+)$/.exec(pago.captura || '');
      if (m) adjuntos.push({ filename: `abono-${c.codigo}.${m[1].split('/')[1].replace('jpeg', 'jpg')}`, content: Buffer.from(m[2], 'base64'), contentType: m[1] });
      await correo.enviar({
        para: consultorio.correoAvisos, nombre: 'Citas · ' + consultorio.nombre,
        asunto: `${info.alertas.length ? '⚠ Revisar pago con cuidado · ' : manana ? '⚠ Cita para mañana, revisa el pago · ' : 'Nueva cita confirmada · '}${info.cuando} · ${info.paciente}`,
        html: correo.correoDoctor(info, { recibido: enlace('recibido'), noLlego: enlace('nollego'), panel: `${base}/panel`, calendario: res.calendario }),
        adjuntos,
      });
      res.correoDoctor = true;
    } catch (e) { errores.push('Correo al consultorio: ' + e.message); }
  }

  if (info.correo && !res.correoPaciente) {
    try {
      await correo.enviar({
        para: info.correo, nombre: consultorio.nombre,
        asunto: `Cita confirmada · ${info.cuando}`,
        html: correo.correoPaciente({ ...info, calendarioUrl: enlaceCalendario(c, info.lugar, consultorio) }),
      });
      res.correoPaciente = true;
    } catch (e) { errores.push('Correo a la paciente: ' + e.message); }
  }

  if (whatsappActivo(consultorio) && info.celularWa && !res.whatsappPaciente) {
    try {
      const msj = await watextos.enviar(db, 'confirmacion', info.celularWa, valoresWa(c, info, consultorio), { token: info.token });
      await anotarMensaje(db, msj, id, 'confirmacion');
      res.whatsappPaciente = true;
    } catch (e) { errores.push('WhatsApp a la paciente: ' + e.message); }
  }

  const marca = admin.firestore.FieldValue.serverTimestamp();
  await ref.update({
    ...cambios,
    'avisos.calendario': res.calendario, 'avisos.correoDoctor': res.correoDoctor, 'avisos.correoPaciente': res.correoPaciente, 'avisos.whatsappPaciente': res.whatsappPaciente,
    'avisos.errores': errores, 'avisos.en': marca,
  });
  if (errores.length) console.error('Avisos de la cita', id, errores);
  return res;
}

// El doctor marcó el pago como recibido: el evento pasa a verde.
async function alPagoRecibido(db, id) {
  const { c, calId } = await leerTodo(db, id);
  if (c.gcalEventId) {
    await cal.actualizarEvento(calId, c.gcalEventId, { colorId: COLOR.ok, summary: `${c.servicioNombre}${c.conConsulta ? ' + consulta' : ''} · ${c.paciente.nombres} ${c.paciente.apellidos}` }).catch((e) => console.error('Calendario', e.message));
  }
}

// Tras cancelar: borra el evento y, si se pide, avisa a la paciente que el pago no llegó.
async function alCancelar(db, id, { pagoNoLlego } = {}) {
  const { c, info, ref, consultorio, calId } = await leerTodo(db, id);
  if (c.gcalEventId) {
    await cal.borrarEvento(calId, c.gcalEventId).then(() => ref.update({ gcalEventId: null })).catch((e) => console.error('Calendario', e.message));
  }
  if (pagoNoLlego && info.correo) {
    await correo.enviar({ para: info.correo, nombre: consultorio.nombre, asunto: `Tu cita del ${info.cuando} fue cancelada`, html: correo.correoPagoNoLlego(info) })
      .catch((e) => console.error('Correo', e.message));
  }
}

// WhatsApp al celular del doctor (Panel › Consultorio › Avisos para ti). tipo: 'cancelacion' | 'liberada'.
// detalle: una frase sin punto final. Devuelve true si salió. Nunca lanza error: es solo un aviso.
const EVENTO = { cancelacion: '🔴 Cita cancelada por la paciente', liberada: '🔓 Hora liberada (no confirmó)' };
async function avisarDoctor(db, tipo, info, detalle) {
  try {
    const consultorio = await leerConsultorio(db);
    const cfg = consultorio.avisoDoctor || {};
    const quiere = tipo === 'cancelacion' ? cfg.cancelaciones : cfg.liberadas;
    if (!quiere || !cfg.celular || !whatsappActivo(consultorio)) return false;
    await watextos.enviar(db, 'avisoDoctor', cfg.celular, { evento: EVENTO[tipo], paciente: info.paciente, servicio: info.servicio, fecha: info.cuando, detalle });
    return true;
  } catch (e) { console.error('Aviso al doctor', e.message); return false; }
}

module.exports = { avisarDoctor, descripcionEvento, whatsappActivo, anotarMensaje, valoresWa, lineaPago, leerTodo, enlaceCalendario, alConfirmar, alPagoRecibido, alCancelar, firma, firmaValida, cuandoTexto, urlBase };
