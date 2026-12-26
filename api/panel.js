// /api/panel — citas, días bloqueados y datos del consultorio. Solo con sesión del personal (Módulo 7).
// GET  ?vista=citas                 → citas de hoy en adelante
// GET  ?vista=consultorio           → datos del consultorio
// GET  ?vista=captura&id=…         → captura del abono de una cita
// POST {accion:'confirmar'|'cancelar'|'avisada', id} · {accion:'archivar', id, archivada?:false} → quitar de la lista (o devolver) una cancelada/vencida
// POST {accion:'corto', id, corto} → palabra del enlace corto del servicio (/s/<palabra>)
// GET  ?vista=servicios → categorías, servicios y grupos · POST {accion:'catalogo', op, …} → editarlos (ver _lib/catalogo.js)
// POST {accion:'asistira', id}  → la paciente confirmó por otro medio · {accion:'recuperar', id} → devuelve una hora liberada
// POST {accion:'pago', id, revision:'recibido'|'no-llego'}
// POST {accion:'consultorio', datos}
// GET  ?vista=whatsapp              → conexión con Meta y estado de los mensajes aprobados
// POST {accion:'whatsapp', op:'preparar'|'activar'|'desactivar'}
// POST {accion:'whatsapp', op:'plantilla', clave, texto}  → nueva versión del mensaje automático (Meta la revisa)
// POST {accion:'whatsapp', op:'respuesta', clave, texto}  → respuesta libre (cambia al instante)
// GET  ?vista=bandeja · ?vista=chat&id=… · ?vista=media&id=…&msg=… · ?vista=bandeja-config → Bandeja de mensajes (Módulo 6)
// POST {accion:'bandeja', op:'responder'|'retomar'|'leido'|'borrar', id, texto?} · {op:'archivar', id, archivada?:false} · {accion:'bandeja', op:'config', datos}
// GET  ?mes=AAAA-MM                 → feriados del mes (con su estado) + bloqueos vigentes
// POST {accion:'bloquear', desde, hasta, motivo, horaDesde?, horaHasta?, forzar?} → días completos o esas horas cada día
// POST {accion:'feriado', fecha, cerrado:true|false}
// POST {accion:'quitar'|'calendario', id}  → quitar (con su grupo) / reintentar Google Calendar
// GET  ?vista=pacientes&q=…          → buscar pacientes · ?vista=paciente&id=… → ficha con sus citas
// GET  ?vista=registro · ?vista=exportar · ?vista=desde-cero → registro de cambios, copia para Excel, resumen antes de borrar todo
// POST {accion:'paciente', op:'editar'|'desbloquear'|'borrar'|'desde-cero', …}
// Acceso (Módulo 7, ver _lib/acceso.js):
// GET  ?vista=acceso (sin sesión) → cómo se puede entrar · POST {accion:'entrar', clave} · {accion:'salir'}
// POST {accion:'google-iniciar', para:'entrar'|'confirmar'} → dirección de Google · {accion:'google-terminar', vuelta} → al volver a /panel?state=…&code=…
// GET  ?vista=yo → quién soy y qué puedo · ?vista=usuarios · POST {accion:'usuarios', op:'guardar'|'quitar', …}
// Cada pedido necesita la sesión (cookie) y el permiso de su sección. Las acciones delicadas piden volver a confirmar.
const crypto = require('crypto');
const { admin, getDb } = require('./_lib/firebase');
const agenda = require('./_lib/agenda');
const { feriadosDelMes, feriadosDelAnio } = require('./_lib/feriados');
const { cargarOcupados } = require('./_lib/ocupacion');
const cal = require('./_lib/calendario');
const { leerConsultorio, validarConsultorio } = require('./_lib/consultorio');
const { edadEn } = require('./_lib/paciente');
const { alConfirmar, alPagoRecibido, alCancelar, firma } = require('./_lib/confirmacion');
const wa = require('./_lib/whatsapp');
const watextos = require('./_lib/watextos');
const pacientes = require('./_lib/pacientes');
const { limiteDe } = require('./_lib/recordatorios');
const enlaces = require('./_lib/enlaces');
const catalogo = require('./_lib/catalogo');
const bandeja = require('./_lib/bandeja');
const acceso = require('./_lib/acceso');

const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);
const DIA_MS = 86400000;
// Un bloqueo de días completos: desde las 00:00 del primer día hasta las 00:00 del día siguiente al último (hora de Lima).
const rango = (desde, hasta) => ({ inicio: ts(agenda.instante(desde, 0)), fin: ts(agenda.instante(agenda.sumarDias(hasta, 1), 0)) });
const esHora = (h) => typeof h === 'string' && /^\d{1,2}:\d{2}$/.test(h) && agenda.aMin(h) < 24 * 60;
const hh = (h) => agenda.aHora(agenda.aMin(h)); // '08:00' → '8:00'

// Lo que ve el panel. Los bloqueos por horas de varios días comparten "grupo" y se muestran en una sola fila.
function aVista(docs) {
  const grupos = new Map();
  for (const d of docs) {
    const b = d.data();
    const clave = b.grupo || d.id;
    const desde = agenda.fechaLima(b.inicio.toMillis());
    const hasta = agenda.fechaLima(b.fin.toMillis() - 1);
    const g = grupos.get(clave);
    if (!g) {
      grupos.set(clave, { id: d.id, desde, hasta, motivo: b.motivo || '', tipo: b.tipo || 'manual',
        horaDesde: b.horaDesde || null, horaHasta: b.horaHasta || null, dias: 1, enCalendario: !!b.gcalEventId });
    } else {
      if (desde < g.desde) g.desde = desde;
      if (hasta > g.hasta) g.hasta = hasta;
      g.dias += 1;
      g.enCalendario = g.enCalendario && !!b.gcalEventId;
    }
  }
  return [...grupos.values()].sort((a, b) => a.desde.localeCompare(b.desde) || String(a.horaDesde).localeCompare(String(b.horaDesde)));
}

