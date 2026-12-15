// Textos de WhatsApp editables desde el panel (Panel › Consultorio › Textos de WhatsApp).
// Se escriben con etiquetas fáciles: [nombre], [servicio], [fecha]… y la app las reemplaza.
//
// - Respuestas (lo que se contesta cuando la paciente toca un botón o escribe): cambian al instante.
// - Mensajes automáticos (plantillas de Meta): cada cambio crea una versión nueva en Meta (cita_confirmada_v2…).
//   Mientras Meta la revisa se sigue enviando la versión aprobada anterior; al aprobarse, se cambia sola.
//
// Se guarda todo en config/whatsapp: { plantillas: { clave: { version, activa, nueva } }, respuestas: { clave: texto } }
const { admin } = require('./firebase');
const wa = require('./whatsapp');

const PIE = 'Este número solo envía avisos.';
const ETIQUETAS = {
  nombre: 'María', servicio: 'Ecografía morfológica 5D', fecha: 'jueves 10 de diciembre, 9:30 a. m.',
  lugar: 'Av. Javier Prado Este 1234, San Isidro', pago: 'abono de S/ 105 recibido · resto a pagar el día de la cita: S/ 245',
  codigo: 'VZ-4821', indicaciones: 'Ven con la vejiga llena • Trae tus ecografías anteriores • Llega 15 minutos antes y trae tu DNI',
  abono: '105', whatsapp: '970 472 115', horas: '12',
  limite: 'miércoles 9 de diciembre, 10:00 p. m.', paciente: 'María Elena Torres', evento: 'Hora liberada (no confirmó)',
  detalle: 'No confirmó a tiempo. El abono de S/ 105 no se devuelve. La hora ya está libre para otra paciente',
  cantidad: '3',
};

