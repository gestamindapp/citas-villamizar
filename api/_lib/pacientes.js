// Pestaña "Pacientes" del panel: buscar, corregir, desbloquear, borrar y empezar desde cero.
// Cada cambio se anota en la colección "registro" (la app solo agrega; nunca edita ni borra anotaciones).
// Más adelante el registro pasará a un archivero con bloqueo de retención de 10 años.
const { admin } = require('./firebase');
const agenda = require('./agenda');
const pac = require('./paciente');
const cal = require('./calendario');
const { leerConsultorio } = require('./consultorio');
const { leerTodo, descripcionEvento } = require('./confirmacion');
const { hashCaptura } = require('./lector');
const bandeja = require('./bandeja');

const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);
const ms = (v) => (v && v.toMillis ? v.toMillis() : null);
const idValido = (id) => typeof id === 'string' && id.length > 0 && id.length < 40 && !id.includes('/');
const TEXTO_DESDE_CERO = 'BORRAR TODO';
const CAMPOS = { tipoDoc: 'Documento', dni: 'Número', nombres: 'Nombres', apellidos: 'Apellidos', fechaNacimiento: 'Fecha de nacimiento', celular: 'Celular', correo: 'Correo' };
const MOTIVOS = ['La paciente lo pidió', 'Registro de prueba', 'Datos duplicados', 'Otro'];

const documentoTexto = (p) => `${p.tipoDoc && p.tipoDoc !== 'DNI' ? p.tipoDoc : 'DNI'} ${p.dni || ''}`.trim();
const nombreCompleto = (p) => `${p.nombres || ''} ${p.apellidos || ''}`.trim();
const bloqueada = (p, ahora) => !!(p.intentos && p.intentos.hasta > ahora);
// Una cita "por venir" que todavía cuenta: confirmada, o pendiente que no venció.
const vigente = (c, ahora) => ms(c.inicio) > ahora && (c.estado === 'confirmada' || (c.estado === 'pendiente' && agenda.ocupa(c, ahora)));

// Anota un cambio en el registro. "por": correo de quien lo hizo (o "clave de emergencia").
function anotar(db, datos, tx) {
  const ref = db.collection('registro').doc();
  const doc = { por: 'panel', ...datos, en: admin.firestore.FieldValue.serverTimestamp() };
  return tx ? tx.set(ref, doc) : ref.set(doc);
}

function resumenCita(d, ahora) {
  const c = d.data();
  const ini = ms(c.inicio);
  const vencida = c.estado === 'pendiente' && !agenda.ocupa(c, ahora);
  return {
    id: d.id, codigo: c.codigo || '', inicio: ini, servicio: (c.servicioNombre || c.servicioId || '') + (c.conConsulta ? ' + consulta' : ''),
    estado: vencida ? 'vencida' : c.estado, pasada: ini <= ahora,
    pagado: (c.pago && c.pago.metodo !== 'saldo' ? c.pago.monto || 0 : 0) + (c.saldoUsado || 0),
  };
}

// Lista con buscador. q: parte del documento, del nombre o del celular. Sin q: las más recientes.
async function listar(db, q) {
  const ahora = Date.now();
  const [pSnap, cSnap] = await Promise.all([
    db.collection('pacientes').get(),
    db.collection('citas').where('inicio', '>=', ts(ahora)).get(),
  ]);
  const proxima = {};
  cSnap.forEach((d) => {
    const c = d.data();
    if (!vigente(c, ahora)) return;
    if (!proxima[c.pacienteId] || ms(c.inicio) < proxima[c.pacienteId]) proxima[c.pacienteId] = ms(c.inicio);
  });
  const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const buscado = sinTildes(q).trim();
  const digitos = buscado.replace(/\D/g, '');
  const todas = pSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const filtradas = !buscado ? todas : todas.filter((p) => {
    if (sinTildes(nombreCompleto(p)).includes(buscado)) return true;
    if (sinTildes(p.dni).includes(buscado.replace(/[\s-]/g, ''))) return true;
    return digitos.length >= 3 && String(p.celular || '').includes(digitos);
  });
  filtradas.sort((a, b) => (ms(b.creadoEn) || 0) - (ms(a.creadoEn) || 0));
  return {
    total: todas.length,
    encontradas: filtradas.length,
    pacientes: filtradas.slice(0, 50).map((p) => ({
      id: p.id, nombre: nombreCompleto(p), documento: documentoTexto(p), celular: p.celular || '',
      proxima: proxima[p.id] || null, saldo: Math.max(0, Number(p.saldo) || 0),
      bloqueada: bloqueada(p, ahora), minutosBloqueo: bloqueada(p, ahora) ? Math.ceil((p.intentos.hasta - ahora) / 60000) : 0,
    })),
  };
}

