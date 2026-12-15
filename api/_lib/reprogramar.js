// Reprogramar: la paciente cambia la fecha y hora de su cita desde la app (mismo servicio, mismo abono, mismo código).
// Reglas (decisión del doctor, 6-dic-2026): una sola vez por cita y hasta X horas antes (Panel › Consultorio, 12 h por defecto).
const { admin } = require('./firebase');
const agenda = require('./agenda');
const correo = require('./correo');
const cal = require('./calendario');
const wa = require('./whatsapp');
const watextos = require('./watextos');
const { cargarOcupados, ts } = require('./ocupacion');
const { leerConsultorio } = require('./consultorio');
const { leerTodo, enlaceCalendario, cuandoTexto, urlBase, whatsappActivo, anotarMensaje, valoresWa } = require('./confirmacion');

const H = 3600000;

// ¿Puede reprogramar ahora? { ok, motivo }
function puedeReprogramar(c, consultorio = {}, ahora = Date.now()) {
  const limite = Number(consultorio.reprogramarHastaHoras) || 12;
  if (c.estado !== 'confirmada') return { ok: false, motivo: 'Solo se pueden cambiar citas confirmadas.' };
  if ((c.reprogramaciones || 0) >= 1) return { ok: false, motivo: 'Esta cita ya se cambió una vez. Para otro cambio, escríbenos por WhatsApp.' };
  if (c.inicio.toMillis() - ahora < limite * H) return { ok: false, motivo: `Solo se puede cambiar hasta ${limite} horas antes de la cita. Escríbenos por WhatsApp y te ayudamos.` };
  return { ok: true, limite };
}

class Aviso extends Error {
  constructor(msg, estado = 400, codigo = null) { super(msg); this.estado = estado; this.codigo = codigo; }
}

// Mueve la cita. d: documento de la cita (snapshot). Devuelve { anterior } o lanza Aviso.
async function reprogramar(db, d, fecha, hora, { req } = {}) {
  if (!agenda.esFecha(fecha) || !/^\d{1,2}:\d{2}$/.test(String(hora || ''))) throw new Aviso('Elige el nuevo día y la hora.');
  const ahora = Date.now();
  const ref = d.ref;
  const c0 = d.data();
  const [centroSnap, servSnap, profSnap, consultorio] = await Promise.all([
    db.doc('config/centro').get(), db.doc(`servicios/${c0.servicioId}`).get(), db.doc(`profesionales/${c0.profesionalId}`).get(), leerConsultorio(db),
  ]);
  if (!servSnap.exists || !profSnap.exists) throw new Aviso('Este servicio ya no está disponible. Escríbenos por WhatsApp.', 409);
  const centro = centroSnap.data(), servicio = servSnap.data(), profesional = profSnap.data();
  const inicio = agenda.instante(fecha, agenda.aMin(hora));
  const fin = inicio + (c0.fin.toMillis() - c0.inicio.toMillis());
  const fechaAntes = agenda.fechaLima(c0.inicio.toMillis());

  const anterior = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const c = snap.data();
    const puede = puedeReprogramar(c, consultorio, ahora);
    if (!puede.ok) throw new Aviso(puede.motivo, 409, 'NO_SE_PUEDE');
    // Candados de los dos días (el de antes y el nuevo): nadie más reserva en ellos mientras tanto.
    const candados = [...new Set([fechaAntes, fecha])].map((f) => db.doc(`turnos/${c.profesionalId}_${f}`));
    await Promise.all(candados.map((r) => tx.get(r)));
    const ocupados = await cargarOcupados(db, c.profesionalId, agenda.instante(fecha, 0), agenda.instante(agenda.sumarDias(fecha, 1), 0), ahora, { tx, excluirId: ref.id });
    const dia = agenda.calcularDia({ centro, profesional, servicio, conConsulta: !!c.conConsulta, ocupados, ahora }, fecha);
    const libre = dia.estado === 'abierto' && dia.bloques.some((bl) => bl.horas.some((h) => h.hora === agenda.aHora(agenda.aMin(hora)) && h.libre));
    if (!libre) throw new Aviso('Esa hora ya no está libre. Elige otra, por favor.', 409, 'HORA_TOMADA');

    // Semanas de embarazo el nuevo día (si dejó su FUM)
    let eg = c.eg || null;
    if (eg && c.paciente && c.paciente.fum) {
      const dias = agenda.diasGestacion(c.paciente.fum, fecha);
      eg = { ...eg, dias, texto: `${Math.floor(dias / 7)}+${dias % 7}` };
      if (servicio.eg && servicio.eg.rangos) eg.fueraDeRango = !servicio.eg.rangos.some(([a, z]) => Math.floor(dias / 7) >= a && Math.floor(dias / 7) <= z);
    }
    const marca = admin.firestore.FieldValue.serverTimestamp();
    candados.forEach((r) => tx.set(r, { actualizadoEn: marca }));
    tx.update(ref, {
      inicio: ts(inicio), fin: ts(fin), eg,
      reprogramaciones: (c.reprogramaciones || 0) + 1,
      reprogramadaEn: marca, inicioAnterior: c.inicio,
      recordatorios: {}, asistencia: admin.firestore.FieldValue.delete(), limiteEntregado: admin.firestore.FieldValue.delete(),
    });
    return c.inicio.toMillis();
  });

  await alReprogramar(db, ref.id, { anterior, req }).catch((e) => console.error('alReprogramar', e));
  return { anterior };
}