// Mensajes automáticos. Los botones son fijos (no se editan).
const PLANTILLAS = {
  confirmacion: {
    base: 'cita_confirmada', titulo: 'Cita confirmada', cuando: 'Se envía al confirmar la cita',
    etiquetas: ['nombre', 'servicio', 'fecha', 'lugar', 'pago', 'codigo'],
    texto: 'Hola, [nombre]. Tu cita está confirmada.\n\n*[servicio]*\nDía: [fecha]\nLugar: [lugar]\n\nPago: [pago]\nCódigo: [código]\n\nTe esperamos.',
    botones: [{ tipo: 'URL', texto: 'Ver mi cita e indicaciones' }],
  },
  recordatorio: {
    base: 'recordatorio_cita', titulo: 'Recordatorio con botones', cuando: 'Recordatorios con botones (24 h antes)',
    etiquetas: ['nombre', 'servicio', 'fecha', 'lugar', 'codigo'],
    texto: 'Hola, [nombre]. Te recordamos tu cita de *[servicio]*:\n[fecha]\n\nLugar: [lugar]\n\n¿Asistirás?',
    botones: [{ tipo: 'QUICK_REPLY', texto: 'Sí, asistiré' }, { tipo: 'QUICK_REPLY', texto: 'Necesito reprogramar' }, { tipo: 'QUICK_REPLY', texto: 'Necesito cancelar' }, { tipo: 'URL', texto: 'Ver indicaciones' }],
  },
  aviso: {
    base: 'recordatorio_aviso', titulo: 'Recordatorio de 12 h', cuando: 'Recordatorios sin botones (12 h antes)',
    etiquetas: ['nombre', 'servicio', 'fecha', 'lugar', 'codigo', 'indicaciones'],
    texto: 'Hola, [nombre]. Te recordamos tu cita de *[servicio]*:\n[fecha]\n\nLugar: [lugar]\n\n*Para tu cita*\n- Llega 15 minutos antes de tu hora.\n- Toma asiento, _te llamaremos por tu nombre._\n- Por favor, *NO TOQUES LA PUERTA.*\n- Al entrar, pon tu celular en *silencio.*\n\n*Según tu servicio:* [indicaciones]\n\nTe esperamos.',
    botones: [{ tipo: 'URL', texto: 'Ver indicaciones' }],
  },
  // Igual al de 12 h, pero sin [indicaciones]: para servicios sin indicaciones propias (Meta no acepta etiquetas vacías).
  // Opcional: mientras no esté aprobado se usa el de 12 h normal.
  avisoSimple: {
    base: 'recordatorio_aviso_simple', titulo: 'Recordatorio de 12 h (servicio sin indicaciones)', cuando: 'Recordatorios sin botones (12 h antes), cuando el servicio no tiene indicaciones propias',
    etiquetas: ['nombre', 'servicio', 'fecha', 'lugar', 'codigo'], opcional: true,
    texto: 'Hola, [nombre]. Te recordamos tu cita de *[servicio]*:\n[fecha]\n\nLugar: [lugar]\n\n*Para tu cita*\n- Llega 15 minutos antes de tu hora.\n- Toma asiento, _te llamaremos por tu nombre._\n- Por favor, *NO TOQUES LA PUERTA.*\n- Al entrar, pon tu celular en *silencio.*\n\nTe esperamos.',
    botones: [{ tipo: 'URL', texto: 'Ver indicaciones' }],
  },
  // --- Hora límite para confirmar (Panel › Consultorio › Recordatorios). Opcionales: sin ellos no se libera ninguna hora.
  recordatorioLimite: {
    base: 'recordatorio_limite', titulo: 'Recordatorio con botones y hora límite', cuando: 'Recordatorio con botones (24 h antes), cuando la hora se libera si no confirma',
    etiquetas: ['nombre', 'servicio', 'fecha', 'lugar', 'codigo', 'limite'], opcional: true,
    texto: 'Hola, [nombre]. Te recordamos tu cita de *[servicio]*:\n[fecha]\n\nLugar: [lugar]\n\n¿Asistirás? Por favor, confirma antes del:\n*[limite]*\n\nSi no confirmas, tu hora se liberará para otra paciente.',
    botones: [{ tipo: 'QUICK_REPLY', texto: 'Sí, asistiré' }, { tipo: 'QUICK_REPLY', texto: 'Necesito reprogramar' }, { tipo: 'QUICK_REPLY', texto: 'Necesito cancelar' }, { tipo: 'URL', texto: 'Ver indicaciones' }],
  },
  avisoConfirmar: {
    base: 'recordatorio_sin_confirmar', titulo: 'Recordatorio de 12 h (aún no confirma)', cuando: 'En lugar del de 12 h, si la paciente aún no confirma su asistencia',
    etiquetas: ['nombre', 'servicio', 'fecha', 'lugar', 'codigo', 'limite'], opcional: true,
    texto: 'Hola, [nombre]. Tu cita de *[servicio]* es [fecha]\n\n*Aún no confirmas tu asistencia.* Si no respondes antes del [limite], tu hora se liberará y el abono no se devuelve.\n\nLugar: [lugar]\n\n¿Asistirás?',
    botones: [{ tipo: 'QUICK_REPLY', texto: 'Sí, asistiré' }, { tipo: 'QUICK_REPLY', texto: 'Necesito reprogramar' }, { tipo: 'QUICK_REPLY', texto: 'Necesito cancelar' }, { tipo: 'URL', texto: 'Ver indicaciones' }],
  },
  liberada: {
    base: 'cita_liberada', titulo: 'Hora liberada (no confirmó)', cuando: 'Cuando la paciente no confirma a tiempo y su hora se libera',
    etiquetas: ['nombre', 'servicio', 'fecha', 'codigo', 'whatsapp'], opcional: true,
    texto: 'Hola, [nombre]. Como no recibimos la confirmación de tu cita de *[servicio]* del [fecha], liberamos tu hora para otra paciente.\n\nSi fue un error, escríbenos al [whatsapp] y vemos cómo ayudarte.',
    botones: [],
  },
  avisoDoctor: {
    base: 'aviso_consultorio', titulo: 'Aviso para ti (cancelación u hora liberada)', cuando: 'A tu celular, cuando una paciente cancela o se libera una hora',
    etiquetas: ['evento', 'paciente', 'servicio', 'fecha', 'detalle'], opcional: true, paraDoctor: true,
    texto: 'Aviso de citas: *[evento]*\n\nPaciente: [paciente]\nServicio: [servicio]\nDía: [fecha]\nDetalle: [detalle].\n\nRevisa tu panel de citas.',
    botones: [{ tipo: 'URL', texto: 'Ver en el panel', ruta: '/panel' }],
  },
  // --- Bandeja de mensajes (Módulo 6, api/_lib/bandeja.js)
  avisoBandeja: {
    base: 'aviso_mensajes', titulo: 'Aviso para ti (mensajes nuevos)', cuando: 'A tu celular, cuando hay mensajes de pacientes sin leer en la bandeja',
    etiquetas: ['cantidad'], opcional: true, paraDoctor: true,
    texto: 'Mensajes de pacientes sin leer: *[cantidad]*.\n\nEntra a la bandeja del panel para responderlos.',
    botones: [{ tipo: 'URL', texto: 'Abrir bandeja', ruta: '/panel?tab=msj' }],
  },
  retomar: {
    base: 'retomar_conversacion', titulo: 'Retomar una conversación', cuando: 'Desde la bandeja, cuando pasaron más de 24 h desde el último mensaje de la paciente',
    etiquetas: [], opcional: true, pie: 'Consultorio Dr. Daniel Villamizar',
    texto: 'Hola. Te escribimos del consultorio del Dr. Daniel Villamizar: tenemos un mensaje para ti. Respóndenos por aquí para continuar la conversación.',
    botones: [],
  },
};

