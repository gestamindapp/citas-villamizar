// Bandeja de mensajes del número de avisos (+51 940 828 428) — Módulo 6.
// Ese número es de la API de Meta: no se abre en el celular. Lo que escriben las pacientes se guarda aquí
// y se lee y responde desde Panel › Mensajes (doctor y recepción).
//
// Datos:
//   config/bandeja                      → { activa, horario, textoDentro, textoFuera, celular, frecuencia, rapidas }
//   waChats/{contacto}                  → una conversación (contacto = número "51987654321" o BSUID "PE.123…")
//   waChats/{contacto}/mensajes/{id}    → { de: 'paciente'|'consultorio', tipo, texto, media?, en, estado?, por? }
//   tareas/bandeja                      → { ultimoAvisoEn } (aviso al celular del doctor)
// Fotos, audios y documentos no se copian: se piden a Meta al abrirlos (Meta los guarda unos 30 días).
const { admin } = require('./firebase');
const agenda = require('./agenda');
const { feriadosDelAnio } = require('./feriados');
const { leerConsultorio } = require('./consultorio');
const wa = require('./whatsapp');
const watextos = require('./watextos');

const H = 3600000;
const VENTANA = 24 * H; // WhatsApp deja escribir libre 24 h después del último mensaje de la paciente
const FRECUENCIAS = [15, 30, 45, 60]; // minutos entre avisos al doctor (como máximo 1 por hora)
const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);
const ms = (t) => (t && t.toMillis ? t.toMillis() : 0);

const PREDETERMINADO = {
  activa: false,
  // Lunes a viernes, sábado y domingo: { desde:'7:00', hasta:'20:00' } o null (cerrado). Feriados: cerrado.
  horario: { lv: { desde: '7:00', hasta: '20:00' }, sab: { desde: '8:00', hasta: '15:00' }, dom: null },
  textoDentro: 'Hola, recibimos tu mensaje. Te respondemos en breve.',
  textoFuera: 'Hola, recibimos tu mensaje. Atendemos [horario]. Te respondemos apenas abramos.\n\nPara sacar una cita: [web]',
  celular: '', // vacío = el de Panel › Consultorio › Avisos para ti
  frecuencia: 45,
  rapidas: [
    { titulo: 'Ubicación', texto: 'Estamos en [dirección]. Así llegas: [maps]' },
    { titulo: 'Reservar cita', texto: 'Puedes reservar tu cita aquí, eligiendo el día y la hora que te acomoden: [web]' },
    { titulo: 'Puede venir acompañada', texto: 'Sí, puede acompañarte una persona.' },
    { titulo: 'Precios', texto: 'Puedes ver todos los servicios y precios aquí: [web]' },
  ],
};

async function leerConfig(db) {
  const s = await db.doc('config/bandeja').get();
  return { ...PREDETERMINADO, ...(s.exists ? s.data() : {}) };
}

// ---------------------------------------------------------------- Horario de atención
const esHora = (h) => typeof h === 'string' && /^\d{1,2}:\d{2}$/.test(h) && agenda.aMin(h) <= 24 * 60;
const grupoDe = (dia) => (dia === 'sab' ? 'sab' : dia === 'dom' ? 'dom' : 'lv');

function abierto(cfg, ahora = Date.now()) {
  const fecha = agenda.fechaLima(ahora);
  if (feriadosDelAnio(Number(fecha.slice(0, 4))).some((f) => f.fecha === fecha)) return false;
  const h = (cfg.horario || {})[grupoDe(agenda.diaSemana(fecha))];
  if (!h) return false;
  const min = Math.floor((ahora - agenda.instante(fecha, 0)) / 60000);
  return min >= agenda.aMin(h.desde) && min < agenda.aMin(h.hasta);
}