// Ficha completa con sus citas (próximas primero, luego el historial).
async function ficha(db, id) {
  const ahora = Date.now();
  const [snap, citas] = await Promise.all([db.doc(`pacientes/${id}`).get(), db.collection('citas').where('pacienteId', '==', id).get()]);
  if (!snap.exists) return null;
  const p = snap.data();
  const lista = citas.docs.map((d) => resumenCita(d, ahora)).sort((a, b) => (a.pasada - b.pasada) || (a.pasada ? b.inicio - a.inicio : a.inicio - b.inicio));
  return {
    id, tipoDoc: p.tipoDoc || 'DNI', dni: p.dni || '', nombres: p.nombres || '', apellidos: p.apellidos || '',
    fechaNacimiento: p.fechaNacimiento || '', celular: p.celular || '', correo: p.correo || '',
    saldo: Math.max(0, Number(p.saldo) || 0), creadoEn: ms(p.creadoEn),
    bloqueada: bloqueada(p, ahora), minutosBloqueo: bloqueada(p, ahora) ? Math.ceil((p.intentos.hasta - ahora) / 60000) : 0,
    citas: lista,
    // Lo que impide borrarla: citas confirmadas que aún no pasan.
    confirmadas: lista.filter((c) => !c.pasada && c.estado === 'confirmada').map((c) => c.codigo),
  };
}

// Valida lo que llega del panel. Devuelve { datos } o { error }.
function validar(entrada) {
  const doc = pac.documento(entrada.tipoDoc, entrada.dni);
  if (doc.error) return { error: doc.error };
  const nombres = pac.nombrePropio(entrada.nombres);
  const apellidos = pac.nombrePropio(entrada.apellidos);
  if (nombres.length < 2) return { error: 'Escribe los nombres.' };
  if (apellidos.length < 2) return { error: 'Escribe los apellidos.' };
  const nac = pac.fechaNacimiento(entrada.fechaNacimiento, agenda.fechaLima(Date.now()));
  if (nac.error) return { error: nac.error.replace('tu ', 'la ') };
  const cel = pac.celular(entrada.celular);
  if (cel.error) return { error: cel.error };
  const mail = pac.correo(entrada.correo);
  if (mail.error) return { error: 'Revisa el correo (o déjalo vacío).' };
  return { datos: { tipoDoc: doc.tipoDoc, dni: doc.numDoc, nombres, apellidos, fechaNacimiento: nac.valor, celular: cel.valor, correo: mail.valor }, clave: doc.clave };
}

/**
 * Corrige los datos de una paciente. Se aplica solo:
 * - en sus citas que aún no pasan (las pasadas quedan como historial; si cambia el documento, también se enlazan a la ficha nueva),
 * - en Google Calendar (título y descripción) y, por lo mismo, en los recordatorios, que leen la cita al enviarse.
 */