// Respuestas libres (cambian al instante).
const RESPUESTAS = {
  gracias: { titulo: 'Gracias por confirmar', etiquetas: ['nombre', 'servicio', 'fecha', 'codigo', 'lugar', 'indicaciones'], texto: '¡Gracias, [nombre]! Te esperamos el [fecha].\n\nLugar: [lugar]\n\n*Para tu cita*\n[indicaciones]' },
  reprogramar: { titulo: 'Reprogramar: elegir nueva hora', etiquetas: ['nombre', 'servicio', 'fecha', 'codigo', 'abono'], texto: 'Claro, [nombre]. Elige otro día y hora para tu *[servicio]*. Tu abono pasa a la nueva cita.\n\nPuedes cambiarla *una sola vez*.' },
  reprogramarNo: { titulo: 'Reprogramar: ya no se puede', etiquetas: ['nombre', 'fecha', 'whatsapp', 'horas'], texto: 'Tu cita ya no se puede cambiar por aquí: solo se puede hasta [horas] horas antes y una sola vez. Escríbenos al *[whatsapp]* y te ayudamos.' },
  reprogramada: { titulo: 'Reprogramar: cita cambiada', etiquetas: ['nombre', 'servicio', 'fecha', 'codigo'], texto: 'Listo, [nombre]. Tu cita cambió a:\n\n*[fecha]*\n[servicio]\nCódigo: [código] (el mismo)' },
  cancelarConFavor: { titulo: 'Cancelar: con 24 h o más', etiquetas: ['nombre', 'fecha', 'abono'], texto: 'Entendido. Como faltan *más de 24 horas*, tu abono de S/ [abono] queda *a tu favor* para tu próxima cita.\n\n¿Confirmas que quieres cancelar tu cita del [fecha]?' },
  cancelarSinFavor: { titulo: 'Cancelar: con menos de 24 h', etiquetas: ['nombre', 'fecha', 'abono'], texto: 'Faltan *menos de 24 horas* para tu cita. Según la regla que aceptaste al pagar, el abono de S/ [abono] no se devuelve.\n\n¿Igual quieres cancelar tu cita del [fecha]?' },
  canceladaConFavor: { titulo: 'Cancelada, con abono a favor', etiquetas: ['nombre', 'abono'], texto: 'Listo, tu cita fue cancelada. Tienes S/ [abono] a favor: cuando vuelvas a reservar con tu documento, se descontará solo. Gracias por avisarnos.' },
  cancelada: { titulo: 'Cancelada, sin abono a favor', etiquetas: ['nombre'], texto: 'Listo, tu cita fue cancelada. Gracias por avisarnos.' },
  mantener: { titulo: 'Mantener la cita', etiquetas: ['nombre', 'fecha'], texto: '¡Perfecto! Mantenemos tu cita del [fecha]. Te esperamos.' },
  liberadaTarde: { titulo: 'Responde después de que su hora se liberó', etiquetas: ['nombre', 'fecha', 'whatsapp'], texto: 'Tu hora del [fecha] se liberó porque no recibimos tu confirmación a tiempo. Escríbenos al *[whatsapp]* y vemos cómo ayudarte.' },
  automatica: { titulo: 'Respuesta automática', etiquetas: ['whatsapp'], texto: 'Hola. Este número solo envía avisos de citas y no lee mensajes.\n\nPara cualquier consulta, escríbenos al *[whatsapp]*.' },
};