const tituloBloqueo = (b) => `Bloqueado · ${b.motivo || 'No disponible'}`;

// Pone en Google Calendar los bloqueos que aún no están. Si Google falla, el bloqueo sigue valiendo en la app.
async function alCalendario(db, docs) {
  const consultorio = await leerConsultorio(db);
  const calId = cal.calendarioId(consultorio.correoAvisos);
  let fallos = 0;
  for (let i = 0; i < docs.length; i += 8) {
    await Promise.all(docs.slice(i, i + 8).map(async ({ ref, b }) => {
      if (b.gcalEventId) return;
      try {
        const id = await cal.crearBloqueo(calId, b.horaDesde
          ? { titulo: tituloBloqueo(b), inicio: b.inicio.toMillis(), fin: b.fin.toMillis() }
          : { titulo: tituloBloqueo(b), desde: agenda.fechaLima(b.inicio.toMillis()), hasta: agenda.fechaLima(b.fin.toMillis() - 1) });
        await ref.update({ gcalEventId: id });
      } catch (e) { fallos += 1; console.error('Bloqueo en Google Calendar:', e.message); }
    }));
  }
  return fallos;
}

async function quitarDeCalendario(db, ids) {
  ids = ids.filter(Boolean);
  if (!ids.length) return;
  const consultorio = await leerConsultorio(db);
  const calId = cal.calendarioId(consultorio.correoAvisos);
  await Promise.all(ids.map((id) => cal.borrarEvento(calId, id).catch((e) => console.error('Quitar bloqueo de Google Calendar:', e.message))));
}

// Citas vigentes (pendientes o confirmadas) que caen dentro de alguno de los tramos a bloquear.
async function citasQueChocan(db, tramos, ahora) {
  const ini = Math.min(...tramos.map((t) => t.inicio));
  const fin = Math.max(...tramos.map((t) => t.fin));
  const snap = await db.collection('citas').where('inicio', '>=', ts(ini - DIA_MS)).where('inicio', '<', ts(fin)).get();
  const choques = [];
  snap.forEach((d) => {
    const c = d.data();
    if (!agenda.ocupa(c, ahora)) return;
    const ci = c.inicio.toMillis(), cf = c.fin.toMillis();
    if (!tramos.some((t) => ci < t.fin && cf > t.inicio)) return;
    const p = c.paciente || {};
    choques.push({ inicio: ci, fecha: agenda.fechaLima(ci), hora: agenda.aHora(Math.round((ci - agenda.instante(agenda.fechaLima(ci), 0)) / 60000)),
      nombre: [String(p.nombres || '').split(' ')[0], String(p.apellidos || '').charAt(0) ? String(p.apellidos).charAt(0) + '.' : ''].join(' ').trim(), codigo: c.codigo || '' });
  });
  return choques.sort((a, b) => a.inicio - b.inicio).map(({ inicio, ...x }) => x);
}