async function editar(db, id, entrada, por) {
  const v = validar(entrada || {});
  if (v.error) return { error: v.error };
  const ahora = Date.now();
  const viejaRef = db.doc(`pacientes/${id}`);
  const nuevaRef = db.doc(`pacientes/${v.clave}`);
  const cambiaId = v.clave !== id;

  const r = await db.runTransaction(async (tx) => {
    const [snap, otra, citas] = await Promise.all([
      tx.get(viejaRef), cambiaId ? tx.get(nuevaRef) : null, tx.get(db.collection('citas').where('pacienteId', '==', id)),
    ]);
    if (!snap.exists) return { error: 'Esta paciente ya no existe.' };
    if (otra && otra.exists) return { error: `Ya hay otra paciente con ${documentoTexto(v.datos)}. Si es la misma persona, borra la ficha duplicada.` };
    const antes = snap.data();
    const cambios = Object.keys(CAMPOS)
      .filter((k) => String(antes[k] == null ? '' : antes[k]) !== String(v.datos[k] == null ? '' : v.datos[k]))
      .map((k) => ({ campo: CAMPOS[k], antes: antes[k] || '', despues: v.datos[k] || '' }));
    if (!cambios.length) return { sinCambios: true };

    const nuevo = { ...antes, ...v.datos, actualizadoEn: admin.firestore.FieldValue.serverTimestamp() };
    if (antes.celular && v.datos.celular !== antes.celular) nuevo.celularesAnteriores = [...(antes.celularesAnteriores || []), antes.celular].slice(-5);
    if (cambiaId) { tx.set(nuevaRef, nuevo); tx.delete(viejaRef); } else tx.set(viejaRef, nuevo);

    const proximas = [];
    citas.forEach((d) => {
      const c = d.data();
      const futura = ms(c.inicio) > ahora && c.estado !== 'cancelada';
      const upd = {};
      if (cambiaId) upd.pacienteId = v.clave;
      if (futura) {
        for (const k of Object.keys(CAMPOS)) upd[`paciente.${k}`] = v.datos[k];
        if (c.gcalEventId) proximas.push(d.id);
      }
      if (Object.keys(upd).length) tx.update(d.ref, upd);
    });
    anotar(db, { tipo: 'correccion', por, pacienteId: v.clave, ...(cambiaId ? { pacienteIdAnterior: id } : {}), nombre: nombreCompleto(v.datos), documento: documentoTexto(v.datos), cambios }, tx);
    return { cambios, proximas, citasActualizadas: citas.docs.filter((d) => ms(d.data().inicio) > ahora && d.data().estado !== 'cancelada').length };
  });
  if (r.error || r.sinCambios) return r;

  // Google Calendar: nuevo título y descripción en las citas confirmadas que vienen.
  let calendario = true;
  for (const citaId of r.proximas) {
    try {
      const { c, info, calId } = await leerTodo(db, citaId);
      const porRevisar = !!(c.pago && c.pago.revision === 'por-revisar');
      await cal.actualizarEvento(calId, c.gcalEventId, {
        summary: `${porRevisar ? '💲 ' : ''}${info.servicio} · ${info.paciente}`,
        description: descripcionEvento(info, !!c.pago),
      });
    } catch (e) { calendario = false; console.error('Calendario (corrección de paciente)', e.message); }
  }
  return { ok: true, id: v.clave, cambios: r.cambios, citasActualizadas: r.citasActualizadas, calendario };
}

async function desbloquear(db, id, por) {
  const ref = db.doc(`pacientes/${id}`);
  const snap = await ref.get();
  if (!snap.exists) return { error: 'Esta paciente ya no existe.' };
  const p = snap.data();
  await ref.update({ intentos: admin.firestore.FieldValue.delete() });
  await anotar(db, { tipo: 'desbloqueo', por, pacienteId: id, nombre: nombreCompleto(p), documento: documentoTexto(p) });
  return { ok: true };
}

// Todo lo que cuelga de unas citas: pagos (capturas), lecturas de capturas y avisos de WhatsApp.
async function refsDeCitas(db, citaDocs) {
  const refs = [];
  for (const d of citaDocs) {
    refs.push(d.ref);
    const pago = await db.doc(`pagos/${d.id}`).get();
    if (pago.exists) {
      refs.push(pago.ref);
      if (pago.data().captura) refs.push(db.doc(`lecturas/${hashCaptura(pago.data().captura)}`));
    }
    const msjs = await db.collection('waMensajes').where('citaId', '==', d.id).get();
    msjs.forEach((m) => refs.push(m.ref));
  }
  return refs;
}

async function borrarRefs(db, refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const lote = db.batch();
    refs.slice(i, i + 400).forEach((r) => lote.delete(r));
    await lote.commit();
  }
}