// '20:00' → '8:00 p. m.'
function horaTxt(h) {
  const m = agenda.aMin(h), hh = Math.floor(m / 60) % 24, mm = m % 60;
  return `${hh % 12 || 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
}
// "de lunes a viernes de 7:00 a. m. a 8:00 p. m. y los sábados de 8:00 a. m. a 3:00 p. m."
function horarioTexto(cfg) {
  const h = cfg.horario || {};
  const partes = [['lv', 'de lunes a viernes'], ['sab', 'los sábados'], ['dom', 'los domingos']]
    .filter(([k]) => h[k]).map(([k, n]) => `${n} de ${horaTxt(h[k].desde)} a ${horaTxt(h[k].hasta)}`);
  if (!partes.length) return 'en horario de oficina';
  return partes.length === 1 ? partes[0] : partes.slice(0, -1).join(', ') + ' y ' + partes[partes.length - 1];
}

// [horario], [web], [dirección], [referencia], [maps], [whatsapp] → su valor.
function llenar(texto, cfg, consultorio = {}) {
  const valores = {
    horario: horarioTexto(cfg), web: wa.base(), direccion: consultorio.direccion || '', referencia: consultorio.referencia || '',
    maps: consultorio.mapsUrl || '', whatsapp: String(consultorio.whatsapp || '').replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3'),
  };
  return String(texto || '').replace(/\[([^\]\n]{1,20})\]/g, (m, e) => {
    const k = e.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    return valores[k] != null && valores[k] !== '' ? valores[k] : m;
  }).replace(/([ap]\. m\.)\./g, '$1'); // "3:00 p. m.." → "3:00 p. m."
}

// Limpia lo que llega del panel. Devuelve { datos } o { error }.
function validar(b) {
  const datos = {};
  const texto = (v, max) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim().slice(0, max);
  if (b.activa !== undefined) datos.activa = b.activa === true;
  if (b.horario !== undefined) {
    const horario = {};
    for (const k of ['lv', 'sab', 'dom']) {
      const h = b.horario && b.horario[k];
      if (!h) { horario[k] = null; continue; }
      if (!esHora(h.desde) || !esHora(h.hasta) || agenda.aMin(h.hasta) <= agenda.aMin(h.desde)) return { error: 'Revisa el horario: la hora de cierre debe ser después de la de apertura.' };
      horario[k] = { desde: agenda.aHora(agenda.aMin(h.desde)), hasta: agenda.aHora(agenda.aMin(h.hasta)) };
    }
    datos.horario = horario;
  }
  for (const k of ['textoDentro', 'textoFuera']) {
    if (b[k] === undefined) continue;
    datos[k] = texto(b[k], 700);
    if (!datos[k]) return { error: 'Escribe las dos respuestas automáticas.' };
  }
  if (b.celular !== undefined) {
    const c = String(b.celular || '').replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, '');
    if (c && !/^9\d{8}$/.test(c)) return { error: 'El celular para el aviso debe tener 9 dígitos y empezar con 9.' };
    datos.celular = c;
  }
  if (b.frecuencia !== undefined) {
    const f = Number(b.frecuencia);
    if (!FRECUENCIAS.includes(f)) return { error: 'Elige cada cuánto te llega el aviso (como máximo 1 por hora).' };
    datos.frecuencia = f;
  }
  if (b.rapidas !== undefined) {
    if (!Array.isArray(b.rapidas) || b.rapidas.length > 15) return { error: 'Máximo 15 respuestas rápidas.' };
    datos.rapidas = [];
    for (const r of b.rapidas) {
      const titulo = texto(r && r.titulo, 30), t = texto(r && r.texto, 1000);
      if (!titulo && !t) continue;
      if (!titulo || !t) return { error: 'Cada respuesta rápida necesita un nombre corto y su texto.' };
      datos.rapidas.push({ titulo, texto: t });
    }
  }
  return { datos };
}

async function guardarConfig(db, b) {
  const r = validar(b || {});
  if (r.error) return r;
  await db.doc('config/bandeja').set({ ...r.datos, actualizadoEn: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  return { ok: true };
}

// ---------------------------------------------------------------- Mensajes que llegan
// Id del documento de la conversación: el número, o el BSUID si Meta no manda número.
const chatId = (contacto) => String(contacto || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 80);
const nueve = (contacto) => { const d = String(contacto || ''); return /^519\d{8}$/.test(d) ? d.slice(2) : null; };

// Qué escribió la paciente, en una línea para la lista y en un objeto para el chat.
function leerContenido(m) {
  const t = m.type;
  if (t === 'text') return { tipo: 'texto', texto: (m.text && m.text.body) || '' };
  if (t === 'button') return { tipo: 'boton', texto: (m.button && m.button.text) || 'Tocó un botón' };
  if (t === 'interactive') {
    const r = m.interactive && (m.interactive.button_reply || m.interactive.list_reply);
    return { tipo: 'boton', texto: (r && r.title) || 'Tocó un botón' };
  }
  if (['image', 'audio', 'document', 'video', 'sticker'].includes(t)) {
    const x = m[t] || {};
    const tipo = { image: 'imagen', audio: 'audio', document: 'documento', video: 'video', sticker: 'imagen' }[t];
    return { tipo, texto: x.caption || '', media: { id: x.id || null, mime: x.mime_type || '', nombre: x.filename || '' } };
  }
  if (t === 'location') { const l = m.location || {}; return { tipo: 'ubicacion', texto: `${l.name || l.address || 'Ubicación'} · https://maps.google.com/?q=${l.latitude},${l.longitude}` }; }
  if (t === 'reaction') return { tipo: 'reaccion', texto: `Reaccionó ${(m.reaction && m.reaction.emoji) || ''}`.trim() };
  if (t === 'contacts') return { tipo: 'otro', texto: 'Envió un contacto' };
  return { tipo: 'otro', texto: 'Mensaje que el panel no puede mostrar (revísalo cuando la paciente vuelva a escribir)' };
}
const resumen = (c) => (({ imagen: 'Foto', audio: 'Audio', documento: 'Documento', video: 'Video' })[c.tipo] ? `${({ imagen: 'Foto', audio: 'Audio', documento: 'Documento', video: 'Video' })[c.tipo]}${c.texto ? ' · ' + c.texto : ''}` : c.tipo === 'boton' ? `Tocó: ${c.texto}` : c.texto).slice(0, 140);