async function horarioProfesional(db) {
  const snap = await db.collection('profesionales').limit(1).get();
  return snap.empty ? {} : snap.docs[0].data().horario || {};
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  let body = {};
  if (req.method === 'POST') {
    try { body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}; }
    catch (e) { return res.status(400).json({ ok: false, error: 'Pedido mal formado.' }); }
  }

  try {
    const db = getDb();
    const bloqueos = db.collection('bloqueos');

    // ---- Entrar y salir (sin sesión)
    if (req.method === 'GET' && req.query.vista === 'acceso') return res.status(200).json({ ok: true, ...acceso.configPublica() });
    if (req.method === 'POST' && body.accion === 'entrar') {
      if (body.idToken) return res.status(400).json({ ok: false, error: 'El panel se actualizó. Recarga la página y entra otra vez.' });
      const r = await acceso.entrarClave(db, String(body.clave || ''));
      if (r.error) return res.status(r.sinAcceso ? 403 : 401).json({ ok: false, error: r.error, sinAcceso: !!r.sinAcceso });
      res.setHeader('Set-Cookie', acceso.cookieSesion(r.token));
      return res.status(200).json({ ok: true, yo: r.perfil });
    }
    if (req.method === 'POST' && body.accion === 'google-iniciar') {
      let correo = null;
      if (body.para === 'confirmar') {
        const s = await acceso.leerSesion(db, req);
        if (s.error) return res.status(401).json({ ok: false, error: s.error, expirada: !!s.expirada });
        correo = s.actor.correo;
      }
      const r = await acceso.iniciarGoogle(req, correo ? 'confirmar' : 'entrar', correo);
      if (r.error) return res.status(502).json({ ok: false, error: r.error });
      if (r.ida) res.setHeader('Set-Cookie', acceso.cookieIda(r.ida));
      return res.status(200).json({ ok: true, url: r.url });
    }
    if (req.method === 'POST' && body.accion === 'google-terminar') {
      const v = await acceso.terminarGoogle(req, body.vuelta);
      const fin = acceso.cookieIda('');
      res.setHeader('Set-Cookie', fin);
      if (v.error) return res.status(400).json({ ok: false, error: v.error, para: v.para });
      if (v.para === 'confirmar') {
        const s = await acceso.leerSesion(db, req);
        const r = s.error ? s : await acceso.reconfirmar(s, v.idToken);
        if (r.error) return res.status(400).json({ ok: false, error: r.error, para: v.para });
        return res.status(200).json({ ok: true, para: v.para });
      }
      const r = await acceso.entrarGoogle(db, v.idToken);
      if (r.error) return res.status(r.sinAcceso ? 403 : 400).json({ ok: false, error: r.error, sinAcceso: !!r.sinAcceso });
      res.setHeader('Set-Cookie', [fin, acceso.cookieSesion(r.token)]);
      return res.status(200).json({ ok: true, para: v.para, yo: r.perfil });
    }
    if (req.method === 'POST' && body.accion === 'salir') {
      await acceso.salir(db, req);
      res.setHeader('Set-Cookie', acceso.cookieBorrar());
      return res.status(200).json({ ok: true });
    }

    // ---- Sesión y permiso de la sección
    const sesion = await acceso.leerSesion(db, req, { auto: req.headers['x-auto'] === '1' });
    if (sesion.error) {
      res.setHeader('Set-Cookie', acceso.cookieBorrar());
      return res.status(401).json({ ok: false, error: sesion.error, expirada: !!sesion.expirada });
    }
    const actor = sesion.actor;
    const por = acceso.quien(actor);
    const seccion = acceso.seccionDe(req.method, req.query, body);
    if (seccion === 'x') return res.status(400).json({ ok: false, error: 'Acción no reconocida.' });
    if (!acceso.puede(actor, seccion) || (seccion === 'delicadas' && !acceso.puede(actor, 'pac'))) {
      return res.status(403).json({ ok: false, error: `No tienes permiso para ${acceso.nombreSeccion(seccion)}. Pídeselo al administrador.`, sinPermiso: true });
    }
    if (seccion === 'delicadas' && req.method === 'POST' && !(await acceso.reconfirmado(actor, body))) {
      return res.status(403).json({ ok: false, error: actor.via === 'clave' ? 'Escribe otra vez la clave de emergencia para confirmar.' : 'Vuelve a confirmar con Google para hacer esto.', reconfirmar: true });
    }

    if (req.method === 'GET' && req.query.vista === 'yo') return res.status(200).json({ ok: true, yo: acceso.perfil(actor) });
    if (req.method === 'GET' && req.query.vista === 'usuarios') return res.status(200).json({ ok: true, ...(await acceso.listar(db, actor)) });
    if (req.method === 'POST' && body.accion === 'usuarios') {
      const r = body.op === 'quitar' ? await acceso.quitar(db, actor, body.correo)
        : body.op === 'guardar' ? await acceso.guardar(db, actor, body.datos) : { error: 'Acción no reconocida.' };
      if (r.error) return res.status(r.status || 400).json({ ok: false, error: r.error });
      return res.status(200).json({ ok: true, ...(await acceso.listar(db, actor)) });
    }

    if (req.method === 'GET' && req.query.vista === 'citas') return res.status(200).json({ ok: true, ...(await listarCitas(db)) });
    if (req.method === 'GET' && req.query.vista === 'consultorio') return res.status(200).json({ ok: true, consultorio: await leerConsultorio(db) });
    if (req.method === 'GET' && req.query.vista === 'servicios') {
      const [cat, { textoEnlaceServicio }] = await Promise.all([catalogo.vistaPanel(db), leerConsultorio(db)]);
      return res.status(200).json({ ok: true, ...cat, textoEnlaceServicio });
    }
    if (req.method === 'GET' && req.query.vista === 'whatsapp') {
      const consultorio = await leerConsultorio(db);
      const conexion = await wa.probar();
      const textos = await watextos.vistaPanel(db);
      return res.status(200).json({ ok: true, configurado: wa.configurado(), activo: !!consultorio.whatsappActivo, conexion, ...textos, webhook: !!process.env.WHATSAPP_VERIFY_TOKEN });
    }
    // ---- Bandeja de mensajes
    if (req.method === 'GET' && req.query.vista === 'bandeja') return res.status(200).json({ ok: true, ...(await bandeja.listar(db)) });
    if (req.method === 'GET' && req.query.vista === 'bandeja-config') return res.status(200).json({ ok: true, ...(await bandeja.vistaConfig(db)) });
    if (req.method === 'GET' && (req.query.vista === 'chat' || req.query.vista === 'media')) {
      const id = bandeja.chatId(req.query.id);
      if (!id || id !== String(req.query.id)) return res.status(400).json({ ok: false, error: 'Falta la conversación.' });
      if (req.query.vista === 'chat') {
        const chat = await bandeja.ver(db, id);
        return chat ? res.status(200).json({ ok: true, chat }) : res.status(404).json({ ok: false, error: 'Esta conversación ya no existe.' });
      }
      const msg = String(req.query.msg || '');
      if (!msg || msg.includes('/')) return res.status(400).json({ ok: false, error: 'Falta el mensaje.' });
      const r = await bandeja.media(db, id, msg);
      return r.error ? res.status(404).json({ ok: false, error: r.error }) : res.status(200).json({ ok: true, ...r });
    }
    if (req.method === 'GET' && req.query.vista === 'pacientes') return res.status(200).json({ ok: true, ...(await pacientes.listar(db, String(req.query.q || '').slice(0, 60))) });
    if (req.method === 'GET' && req.query.vista === 'paciente') {
      if (!pacientes.idValido(req.query.id)) return res.status(400).json({ ok: false, error: 'Falta la paciente.' });
      const p = await pacientes.ficha(db, req.query.id);
      return p ? res.status(200).json({ ok: true, paciente: p, motivos: pacientes.MOTIVOS }) : res.status(404).json({ ok: false, error: 'Esta paciente ya no existe.' });
    }
    if (req.method === 'GET' && req.query.vista === 'registro') return res.status(200).json({ ok: true, registro: await pacientes.leerRegistro(db) });
    if (req.method === 'GET' && req.query.vista === 'exportar') return res.status(200).json({ ok: true, filas: await pacientes.exportar(db) });
    if (req.method === 'GET' && req.query.vista === 'desde-cero') return res.status(200).json({ ok: true, ...(await pacientes.resumenDesdeCero(db)), texto: pacientes.TEXTO_DESDE_CERO });
    if (req.method === 'GET' && req.query.vista === 'captura') {
      const id = String(req.query.id || '');
      if (!id || id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      const snap = await db.doc(`pagos/${id}`).get();
      return res.status(200).json({ ok: true, captura: snap.exists ? snap.data().captura : null });
    }

    if (req.method === 'GET') {
      const hoy = agenda.fechaLima(Date.now());
      const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : hoy.slice(0, 7);
      const [snap, horario] = await Promise.all([bloqueos.where('fin', '>', ts(agenda.instante(hoy, 0))).get(), horarioProfesional(db)]);
      const vigentes = aVista(snap.docs);
      const feriados = feriadosDelMes(mes).map((f) => ({
        ...f,
        dia: agenda.diaSemana(f.fecha),
        pasado: f.fecha < hoy,
        cerrado: snap.docs.some((d) => d.id === `feriado-${f.fecha}`),
        // Si ya está dentro de otro bloqueo de días completos (p. ej. vacaciones), se indica y no hace falta tocarlo.
        cubiertoPor: (vigentes.find((b) => b.tipo !== 'feriado' && !b.horaDesde && b.desde <= f.fecha && b.hasta >= f.fecha) || {}).motivo || null,
      }));
      return res.status(200).json({ ok: true, mes, hoy, feriados, bloqueos: vigentes, horario });
    }

    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método no permitido.' });
    const ahora = admin.firestore.FieldValue.serverTimestamp();

    // Bloquear días completos o, con horaDesde/horaHasta, esas horas en cada día de atención del rango.
    // Si hay citas vigentes dentro, primero se avisan (choques) y solo se bloquea con forzar:true. Las citas no se cancelan.
    if (body.accion === 'bloquear') {
      const { desde, hasta } = body;
      const motivo = String(body.motivo || '').trim().slice(0, 80) || 'No disponible';
      if (!agenda.esFecha(desde) || !agenda.esFecha(hasta) || hasta < desde) return res.status(400).json({ ok: false, error: 'Revisa las fechas: "hasta" no puede ser antes de "desde".' });
      const porHoras = body.horaDesde != null || body.horaHasta != null;
      const nDias = Math.round((Date.parse(hasta) - Date.parse(desde)) / DIA_MS) + 1;
      if (nDias > (porHoras ? 62 : 121)) return res.status(400).json({ ok: false, error: porHoras ? 'Por horas, máximo 2 meses por bloqueo.' : 'Máximo 120 días por bloqueo.' });

      const nuevos = []; // { inicio, fin, extra }
      if (!porHoras) {
        const r = rango(desde, hasta);
        nuevos.push({ inicio: r.inicio.toMillis(), fin: r.fin.toMillis(), extra: {} });
      } else {
        if (!esHora(body.horaDesde) || !esHora(body.horaHasta) || agenda.aMin(body.horaHasta) <= agenda.aMin(body.horaDesde)) return res.status(400).json({ ok: false, error: 'Revisa las horas: "hasta" debe ser después de "de".' });
        const horario = await horarioProfesional(db);
        const [hd, hh2] = [hh(body.horaDesde), hh(body.horaHasta)];
        for (let f = desde; f <= hasta; f = agenda.sumarDias(f, 1)) {
          if (!(horario[agenda.diaSemana(f)] || []).length) continue; // días que no atiendes (sáb, dom)
          nuevos.push({ inicio: agenda.instante(f, agenda.aMin(hd)), fin: agenda.instante(f, agenda.aMin(hh2)), extra: { horaDesde: hd, horaHasta: hh2 } });
        }
        if (!nuevos.length) return res.status(400).json({ ok: false, error: 'En esas fechas no hay días de atención.' });
      }

      if (!body.forzar) {
        const choques = await citasQueChocan(db, nuevos, Date.now());
        if (choques.length) return res.status(200).json({ ok: true, bloqueado: false, choques });
      }

      const grupo = nuevos.length > 1 ? crypto.randomUUID() : null;
      const lote = db.batch();
      const creados = nuevos.map((n) => {
        const ref = bloqueos.doc();
        const b = { profesionalId: null, inicio: ts(n.inicio), fin: ts(n.fin), motivo, tipo: 'manual', ...n.extra, ...(grupo ? { grupo } : {}), creadoEn: ahora };
        lote.set(ref, b);
        return { ref, b };
      });
      await lote.commit();
      const fallos = await alCalendario(db, creados);
      return res.status(200).json({ ok: true, bloqueado: true, dias: creados.length, calendario: fallos === 0 });
    }

    if (body.accion === 'feriado') {
      const f = agenda.esFecha(body.fecha) && feriadosDelAnio(Number(body.fecha.slice(0, 4))).find((x) => x.fecha === body.fecha);
      if (!f) return res.status(400).json({ ok: false, error: 'Esa fecha no es un feriado nacional.' });
      const ref = bloqueos.doc(`feriado-${f.fecha}`);
      const antes = await ref.get();
      if (body.cerrado) {
        if (antes.exists) return res.status(200).json({ ok: true });
        const b = { profesionalId: null, ...rango(f.fecha, f.fecha), motivo: `Feriado: ${f.nombre}`, tipo: 'feriado', creadoEn: ahora };
        await ref.set(b);
        const fallos = await alCalendario(db, [{ ref, b }]);
        return res.status(200).json({ ok: true, calendario: fallos === 0 });
      }
      if (antes.exists) { await ref.delete(); await quitarDeCalendario(db, [antes.data().gcalEventId]); }
      return res.status(200).json({ ok: true });
    }

    // Quita un bloqueo (y todos los días de su grupo) de la app y de Google Calendar.
    if (body.accion === 'quitar' || body.accion === 'calendario') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta el bloqueo.' });
      const snap = await bloqueos.doc(body.id).get();
      if (!snap.exists) return res.status(200).json({ ok: true });
      const docs = snap.data().grupo ? (await bloqueos.where('grupo', '==', snap.data().grupo).get()).docs : [snap];
      if (body.accion === 'calendario') { // reintentar los que no llegaron a Google Calendar
        const fallos = await alCalendario(db, docs.map((d) => ({ ref: d.ref, b: d.data() })));
        return res.status(200).json({ ok: true, calendario: fallos === 0 });
      }
      const lote = db.batch();
      docs.forEach((d) => lote.delete(d.ref));
      await lote.commit();
      await quitarDeCalendario(db, docs.map((d) => d.data().gcalEventId));
      return res.status(200).json({ ok: true });
    }

    // El doctor tocó "Enviar confirmación por WhatsApp": se anota la hora para saber a quién ya se avisó.
    // "Ya la revisé": quita de la lista una cita cancelada, liberada o vencida (no la borra; {archivada:false} la devuelve).
    if (body.accion === 'archivar') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      const ref = db.doc(`citas/${body.id}`);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ ok: false, error: 'La cita ya no existe.' });
      const c = snap.data();
      const vencida = c.estado === 'pendiente' && !agenda.ocupa(c, Date.now());
      if (body.archivada !== false && c.estado !== 'cancelada' && !vencida) return res.status(409).json({ ok: false, error: 'Solo se pueden quitar de la lista las citas canceladas o vencidas.' });
      await ref.update({ archivadaEn: body.archivada === false ? admin.firestore.FieldValue.delete() : admin.firestore.FieldValue.serverTimestamp() });
      return res.status(200).json({ ok: true });
    }

    if (body.accion === 'avisada') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      await db.doc(`citas/${body.id}`).update({ avisadaEn: admin.firestore.FieldValue.serverTimestamp() });
      return res.status(200).json({ ok: true });
    }

    // La paciente confirmó por otro medio (llamada, WhatsApp personal): su hora ya no se libera sola.
    if (body.accion === 'asistira') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      const ref = db.doc(`citas/${body.id}`);
      const snap = await ref.get();
      if (!snap.exists || snap.data().estado !== 'confirmada') return res.status(409).json({ ok: false, error: 'Solo se marca en citas confirmadas.' });
      await ref.update({ asistencia: { estado: 'confirmada', en: ahora, via: 'panel' } });
      return res.status(200).json({ ok: true });
    }

    // Devuelve una hora liberada por no confirmar, si sigue libre.
    if (body.accion === 'recuperar') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      const r = await recuperarCita(db, body.id);
      if (r.error) return res.status(409).json({ ok: false, error: r.error });
      const c = (await db.doc(`citas/${body.id}`).get()).data();
      await alConfirmar(db, body.id, { conPago: !!(c.pago && c.pago.revision === 'por-revisar'), req }).catch((e) => console.error(e));
      return res.status(200).json({ ok: true });
    }

    if (body.accion === 'confirmar' || body.accion === 'cancelar') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      const r = await cambiarCita(db, body.id, body.accion);
      if (r.error) return res.status(409).json({ ok: false, error: r.error });
      // Calendario y correo a la paciente (si algo falla, la cita igual queda como se pidió)
      if (r.cambio && body.accion === 'confirmar') await alConfirmar(db, body.id, { conPago: false, req }).catch((e) => console.error(e));
      if (r.cambio && body.accion === 'cancelar') await alCancelar(db, body.id).catch((e) => console.error(e));
      return res.status(200).json({ ok: true });
    }

    // Reintenta calendario y correos que fallaron (p. ej. si la cita entró antes de configurar Gmail o Calendar).
    if (body.accion === 'reintentar') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      const snap = await db.doc(`citas/${body.id}`).get();
      if (!snap.exists || snap.data().estado !== 'confirmada') return res.status(409).json({ ok: false, error: 'Solo se reintenta en citas confirmadas.' });
      const r = await alConfirmar(db, body.id, { conPago: !!snap.data().pago, req });
      const despues = (await db.doc(`citas/${body.id}`).get()).data().avisos || {};
      return res.status(200).json({ ok: true, avisos: r, errores: despues.errores || [] });
    }

    if (body.accion === 'pago') {
      if (!body.id || typeof body.id !== 'string' || body.id.includes('/') || !['recibido', 'no-llego'].includes(body.revision)) return res.status(400).json({ ok: false, error: 'Falta la cita.' });
      const ref = db.doc(`citas/${body.id}`);
      const snap = await ref.get();
      if (!snap.exists || !snap.data().pago) return res.status(404).json({ ok: false, error: 'Esta cita no tiene abono.' });
      if (body.revision === 'recibido') {
        await ref.update({ 'pago.revision': 'recibido', 'pago.revisadoEn': ahora });
        await alPagoRecibido(db, body.id).catch(() => {});
      } else if (snap.data().estado !== 'cancelada') {
        await ref.update({ estado: 'cancelada', canceladaEn: ahora, motivoCancelacion: 'pago-no-llego', 'pago.revision': 'no-llego', 'pago.revisadoEn': ahora });
        await alCancelar(db, body.id, { pagoNoLlego: true }).catch(() => {});
      }
      return res.status(200).json({ ok: true });
    }

    // Indicaciones de un servicio (título + texto con formato *negrita* _cursiva_ - lista)
    // Palabra del enlace corto de un servicio: /s/<palabra>
    if (body.accion === 'corto') {
      const id = String(body.id || '');
      if (!id || id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta el servicio.' });
      const palabra = enlaces.limpiar(body.corto);
      if (palabra.length < 3) return res.status(400).json({ ok: false, error: 'La palabra debe tener al menos 3 letras (solo letras, números y guiones).' });
      if (['api', 'panel', 'estado', 'img', 'js'].includes(palabra)) return res.status(400).json({ ok: false, error: 'Esa palabra está reservada. Elige otra.' });
      const snap = await db.collection('servicios').get();
      const otro = snap.docs.find((d) => d.id !== id && (enlaces.corto(d.id, d.data()) === palabra || d.id === palabra));
      if (otro) return res.status(409).json({ ok: false, error: `"${palabra}" ya la usa ${otro.data().nombre}. Elige otra.` });
      if (!snap.docs.some((d) => d.id === id)) return res.status(404).json({ ok: false, error: 'El servicio no existe.' });
      await db.doc(`servicios/${id}`).update({ corto: palabra });
      return res.status(200).json({ ok: true, corto: palabra });
    }

    if (body.accion === 'catalogo') {
      try { return res.status(200).json({ ok: true, ...(await catalogo.accion(db, body)) }); }
      catch (e) { if (e instanceof catalogo.Aviso) return res.status(e.status).json({ ok: false, error: e.message }); throw e; }
    }

    if (body.accion === 'indicaciones') {
      const id = String(body.id || '');
      if (!id || id.includes('/')) return res.status(400).json({ ok: false, error: 'Falta el servicio.' });
      const lista = Array.isArray(body.indicaciones) ? body.indicaciones : null;
      if (!lista || lista.length > 15) return res.status(400).json({ ok: false, error: 'Máximo 15 indicaciones por servicio.' });
      const indicaciones = [];
      for (const i of lista) {
        const titulo = String((i && i.titulo) || '').trim().slice(0, 120);
        const texto = String((i && i.texto) || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500);
        if (!titulo && !texto) continue;
        if (!titulo) return res.status(400).json({ ok: false, error: 'Cada indicación necesita un título.' });
        if (!texto) return res.status(400).json({ ok: false, error: `Escribe el texto de "${titulo}".` });
        indicaciones.push({ titulo, texto });
      }
      const ref = db.doc(`servicios/${id}`);
      if (!(await ref.get()).exists) return res.status(404).json({ ok: false, error: 'Ese servicio no existe.' });
      await ref.update({ indicaciones, actualizadoEn: ahora });
      return res.status(200).json({ ok: true, indicaciones });
    }

    if (body.accion === 'whatsapp') {
      if (body.op === 'preparar') return res.status(200).json({ ok: true, ...(await watextos.preparar(db)) });
      if (body.op === 'plantilla' || body.op === 'respuesta') {
        const k = String(body.clave || '');
        try {
          if (body.op === 'plantilla') {
            if (!watextos.PLANTILLAS[k]) return res.status(400).json({ ok: false, error: 'Mensaje no reconocido.' });
            await watextos.nuevaVersion(db, k, body.texto);
          } else await watextos.guardarRespuesta(db, k, body.texto);
        } catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        return res.status(200).json({ ok: true, ...(await watextos.vistaPanel(db)) });
      }
      if (body.op === 'probar') {
        // Mensaje de prueba con datos de ejemplo. Sus botones responden de verdad pero no tocan ninguna cita (id "prueba").
        const cel = wa.numero(body.celular);
        if (!cel) return res.status(400).json({ ok: false, error: 'Escribe un celular válido (9 dígitos, empieza con 9).' });
        const consultorio = await leerConsultorio(db);
        const lugar = consultorio.direccion ? consultorio.direccion + (consultorio.referencia ? ` (${consultorio.referencia})` : '') : consultorio.nombre;
        const respuestas = ['confirmar', 'reprogramar', 'cancelar'].map((a) => `${a}.prueba.${firma('prueba', 'wa-' + a)}`);
        try { await watextos.probar(db, String(body.clave || ''), cel, { lugar, respuestas }); }
        catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
        return res.status(200).json({ ok: true });
      }
      if (body.op === 'activar' || body.op === 'desactivar') {
        if (body.op === 'activar' && !(await watextos.todasAprobadas(db))) return res.status(409).json({ ok: false, error: 'Meta todavía no aprueba todos los mensajes automáticos.' });
        await db.doc('config/consultorio').set({ whatsappActivo: body.op === 'activar', actualizadoEn: ahora }, { merge: true });
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ ok: false, error: 'Acción de WhatsApp no reconocida.' });
    }

    if (body.accion === 'bandeja') {
      if (body.op === 'config') {
        const r = await bandeja.guardarConfig(db, body.datos);
        if (r.error) return res.status(400).json({ ok: false, error: r.error });
        return res.status(200).json({ ok: true, ...(await bandeja.vistaConfig(db)) });
      }
      const id = bandeja.chatId(body.id);
      if (!id || id !== String(body.id)) return res.status(400).json({ ok: false, error: 'Falta la conversación.' });
      if (body.op === 'leido') { await bandeja.marcarLeido(db, id); return res.status(200).json({ ok: true }); }
      if (body.op === 'archivar' || body.op === 'borrar') {
        const r = body.op === 'borrar' ? await bandeja.borrar(db, id) : await bandeja.archivar(db, id, body.archivada !== false);
        return r.error ? res.status(404).json({ ok: false, error: r.error }) : res.status(200).json({ ok: true });
      }
      if (body.op === 'responder' || body.op === 'retomar') {
        let r;
        try { r = body.op === 'responder' ? await bandeja.responder(db, id, body.texto, por) : await bandeja.retomar(db, id, por); }
        catch (e) { return res.status(502).json({ ok: false, error: e.message }); }
        if (r.error) return res.status(409).json({ ok: false, error: r.error, fuera: !!r.fuera });
        return res.status(200).json({ ok: true, chat: await bandeja.ver(db, id) });
      }
      return res.status(400).json({ ok: false, error: 'Acción de la bandeja no reconocida.' });
    }

    if (body.accion === 'paciente') {
      let r;
      if (body.op === 'desde-cero') r = await pacientes.desdeCero(db, body, por);
      else if (!pacientes.idValido(body.id)) return res.status(400).json({ ok: false, error: 'Falta la paciente.' });
      else if (body.op === 'editar') r = await pacientes.editar(db, body.id, body.datos, por);
      else if (body.op === 'desbloquear') r = await pacientes.desbloquear(db, body.id, por);
      else if (body.op === 'borrar') r = await pacientes.borrar(db, body.id, body, por);
      else return res.status(400).json({ ok: false, error: 'Acción no reconocida.' });
      if (r.error) return res.status(r.bloqueo ? 409 : 400).json({ ok: false, error: r.error });
      if (seccion === 'delicadas') await acceso.gastarConfirmacion(sesion);
      return res.status(200).json({ ok: true, ...r });
    }

    if (body.accion === 'consultorio') {
      const { datos, error } = validarConsultorio(body.datos || {});
      if (error) return res.status(400).json({ ok: false, error });
      await db.doc('config/consultorio').set({ ...datos, actualizadoEn: ahora }, { merge: true });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ ok: false, error: 'Acción no reconocida.' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};