const clave = (e) => e.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // [código] = [codigo]
const RE = /\[([^\]\n]{1,30})\]/g;
// "jueves 10 de diciembre, 9:30 a. m." ya termina en punto: no se repite.
const sinDoblePunto = (t) => t.replace(/([ap]\. m\.)\./g, '$1');
const normalizar = (t) => String(t == null ? '' : t).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// Revisa un texto. Devuelve { error } o { texto, orden } (orden: etiquetas en el orden en que aparecen).
function revisar(texto, permitidas, { plantilla } = {}) {
  texto = normalizar(texto);
  if (!texto) return { error: 'Escribe el texto del mensaje.' };
  const orden = [];
  for (const m of texto.matchAll(RE)) {
    const k = clave(m[1].trim());
    if (!permitidas.includes(k)) return { error: `La etiqueta [${m[1]}] no existe aquí. Usa: ${permitidas.map((e) => `[${e === 'codigo' ? 'código' : e}]`).join(', ')}.` };
    orden.push(k);
  }
  if (plantilla) {
    if (texto.length > 900) return { error: 'El mensaje es muy largo (máximo 900 letras).' };
    if (/^\[/.test(texto) || /\][.!?]?$/.test(texto)) return { error: 'Meta no acepta mensajes que empiezan o terminan con una etiqueta. Agrega una palabra antes o después.' };
    if (/\]\s*\[/.test(texto)) return { error: 'Meta no acepta dos etiquetas seguidas. Separa con alguna palabra.' };
    if (orden.length > 12) return { error: 'Máximo 12 etiquetas por mensaje.' };
  } else if (texto.length > 1000) return { error: 'El mensaje es muy largo (máximo 1000 letras).' };
  return { texto, orden };
}

// Reemplaza las etiquetas de una respuesta libre.
function llenar(texto, valores) {
  return sinDoblePunto(texto.replace(RE, (m, e) => { const v = valores[clave(e.trim())]; return v == null ? m : String(v); }));
}

// Lo que se manda a Meta para crear una versión.
function definicion(k, nombre, texto) {
  const p = PLANTILLAS[k];
  let n = 0;
  const cuerpo = texto.replace(RE, () => `{{${++n}}}`);
  const ejemplo = [...texto.matchAll(RE)].map((m) => ETIQUETAS[clave(m[1].trim())]);
  const enlace = `${wa.base()}/?c=`;
  const pie = p.pie !== undefined ? p.pie : p.paraDoctor ? 'Aviso automático de tu app de citas.' : PIE;
  return {
    name: nombre, language: 'es', category: 'UTILITY',
    components: [
      { type: 'BODY', text: cuerpo, ...(n ? { example: { body_text: [ejemplo] } } : {}) },
      ...(pie ? [{ type: 'FOOTER', text: pie }] : []),
      // Botón de enlace: "Ver mi cita" lleva el token de la paciente; los de ruta fija (p. ej. /panel) no llevan dato.
      ...(p.botones.length ? [{ type: 'BUTTONS', buttons: p.botones.map((b) => b.tipo === 'URL'
        ? (b.ruta ? { type: 'URL', text: b.texto, url: `${wa.base()}${b.ruta}` } : { type: 'URL', text: b.texto, url: `${enlace}{{1}}`, example: [`${enlace}ejemplo1234567890abcdef`] })
        : { type: 'QUICK_REPLY', text: b.texto }) }] : []),
    ],
  };
}