// ¿Quién es? Por su número (celular de su ficha) o por la cita del botón que tocó.
async function reconocer(db, contacto, citaId) {
  if (citaId) {
    const c = await db.doc(`citas/${citaId}`).get();
    if (c.exists && c.data().pacienteId) return c.data().pacienteId;
  }
  const cel = nueve(contacto);
  if (cel) {
    const s = await db.collection('pacientes').where('celular', '==', cel).limit(1).get();
    if (!s.empty) return s.docs[0].id;
  }
  const s = await db.collection('pacientes').where('waIds', 'array-contains', contacto).limit(1).get();
  return s.empty ? null : s.docs[0].id;
}

// Guarda lo que escribió la paciente. citaId: si tocó un botón de su cita (ya verificado con la firma).
async function entrante(db, m, contacto, perfil, citaId) {
  const id = chatId(contacto);
  if (!id) return null;
  const c = leerContenido(m);
  const ahora = Date.now();
  const ref = db.doc(`waChats/${id}`);
  const antes = await ref.get();
  const d = antes.exists ? antes.data() : {};
  const pacienteId = d.pacienteId || await reconocer(db, contacto, citaId).catch(() => null);
  if (pacienteId && !d.pacienteId) {
    await db.doc(`pacientes/${pacienteId}`).set({ waIds: admin.firestore.FieldValue.arrayUnion(contacto) }, { merge: true }).catch(() => {});
  }
  // Un botón ya lo responde la app sola: queda en el chat, pero no cuenta como mensaje por leer.
  const porLeer = c.tipo !== 'boton' && c.tipo !== 'reaccion';
  const mid = String(m.id || '').replace(/\//g, '');
  await (mid ? ref.collection('mensajes').doc(mid) : ref.collection('mensajes').doc()).set({
    de: 'paciente', tipo: c.tipo, texto: c.texto, ...(c.media ? { media: c.media } : {}), en: ts(ahora),
  });
  await ref.set({
    contacto, numero: nueve(contacto) || d.numero || null, perfil: (perfil && String(perfil).slice(0, 60)) || d.perfil || null,
    pacienteId: pacienteId || null, ultimoTexto: resumen(c), ultimoDe: 'paciente', ultimoEn: ts(ahora), ultimoEntranteEn: ts(ahora),
    // Si estaba archivada y vuelve a escribir, regresa sola a la lista (con su historial).
    archivadaEn: admin.firestore.FieldValue.delete(),
    ...(porLeer ? { noLeidos: admin.firestore.FieldValue.increment(1), porLeerDesde: d.noLeidos ? d.porLeerDesde || ts(ahora) : ts(ahora) } : {}),
  }, { merge: true });
  return { id, porLeer };
}

// ---------------------------------------------------------------- Mensajes que salen
async function anotarSaliente(db, id, { tipo = 'texto', texto, waId, por }) {
  const ahora = Date.now();
  const ref = db.doc(`waChats/${id}`);
  const doc = waId ? ref.collection('mensajes').doc(String(waId).replace(/\//g, '')) : ref.collection('mensajes').doc();
  await doc.set({ de: 'consultorio', tipo, texto, en: ts(ahora), estado: 'enviado', por: por || 'panel' });
  await ref.set({ ultimoTexto: String(texto).slice(0, 140), ultimoDe: 'consultorio', ultimoEn: ts(ahora) }, { merge: true });
  // Para saber si llegó y si lo leyó (api/whatsapp.js › estado).
  if (waId) await db.doc(`waMensajes/${waId}`).set({ chat: id, msg: doc.id, enviadoEn: ts(ahora) }).catch(() => {});
}

const idMeta = (r) => (r && r.messages && r.messages[0] && r.messages[0].id) || r || null;

// Respuesta escrita desde el panel (solo dentro de las 24 h).
async function responder(db, id, texto, por) {
  texto = String(texto || '').replace(/\r\n?/g, '\n').trim();
  if (!texto) return { error: 'Escribe la respuesta.' };
  if (texto.length > 4000) return { error: 'El mensaje es muy largo.' };
  const s = await db.doc(`waChats/${id}`).get();
  if (!s.exists) return { error: 'Esta conversación ya no existe.' };
  const c = s.data();
  if (ms(c.ultimoEntranteEn) + VENTANA < Date.now()) return { error: 'Pasaron más de 24 h desde su último mensaje: usa "Enviar mensaje para retomar".', fuera: true };
  const r = await wa.enviarTexto(c.contacto, texto);
  await anotarSaliente(db, id, { texto, waId: idMeta(r), por: por || 'panel' });
  await db.doc(`waChats/${id}`).update({ noLeidos: 0 });
  return { ok: true };
}

// Pasadas las 24 h: mensaje aprobado por Meta para que la paciente responda y se abra otra vez la conversación.
async function retomar(db, id, por) {
  const s = await db.doc(`waChats/${id}`).get();
  if (!s.exists) return { error: 'Esta conversación ya no existe.' };
  const c = s.data();
  let cel = c.numero;
  if (!cel && c.pacienteId) { const p = await db.doc(`pacientes/${c.pacienteId}`).get(); cel = p.exists ? p.data().celular : null; }
  if (!cel) return { error: 'No tenemos su número de celular (escribió con nombre de usuario). Espera a que vuelva a escribir.' };
  let waId;
  try { waId = await watextos.enviar(db, 'retomar', cel, {}); }
  catch (e) { return { error: e.sinAprobar ? 'Meta todavía no aprueba el mensaje para retomar. Envíalo a aprobación en WhatsApp › Bandeja.' : e.message }; }
  const cfg = await watextos.leer(db);
  const texto = (cfg.plantillas.retomar && cfg.plantillas.retomar.activa && cfg.plantillas.retomar.activa.texto) || watextos.PLANTILLAS.retomar.texto;
  await anotarSaliente(db, id, { tipo: 'plantilla', texto, waId, por: por || 'panel' });
  await db.doc(`waChats/${id}`).update({ retomadoEn: ts(Date.now()), noLeidos: 0 });
  return { ok: true };
}

// Respuesta automática con la bandeja activa: "te respondemos pronto" (en horario) o el horario (fuera).
// Devuelve el texto enviado, o null si no correspondía.
async function respuestaAutomatica(db, contacto) {
  const cfg = await leerConfig(db);
  if (!cfg.activa) return null;
  const consultorio = await leerConsultorio(db);
  const texto = llenar(abierto(cfg) ? cfg.textoDentro : cfg.textoFuera, cfg, consultorio);
  const r = await wa.enviarTexto(contacto, texto);
  await anotarSaliente(db, chatId(contacto), { tipo: 'automatica', texto, waId: idMeta(r), por: 'auto' }).catch(() => {});
  return texto;
}

// ---------------------------------------------------------------- Aviso al celular del doctor
// "Tienes N mensajes nuevos…": como máximo 1 cada `frecuencia` minutos, solo si hay mensajes sin leer que llegaron
// después del último aviso, y no en el horario de silencio (Panel › Consultorio › Recordatorios).
async function avisar(db, ahora = Date.now()) {
  const cfg = await leerConfig(db);
  if (!cfg.activa) return { avisado: false, motivo: 'bandeja apagada' };
  const consultorio = await leerConsultorio(db);
  const cel = cfg.celular || (consultorio.avisoDoctor && consultorio.avisoDoctor.celular);
  if (!cel) return { avisado: false, motivo: 'sin celular' };
  const sil = consultorio.silencio || { desde: 22, hasta: 6 };
  const hora = new Date(ahora - 5 * H).getUTCHours();
  if (hora >= sil.desde || hora < sil.hasta) return { avisado: false, motivo: 'silencio' };

  const tRef = db.doc('tareas/bandeja');
  const tSnap = await tRef.get();
  const ultimo = ms(tSnap.exists && tSnap.data().ultimoAvisoEn);
  if (ahora - ultimo < (Number(cfg.frecuencia) || 45) * 60000) return { avisado: false, motivo: 'espera' };
  const snap = await db.collection('waChats').where('noLeidos', '>', 0).get();
  const chats = snap.docs.map((d) => d.data());
  if (!chats.some((c) => ms(c.ultimoEntranteEn) > ultimo)) return { avisado: false, motivo: 'nada nuevo' };
  const cantidad = chats.reduce((n, c) => n + (Number(c.noLeidos) || 0), 0);

  // Se aparta el turno antes de enviar: si llegan dos mensajes a la vez, sale un solo aviso.
  const tomado = await db.runTransaction(async (tx) => {
    const s = await tx.get(tRef);
    if (ahora - ms(s.exists && s.data().ultimoAvisoEn) < (Number(cfg.frecuencia) || 45) * 60000) return false;
    tx.set(tRef, { ultimoAvisoEn: ts(ahora) }, { merge: true });
    return true;
  });
  if (!tomado) return { avisado: false, motivo: 'espera' };
  try {
    await watextos.enviar(db, 'avisoBandeja', cel, { cantidad: String(cantidad) });
  } catch (e) {
    await tRef.set({ ultimoAvisoEn: ts(ultimo), error: e.message }, { merge: true });
    return { avisado: false, motivo: e.message };
  }
  await tRef.set({ error: null, ultimaCantidad: cantidad }, { merge: true });
  return { avisado: true, cantidad };
}

// ---------------------------------------------------------------- Lo que ve el panel
const nombreDe = (p) => (p ? [p.nombres, p.apellidos].filter(Boolean).join(' ') : '');

async function listar(db) {
  const [snap, cfg] = await Promise.all([db.collection('waChats').orderBy('ultimoEn', 'desc').limit(150).get(), leerConfig(db)]);
  const ids = [...new Set(snap.docs.map((d) => d.data().pacienteId).filter(Boolean))];
  const pacs = {};
  await Promise.all(ids.map(async (id) => { const p = await db.doc(`pacientes/${id}`).get(); if (p.exists) pacs[id] = p.data(); }));
  const ahora = Date.now();
  const chats = snap.docs.map((d) => {
    const c = d.data();
    const p = pacs[c.pacienteId];
    return {
      id: d.id, nombre: nombreDe(p) || c.perfil || null, numero: c.numero || (p && p.celular ? '51' + p.celular : null),
      paciente: !!p, ultimoTexto: c.ultimoTexto || '', ultimoDe: c.ultimoDe || '', ultimoEn: ms(c.ultimoEn),
      noLeidos: Number(c.noLeidos) || 0, abierta: ms(c.ultimoEntranteEn) + VENTANA > ahora, archivada: !!c.archivadaEn,
    };
  });
  return { chats, noLeidos: chats.filter((c) => !c.archivada).reduce((n, c) => n + c.noLeidos, 0), activa: !!cfg.activa };
}

async function ver(db, id) {
  const ref = db.doc(`waChats/${id}`);
  const s = await ref.get();
  if (!s.exists) return null;
  const c = s.data();
  const [msjs, pSnap, consultorio, cfg] = await Promise.all([
    ref.collection('mensajes').orderBy('en', 'desc').limit(120).get(),
    c.pacienteId ? db.doc(`pacientes/${c.pacienteId}`).get() : null,
    leerConsultorio(db), leerConfig(db),
  ]);
  const p = pSnap && pSnap.exists ? pSnap.data() : null;
  let proxima = null;
  if (p) {
    const citas = await db.collection('citas').where('pacienteId', '==', c.pacienteId).get();
    const ahora = Date.now();
    const vig = citas.docs.map((d) => d.data()).filter((x) => ['confirmada', 'pendiente'].includes(x.estado) && ms(x.inicio) > ahora).sort((a, b) => ms(a.inicio) - ms(b.inicio))[0];
    if (vig) proxima = { servicio: vig.servicioNombre + (vig.conConsulta ? ' + consulta' : ''), inicio: ms(vig.inicio), estado: vig.estado, codigo: vig.codigo || '' };
  }
  const tpl = await watextos.leer(db);
  const r = tpl.plantillas.retomar;
  return {
    id, nombre: nombreDe(p) || c.perfil || null, perfil: c.perfil || null, numero: c.numero || (p && p.celular ? '51' + p.celular : null),
    pacienteId: p ? c.pacienteId : null, proxima, ventanaHasta: ms(c.ultimoEntranteEn) + VENTANA, archivada: !!c.archivadaEn,
    mensajes: msjs.docs.reverse().map((d) => { const m = d.data(); return { id: d.id, de: m.de, tipo: m.tipo, texto: m.texto || '', media: m.media ? { mime: m.media.mime, nombre: m.media.nombre } : null, en: ms(m.en), estado: m.estado || null, por: m.por || null }; }),
    rapidas: cfg.rapidas.map((x) => ({ titulo: x.titulo, texto: llenar(x.texto, cfg, consultorio) })),
    retomar: { texto: (r && r.activa && r.activa.texto) || watextos.PLANTILLAS.retomar.texto, aprobado: !!(r && r.activa) },
  };
}

// "Ya la atendí": sale de la lista (no se borra). archivada:false la devuelve.
async function archivar(db, id, archivada = true) {
  const ref = db.doc(`waChats/${id}`);
  if (!(await ref.get()).exists) return { error: 'Esta conversación ya no existe.' };
  await ref.update(archivada ? { archivadaEn: ts(Date.now()), noLeidos: 0, porLeerDesde: null } : { archivadaEn: admin.firestore.FieldValue.delete() });
  return { ok: true };
}

// Borra del panel la conversación completa (mensajes y fotos). En el WhatsApp de la paciente sigue igual;
// sus citas y su ficha no se tocan. Si vuelve a escribir, empieza una conversación nueva.
async function borrar(db, id) {
  const ref = db.doc(`waChats/${id}`);
  if (!(await ref.get()).exists) return { ok: true };
  for (;;) {
    const lote = await ref.collection('mensajes').limit(400).get();
    if (lote.empty) break;
    const b = db.batch();
    lote.docs.forEach((d) => b.delete(d.ref));
    await b.commit();
    if (lote.size < 400) break;
  }
  await ref.delete();
  return { ok: true };
}

async function marcarLeido(db, id) {
  await db.doc(`waChats/${id}`).set({ noLeidos: 0, porLeerDesde: null }, { merge: true });
}

// Foto, audio o documento: se pide a Meta en el momento.
async function media(db, id, msg) {
  const s = await db.doc(`waChats/${id}/mensajes/${msg}`).get();
  const m = s.exists ? s.data().media : null;
  if (!m || !m.id) return { error: 'Este mensaje no tiene archivo.' };
  return wa.descargarMedia(m.id);
}

// Ajustes para Panel › WhatsApp › Bandeja.
async function vistaConfig(db) {
  const [cfg, consultorio] = await Promise.all([leerConfig(db), leerConsultorio(db)]);
  return {
    activa: !!cfg.activa, horario: cfg.horario, textoDentro: cfg.textoDentro, textoFuera: cfg.textoFuera,
    celular: cfg.celular, celularConsultorio: (consultorio.avisoDoctor && consultorio.avisoDoctor.celular) || '',
    frecuencia: cfg.frecuencia, frecuencias: FRECUENCIAS, rapidas: cfg.rapidas, horarioTexto: horarioTexto(cfg), abiertoAhora: abierto(cfg),
  };
}

module.exports = {
  PREDETERMINADO, FRECUENCIAS, VENTANA, leerConfig, guardarConfig, validar, abierto, horarioTexto, llenar, chatId, leerContenido,
  entrante, anotarSaliente, responder, retomar, respuestaAutomatica, avisar, listar, ver, marcarLeido, archivar, borrar, media, vistaConfig,
};