// Citas desde hoy en adelante (canceladas fuera), con el estado "vencida" calculado.
async function listarCitas(db) {
  const ahora = Date.now();
  const hoy = agenda.fechaLima(ahora);
  const [snap, servSnap, consultorio] = await Promise.all([
    db.collection('citas').where('inicio', '>=', ts(agenda.instante(hoy, 0))).orderBy('inicio').limit(300).get(),
    db.collection('servicios').get(),
    leerConsultorio(db),
  ]);
  // Indicaciones de cada servicio, para el mensaje de confirmación
  const indicaciones = {};
  servSnap.forEach((d) => { indicaciones[d.id] = d.data().indicaciones || []; });
  const citas = [];
  snap.forEach((d) => {
    const c = d.data();
    if (c.estado === 'cancelada' && !['paciente', 'sistema'].includes(c.canceladaPor)) return; // se muestran las que cancela la paciente y las liberadas por no confirmar
    const vencida = c.estado === 'pendiente' && !agenda.ocupa(c, ahora);
    if (c.archivadaEn && (c.estado === 'cancelada' || vencida)) return; // el doctor ya la revisó ("Ya la revisé")
    const p = c.paciente || {};
    citas.push({
      id: d.id,
      codigo: c.codigo || '',
      inicio: c.inicio.toMillis(),
      estado: vencida ? 'vencida' : c.estado,
      venceEn: c.venceEn ? c.venceEn.toMillis() : null,
      servicio: c.servicioNombre || c.servicioId,
      conConsulta: !!c.conConsulta,
      precio: c.precio,
      nombre: `${p.nombres || ''} ${p.apellidos || ''}`.trim(),
      documento: `${p.tipoDoc && p.tipoDoc !== 'DNI' ? p.tipoDoc : 'DNI'} ${p.dni || ''}`,
      edad: p.fechaNacimiento ? edadEn(p.fechaNacimiento, hoy) : null,
      celular: p.celular || '',
      fum: p.fum || null,
      eg: c.eg || null,
      requiereFUM: !!c.requiereFUM,
      pacienteNueva: c.pacienteNueva !== false,
      nombres: p.nombres || '',
      indicaciones: indicaciones[c.servicioId] || [],
      avisadaEn: c.avisadaEn ? c.avisadaEn.toMillis() : null,
      abono: c.abono == null ? null : c.abono,
      pago: c.pago ? { metodo: c.pago.metodo || 'yape-plin', monto: c.pago.monto, operacion: c.pago.operacion, revision: c.pago.revision, subidoEn: c.pago.subidoEn ? c.pago.subidoEn.toMillis() : null, alertas: c.pago.alertas || [], leida: !!c.pago.lectura } : null,
      correo: p.correo || null,
      asistencia: c.asistencia ? c.asistencia.estado : null,
      asistenciaVia: c.asistencia ? c.asistencia.via || null : null,
      whatsapp: c.whatsapp || null,
      reprogramada: (c.reprogramaciones || 0) > 0,
      inicioAnterior: c.inicioAnterior ? c.inicioAnterior.toMillis() : null,
      canceladaVia: c.canceladaVia || null,
      canceladaPor: c.canceladaPor || null,
      motivoCancelacion: c.motivoCancelacion || null,
      // Hora límite para confirmar (si la regla aplica) y si le llegó el WhatsApp que la dice
      limite: limiteDe(c, consultorio),
      limiteEntregado: !!c.limiteEntregado,
      abonoAFavor: c.abonoAFavor || 0,
      saldoUsado: c.saldoUsado || 0,
      // Recordatorios enviados: { horas: true } (p. ej. { 24: true, 12: true })
      recordatorios: Object.fromEntries(Object.entries(c.recordatorios || {})
        .filter(([, v]) => v && typeof v === 'object' && v.toMillis)
        .map(([k]) => [k.replace(/^correo/, '').replace(/^r/, ''), true])),
      avisos: c.avisos ? { calendario: !!c.avisos.calendario, correoDoctor: !!c.avisos.correoDoctor, correoPaciente: !!c.avisos.correoPaciente, whatsappPaciente: !!c.avisos.whatsappPaciente, errores: c.avisos.errores || [] } : null,
    });
  });
  const { nombre, direccion, referencia, mapsUrl, whatsapp, textoGeneral } = consultorio;
  return { ahora, citas, consultorio: { nombre, direccion, referencia, mapsUrl, whatsapp, textoGeneral } };
}