async function quitarEventos(db, ids) {
  ids = ids.filter(Boolean);
  if (!ids.length) return true;
  const consultorio = await leerConsultorio(db);
  const calId = cal.calendarioId(consultorio.correoAvisos);
  let ok = true;
  for (let i = 0; i < ids.length; i += 8) {
    await Promise.all(ids.slice(i, i + 8).map((e) => cal.borrarEvento(calId, e).catch((err) => { ok = false; console.error('Calendario (borrar)', err.message); })));
  }
  return ok;
}

/**
 * Borra una paciente: su ficha, sus citas (las horas quedan libres), sus capturas, sus eventos de Google Calendar
 * y sus avisos de WhatsApp. No se puede si tiene una cita confirmada que aún no pasa: primero hay que cancelarla.
 */
async function borrar(db, id, { motivo, confirmacion } = {}, por) {
  const snap = await db.doc(`pacientes/${id}`).get();
  if (!snap.exists) return { error: 'Esta paciente ya no existe.' };
  const p = snap.data();
  if (pac.documento(p.tipoDoc, confirmacion).numDoc !== p.dni) return { error: 'El número de documento escrito no coincide.' };
  const mot = MOTIVOS.includes(motivo) ? motivo : null;
  if (!mot) return { error: 'Elige el motivo.' };
  const ahora = Date.now();
  const citas = (await db.collection('citas').where('pacienteId', '==', id).get()).docs;
  const confirmadas = citas.filter((d) => d.data().estado === 'confirmada' && ms(d.data().inicio) > ahora);
  if (confirmadas.length) return { error: `No se puede borrar todavía: tiene ${confirmadas.length === 1 ? 'una cita confirmada' : `${confirmadas.length} citas confirmadas`} (${confirmadas.map((d) => d.data().codigo).join(', ')}). Cancélala primero en Citas.`, bloqueo: true };

  const refs = [snap.ref, ...(await refsDeCitas(db, citas))];
  if (p.celular) refs.push(db.doc(`waContactos/${p.celular}`), db.doc(`waContactos/51${p.celular}`));
  await anotar(db, {
    tipo: 'eliminacion', por, motivo: mot, pacienteId: id, nombre: nombreCompleto(p), documento: documentoTexto(p),
    citas: citas.map((d) => d.data().codigo).filter(Boolean), saldo: Math.max(0, Number(p.saldo) || 0),
  });
  await borrarRefs(db, refs);
  // Sus conversaciones de la bandeja (por su ficha, su celular o los ids de WhatsApp que usó).
  const chats = new Set((await db.collection('waChats').where('pacienteId', '==', id).get()).docs.map((d) => d.id));
  for (const c of [...(p.waIds || []), p.celular ? `51${p.celular}` : null]) { const x = bandeja.chatId(c); if (x) chats.add(x); }
  for (const c of chats) await bandeja.borrar(db, c).catch((e) => console.error('Bandeja (borrar)', e.message));
  const calendario = await quitarEventos(db, citas.map((d) => d.data().gcalEventId));
  return { ok: true, citas: citas.length, calendario };
}

// Lo que se borraría al empezar desde cero (y si algo lo impide).
async function resumenDesdeCero(db) {
  const ahora = Date.now();
  const [p, c] = await Promise.all([db.collection('pacientes').get(), db.collection('citas').get()]);
  const confirmadas = c.docs.filter((d) => d.data().estado === 'confirmada' && ms(d.data().inicio) > ahora).map((d) => d.data().codigo);
  return { pacientes: p.size, citas: c.size, confirmadas };
}