// Avisos tras reprogramar: Calendar, WhatsApp y correo a la paciente, correo al consultorio.
async function alReprogramar(db, id, { anterior, req }) {
  const { c, info, consultorio, calId } = await leerTodo(db, id);
  const antes = cuandoTexto(anterior);
  const errores = [];
  if (c.gcalEventId) {
    await cal.actualizarEvento(calId, c.gcalEventId, {
      start: { dateTime: new Date(c.inicio.toMillis()).toISOString(), timeZone: 'America/Lima' },
      end: { dateTime: new Date(c.fin.toMillis()).toISOString(), timeZone: 'America/Lima' },
      description: `Reprogramada por la paciente (antes: ${antes}).\nCódigo: ${c.codigo}`,
    }).catch((e) => errores.push('Calendario: ' + e.message));
  }
  if (whatsappActivo(consultorio) && info.celularWa) {
    try {
      const n = wa.numero(info.celularWa);
      const s = n ? await db.doc(`waContactos/${n}`).get() : null;
      const abierta = s && s.exists && s.data().ultimoEn && s.data().ultimoEn.toMillis() > Date.now() - 23 * H;
      if (abierta) await wa.enviarTexto(n, await watextos.respuesta(db, 'reprogramada', { nombre: info.nombre, servicio: info.servicio, fecha: info.cuando, codigo: info.codigo }));
      else await anotarMensaje(db, await watextos.enviar(db, 'confirmacion', info.celularWa, valoresWa(c, info, consultorio), { token: info.token }), id, 'reprogramada');
    } catch (e) { errores.push('WhatsApp a la paciente: ' + e.message); }
  }
  if (info.correo) {
    await correo.enviar({ para: info.correo, nombre: consultorio.nombre, asunto: `Tu cita cambió · ${info.cuando}`, html: correo.correoReprogramada({ ...info, calendarioUrl: enlaceCalendario(c, info.lugar, consultorio) }, { anterior: antes, paraPaciente: true }) })
      .catch((e) => errores.push('Correo a la paciente: ' + e.message));
  }
  await correo.enviar({ para: consultorio.correoAvisos, nombre: 'Citas · ' + consultorio.nombre, asunto: `Reprogramada · ${info.cuando} · ${info.paciente}`, html: correo.correoReprogramada(info, { anterior: antes, panel: `${urlBase(req)}/panel` }) })
    .catch((e) => errores.push('Correo al consultorio: ' + e.message));
  if (errores.length) await db.doc(`citas/${id}`).update({ 'avisos.errores': admin.firestore.FieldValue.arrayUnion(...errores) }).catch(() => {});
}

module.exports = { puedeReprogramar, reprogramar, Aviso };