// Hora liberada por no confirmar → otra vez confirmada (y con asistencia confirmada), solo si la hora sigue libre.
async function recuperarCita(db, id) {
  const ref = db.doc(`citas/${id}`);
  const ahora = Date.now();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { error: 'La cita ya no existe.' };
    const c = snap.data();
    if (c.estado !== 'cancelada' || c.motivoCancelacion !== 'sin-confirmar') return { error: 'Esta cita no fue liberada por falta de confirmación.' };
    if (c.inicio.toMillis() <= ahora) return { error: 'La hora de esta cita ya pasó.' };
    const fecha = agenda.fechaLima(c.inicio.toMillis());
    const candado = db.doc(`turnos/${c.profesionalId}_${fecha}`);
    await tx.get(candado);
    const ocupados = await cargarOcupados(db, c.profesionalId, agenda.instante(fecha, 0), agenda.instante(agenda.sumarDias(fecha, 1), 0), ahora, { tx, excluirId: id });
    const ini = c.inicio.toMillis(), fin = c.fin.toMillis();
    if (ocupados.some((o) => ini < o.fin && fin > o.inicio)) return { error: 'Esa hora ya la tomó otra paciente (o hay un bloqueo). Reprográmala con ella.' };
    const marca = admin.firestore.FieldValue.serverTimestamp();
    tx.set(candado, { actualizadoEn: marca });
    tx.update(ref, {
      estado: 'confirmada', recuperadaEn: marca,
      canceladaEn: admin.firestore.FieldValue.delete(), canceladaPor: admin.firestore.FieldValue.delete(),
      motivoCancelacion: admin.firestore.FieldValue.delete(), abonoAFavor: admin.firestore.FieldValue.delete(),
      asistencia: { estado: 'confirmada', en: marca, via: 'panel' },
    });
    return { cambio: true };
  });
}