// Datos para la copia en Excel (una fila por cita; las pacientes sin citas van en una fila propia).
async function exportar(db) {
  const [pSnap, cSnap] = await Promise.all([db.collection('pacientes').get(), db.collection('citas').get()]);
  const pacientes = {};
  pSnap.forEach((d) => { pacientes[d.id] = d.data(); });
  const usadas = new Set();
  const fecha = (v) => (v ? new Date(ms(v) - 5 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '');
  const filas = cSnap.docs.map((d) => {
    const c = d.data();
    usadas.add(c.pacienteId);
    const p = pacientes[c.pacienteId] || c.paciente || {};
    return {
      documento: documentoTexto(p), nombres: p.nombres || '', apellidos: p.apellidos || '', nacimiento: p.fechaNacimiento || '', celular: p.celular || '', correo: p.correo || '',
      saldo: Number((pacientes[c.pacienteId] || {}).saldo) || 0,
      codigo: c.codigo || '', cita: fecha(c.inicio), servicio: (c.servicioNombre || '') + (c.conConsulta ? ' + consulta' : ''), estado: c.estado || '',
      precio: c.precio == null ? '' : c.precio, abono: c.pago ? c.pago.monto : '', operacion: c.pago ? c.pago.operacion || '' : '', reservadaEn: fecha(c.creadoEn),
    };
  });
  for (const [id, p] of Object.entries(pacientes)) {
    if (usadas.has(id)) continue;
    filas.push({ documento: documentoTexto(p), nombres: p.nombres || '', apellidos: p.apellidos || '', nacimiento: p.fechaNacimiento || '', celular: p.celular || '', correo: p.correo || '', saldo: Number(p.saldo) || 0, codigo: '', cita: '', servicio: '', estado: '', precio: '', abono: '', operacion: '', reservadaEn: '' });
  }
  filas.sort((a, b) => a.apellidos.localeCompare(b.apellidos) || a.cita.localeCompare(b.cita));
  return filas;
}

/**
 * Empezar desde cero: borra pacientes, citas, capturas, lecturas, avisos de WhatsApp y candados de horario,
 * y los eventos de citas en Google Calendar. Se mantiene: servicios, horarios, días bloqueados, consultorio,
 * textos, WhatsApp y el registro. No se puede si hay citas confirmadas que aún no pasan.
 */
async function desdeCero(db, { confirmacion, copia } = {}, por) {
  if (String(confirmacion || '').trim().toUpperCase() !== TEXTO_DESDE_CERO) return { error: `Escribe ${TEXTO_DESDE_CERO} para confirmar.` };
  const r = await resumenDesdeCero(db);
  if (r.confirmadas.length) return { error: `No se puede todavía: hay ${r.confirmadas.length} cita${r.confirmadas.length > 1 ? 's' : ''} confirmada${r.confirmadas.length > 1 ? 's' : ''} por venir (${r.confirmadas.slice(0, 5).join(', ')}${r.confirmadas.length > 5 ? '…' : ''}). Cancélalas primero en Citas.`, bloqueo: true };

  const cols = ['pacientes', 'citas', 'pagos', 'lecturas', 'waMensajes', 'waContactos', 'operaciones', 'turnos'];
  const snaps = await Promise.all(cols.map((c) => db.collection(c).get()));
  const eventos = snaps[1].docs.map((d) => d.data().gcalEventId);
  await anotar(db, { tipo: 'desde-cero', por, nombre: 'Borrado general', pacientes: snaps[0].size, citasBorradas: snaps[1].size, copia: !!copia });
  await borrarRefs(db, snaps.flatMap((s) => s.docs.map((d) => d.ref)));
  const calendario = await quitarEventos(db, eventos);
  return { ok: true, pacientes: snaps[0].size, citas: snaps[1].size, calendario };
}

// Últimas anotaciones del registro (solo lectura).
async function leerRegistro(db) {
  const snap = await db.collection('registro').orderBy('en', 'desc').limit(500).get();
  return snap.docs.map((d) => {
    const x = d.data();
    return {
      tipo: x.tipo, en: ms(x.en), por: x.por || 'panel', nombre: x.nombre || '', documento: x.documento || '', motivo: x.motivo || '',
      cambios: x.cambios || [], citas: x.citas || [], detalle: x.detalle || '', pacientes: x.pacientes, citasBorradas: x.citasBorradas, copia: !!x.copia, saldo: x.saldo || 0,
    };
  });
}

module.exports = { listar, ficha, editar, desbloquear, borrar, resumenDesdeCero, exportar, desdeCero, leerRegistro, MOTIVOS, TEXTO_DESDE_CERO, idValido };