async function leer(db) {
  const s = await db.doc('config/whatsapp').get();
  const d = s.exists ? s.data() : {};
  return { plantillas: d.plantillas || {}, respuestas: d.respuestas || {} };
}

const textoRespuesta = (cfg, k) => (cfg.respuestas[k] != null ? cfg.respuestas[k] : RESPUESTAS[k].texto);

// Crea en Meta una versión nueva de una plantilla y la deja "en revisión".
async function nuevaVersion(db, k, texto) {
  const p = PLANTILLAS[k];
  const r = revisar(texto, p.etiquetas, { plantilla: true });
  if (r.error) throw new Error(r.error);
  const cfg = await leer(db);
  const actual = cfg.plantillas[k] || { version: 0 };
  const version = (actual.version || 0) + 1;
  const nombre = `${p.base}_v${version}`;
  await wa.crearPlantilla(definicion(k, nombre, r.texto));
  // Una versión anterior que seguía en revisión (o rechazada) ya no sirve: se borra.
  if (actual.nueva && actual.nueva.nombre) await wa.borrarPlantilla(actual.nueva.nombre).catch(() => {});
  const nueva = { nombre, texto: r.texto, orden: r.orden, botones: p.botones.map((b) => ({ tipo: b.tipo, ...(b.ruta ? { fija: true } : {}) })), estado: 'PENDING', enviadaEn: admin.firestore.Timestamp.now() };
  await db.doc('config/whatsapp').set({ plantillas: { [k]: { version, activa: actual.activa || null, nueva } } }, { merge: true });
  return nueva;
}

// Revisa en Meta las versiones en revisión: si se aprobó, pasa a ser la activa (y se borra la anterior).
async function sincronizar(db) {
  const cfg = await leer(db);
  const pendientes = Object.entries(cfg.plantillas).filter(([, p]) => p.nueva);
  if (!pendientes.length) return cfg;
  const meta = await wa.estadoPlantillas();
  const cambios = {};
  for (const [k, p] of pendientes) {
    const st = meta[p.nueva.nombre];
    if (!st) continue;
    if (st.estado === 'APPROVED') {
      if (p.activa && p.activa.nombre !== p.nueva.nombre) await wa.borrarPlantilla(p.activa.nombre).catch(() => {});
      cambios[k] = { ...p, activa: { ...p.nueva, estado: 'APPROVED' }, nueva: null };
    } else if (st.estado !== p.nueva.estado) {
      cambios[k] = { ...p, nueva: { ...p.nueva, estado: st.estado, motivo: st.motivo || null } };
    }
  }
  if (Object.keys(cambios).length) {
    await db.doc('config/whatsapp').set({ plantillas: cambios }, { merge: true });
    Object.assign(cfg.plantillas, cambios);
  }
  return cfg;
}

// Primera vez: conecta la cuenta y manda a Meta las plantillas que aún no existen.
async function preparar(db) {
  const res = { suscrita: false, creadas: [], errores: [] };
  try { await wa.suscribir(); res.suscrita = true; } catch (e) { res.errores.push(e.message); }
  const cfg = await leer(db);
  for (const k of Object.keys(PLANTILLAS)) {
    const p = cfg.plantillas[k];
    if (p && (p.activa || (p.nueva && p.nueva.estado !== 'REJECTED'))) continue;
    try { await nuevaVersion(db, k, (p && p.nueva && p.nueva.texto) || PLANTILLAS[k].texto); res.creadas.push(PLANTILLAS[k].titulo); }
    catch (e) { res.errores.push(`${PLANTILLAS[k].titulo}: ${e.message}`); }
  }
  return res;
}