// Confirmar o cancelar. Confirmar una cita vencida solo se permite si su hora sigue libre.
async function cambiarCita(db, id, accion) {
  const ref = db.doc(`citas/${id}`);
  const ahora = Date.now();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { error: 'La cita ya no existe.' };
    const c = snap.data();
    const marca = admin.firestore.FieldValue.serverTimestamp();
    if (accion === 'cancelar') {
      if (c.estado === 'cancelada') return {};
      tx.update(ref, { estado: 'cancelada', canceladaEn: marca, motivoCancelacion: 'panel' });
      return { cambio: true };
    }
    if (c.estado === 'confirmada') return {};
    if (c.estado !== 'pendiente') return { error: 'Esta cita no está pendiente.' };
    const fecha = agenda.fechaLima(c.inicio.toMillis());
    const candado = db.doc(`turnos/${c.profesionalId}_${fecha}`);
    await tx.get(candado);
    const ocupados = await cargarOcupados(db, c.profesionalId, agenda.instante(fecha, 0), agenda.instante(agenda.sumarDias(fecha, 1), 0), ahora, { tx, excluirId: id });
    const ini = c.inicio.toMillis(), fin = c.fin.toMillis();
    if (ocupados.some((o) => ini < o.fin && fin > o.inicio)) return { error: 'Esa hora ya está ocupada por otra cita o un bloqueo. Reprográmala con la paciente.' };
    tx.set(candado, { actualizadoEn: marca });
    tx.update(ref, { estado: 'confirmada', confirmadaEn: marca, confirmadaPor: 'panel' });
    return { cambio: true };
  });
}