// Envía la versión aprobada de una plantilla. valores: { nombre, servicio, fecha, … }
// o una función (textoAprobado) => valores, cuando lo que va en una etiqueta depende del texto aprobado.
async function enviar(db, k, cel, valores, { token, respuestas } = {}) {
  let cfg = await leer(db);
  let p = cfg.plantillas[k];
  // Hay una versión en revisión: se pregunta a Meta si ya la aprobó (si falla, se sigue con la activa).
  if (p && p.nueva) { cfg = await sincronizar(db).catch(() => cfg); p = cfg.plantillas[k]; }
  if (!p || !p.activa) throw Object.assign(new Error(`el mensaje "${PLANTILLAS[k].titulo}" aún no está aprobado por Meta`), { sinAprobar: true });
  if (typeof valores === 'function') valores = valores(p.activa.texto || '');
  const params = p.activa.orden.map((e) => valores[e]);
  return wa.enviarPlantilla(cel, p.activa, { params, token, respuestas });
}

// Prueba desde el panel: manda la versión aprobada con datos de ejemplo (nombre "Prueba", código PRUEBA).
// extra: { lugar, respuestas } (respuestas = payloads firmados de los botones, ver api/panel.js).
async function probar(db, k, cel, { lugar, respuestas } = {}) {
  if (!PLANTILLAS[k]) throw new Error('Mensaje no reconocido.');
  const valores = { ...ETIQUETAS, nombre: 'Prueba', codigo: 'PRUEBA', fecha: 'mañana a las 9:30 a. m.', lugar: lugar || ETIQUETAS.lugar, indicaciones: 'Ven con la vejiga llena • Trae tus ecografías anteriores (ejemplo)' };
  if (k === 'confirmacion') valores.fecha = ETIQUETAS.fecha;
  const conBotones = PLANTILLAS[k].botones.some((b) => b.tipo === 'QUICK_REPLY');
  return enviar(db, k, cel, valores, { token: PLANTILLAS[k].paraDoctor ? null : 'prueba', respuestas: conBotones ? respuestas : [] });
}

// ¿Están aprobados todos los mensajes automáticos?
async function todasAprobadas(db) {
  const cfg = await sincronizar(db);
  return Object.keys(PLANTILLAS).every((k) => PLANTILLAS[k].opcional || (cfg.plantillas[k] && cfg.plantillas[k].activa));
}

// Para el panel: cada texto con su estado.
async function vistaPanel(db) {
  const cfg = await sincronizar(db).catch(() => leer(db));
  return {
    plantillas: Object.entries(PLANTILLAS).map(([k, p]) => {
      const c = cfg.plantillas[k] || {};
      return {
        clave: k, titulo: p.titulo, cuando: p.cuando, etiquetas: p.etiquetas, botones: p.botones.map((b) => b.texto),
        texto: (c.nueva && c.nueva.texto) || (c.activa && c.activa.texto) || p.texto,
        textoActivo: c.activa ? c.activa.texto : null,
        estado: c.nueva ? c.nueva.estado : c.activa ? 'APPROVED' : 'falta',
        motivo: c.nueva ? c.nueva.motivo || null : null,
        activa: !!c.activa, opcional: !!p.opcional,
      };
    }),
    respuestas: Object.entries(RESPUESTAS).map(([k, r]) => ({ clave: k, titulo: r.titulo, etiquetas: r.etiquetas, texto: textoRespuesta(cfg, k), predeterminado: r.texto })),
  };
}

async function guardarRespuesta(db, k, texto) {
  if (!RESPUESTAS[k]) throw new Error('Respuesta no reconocida.');
  const r = revisar(texto, RESPUESTAS[k].etiquetas);
  if (r.error) throw new Error(r.error);
  await db.doc('config/whatsapp').set({ respuestas: { [k]: r.texto } }, { merge: true });
  return r.texto;
}

// Respuesta libre ya llena. valores: { nombre, fecha, … }
async function respuesta(db, k, valores) {
  return llenar(textoRespuesta(await leer(db), k), valores);
}

module.exports = { PLANTILLAS, RESPUESTAS, ETIQUETAS, probar, revisar, llenar, definicion, leer, nuevaVersion, sincronizar, preparar, enviar, todasAprobadas, vistaPanel, guardarRespuesta, respuesta, sinDoblePunto };
