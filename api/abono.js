// /api/abono — la paciente paga su abono y sube la captura; la cita se confirma sola.
// GET  ?t=<token>  → estado de la cita y datos para pagar (QR, monto, regla de cancelación)
// POST { t, captura:'data:image/…', operacion, correo, acepto:true } → confirma la cita
// POST { accion:'leer', t, captura } → lee la captura (n.º de operación, monto, fecha) para llenar el formulario
// POST { accion:'reprogramar', t, fecha, hora } → cambia la fecha y hora de una cita confirmada (una sola vez)
const { admin, getDb } = require('./_lib/firebase');
const agenda = require('./_lib/agenda');
const pac = require('./_lib/paciente');
const { cargarOcupados, ts } = require('./_lib/ocupacion');
const { leerConsultorio, publico, pagoPublico, liberarActivo } = require('./_lib/consultorio');
const { alConfirmar } = require('./_lib/confirmacion');
const lector = require('./_lib/lector');
const repro = require('./_lib/reprogramar');

class Aviso extends Error {
  constructor(msg, estado = 400, codigo = null) { super(msg); this.estado = estado; this.codigo = codigo; }
}

async function buscarCita(db, t) {
  if (!t || typeof t !== 'string' || t.length < 20 || t.length > 40) throw new Aviso('Enlace no válido.', 404);
  const snap = await db.collection('citas').where('tokenGestion', '==', t).limit(1).get();
  if (snap.empty) throw new Aviso('No encontramos esta cita. Revisa el enlace o escríbenos por WhatsApp.', 404);
  return snap.docs[0];
}

function vista(d, ahora, consultorio) {
  const c = d.data();
  const rep = repro.puedeReprogramar(c, consultorio, ahora);
  const estado = c.estado === 'pendiente' && !agenda.ocupa(c, ahora) ? 'vencida' : c.estado;
  const inicio = c.inicio.toMillis();
  return {
    estado, // pendiente | confirmada | vencida | cancelada
    codigo: c.codigo,
    servicio: c.servicioNombre,
    conConsulta: !!c.conConsulta,
    fecha: agenda.fechaLima(inicio),
    hora: agenda.aHora(Math.round((inicio - agenda.instante(agenda.fechaLima(inicio), 0)) / 60000)),
    duracionMin: Math.round((c.fin.toMillis() - inicio) / 60000),
    precio: c.precio,
    abono: c.pago && c.pago.metodo !== 'saldo' ? c.pago.monto : c.pago ? 0 : c.abono,
    saldoUsado: c.saldoUsado || 0,
    venceEn: c.venceEn ? c.venceEn.toMillis() : null,
    nombre: (c.paciente.nombres || '').split(' ')[0],
    correo: c.paciente.correo || null,
    celular: c.paciente.celular,
    eg: c.eg || null,
    pagado: !!c.pago,
    servicioId: c.servicioId,
    reprogramable: rep.ok,
    motivoNoReprogramable: rep.ok ? null : rep.motivo,
    reprogramada: (c.reprogramaciones || 0) > 0,
    inicioAnterior: c.inicioAnterior ? c.inicioAnterior.toMillis() : null,
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const db = getDb();
    const ahora = Date.now();

    if (req.method === 'GET') {
      const [d, consultorio] = await Promise.all([buscarCita(db, req.query.t), leerConsultorio(db)]);
      const servSnap = await db.doc(`servicios/${d.data().servicioId}`).get();
      return res.status(200).json({
        ok: true, cita: { ...vista(d, ahora, consultorio), indicaciones: servSnap.exists ? servSnap.data().indicaciones || [] : [] },
        consultorio: publico(consultorio), pago: pagoPublico(consultorio),
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método no permitido.' });

    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const validaCaptura = () => {
      if (typeof b.captura !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.captura)) throw new Aviso('Sube la captura de tu pago.');
      if (b.captura.length > 900000) throw new Aviso('La captura pesa demasiado. Prueba con otra.');
    };
    const hoy = agenda.fechaLima(ahora), ayer = agenda.sumarDias(hoy, -1);

    // Leer la captura (antes de enviar): llena el n.º de operación y avisa si algo no cuadra.
    if (b.accion === 'leer') {
      validaCaptura();
      const d = await buscarCita(db, b.t);
      const c = d.data();
      if (c.estado === 'cancelada' || c.estado === 'confirmada') return res.status(200).json({ ok: true, lectura: null });
      if ((c.lecturasHechas || 0) >= 8) return res.status(200).json({ ok: true, lectura: null }); // tope por cita
      await d.ref.update({ lecturasHechas: admin.firestore.FieldValue.increment(1) });
      let leido = null;
      try { leido = await lector.leerCaptura(db, b.captura, hoy); } catch (e) { console.error('Lector:', e.message); return res.status(200).json({ ok: true, lectura: null }); }
      if (!leido) return res.status(200).json({ ok: true, lectura: null });
      const consultorio = await leerConsultorio(db);
      const avisos = lector.comparar(leido, { abono: c.abono, nombre: consultorio.pagoNombre, hoy, ayer })
        .filter((a) => /dice S\/|no de hoy|nombre del consultorio/.test(a)); // a la paciente solo lo que puede revisar
      return res.status(200).json({ ok: true, lectura: { operacion: leido.operacion, monto: leido.monto, fecha: leido.fecha, nombreOk: !avisos.some((a) => a.includes('nombre')) }, avisos });
    }

    if (b.accion === 'reprogramar') {
      const d = await buscarCita(db, b.t);
      try { await repro.reprogramar(db, d, b.fecha, b.hora, { req }); }
      catch (e) { if (e instanceof repro.Aviso) throw new Aviso(e.message, e.estado, e.codigo); throw e; }
      const [d2, consultorio] = await Promise.all([d.ref.get(), leerConsultorio(db)]);
      const servSnap = await db.doc(`servicios/${d2.data().servicioId}`).get();
      return res.status(200).json({ ok: true, cita: { ...vista(d2, Date.now(), consultorio), indicaciones: servSnap.exists ? servSnap.data().indicaciones || [] : [] }, consultorio: publico(consultorio), pago: pagoPublico(consultorio) });
    }

    if (b.acepto !== true) throw new Aviso('Marca la casilla "Entiendo y acepto" la regla de cancelación.');
    validaCaptura();
    const escrita = lector.normOp(b.operacion);
    // Lo leído de la captura (ya guardado si la paciente la leyó antes; si no, se lee ahora)
    let leido = null;
    try {
      leido = await lector.leerCaptura(db, b.captura, hoy); // si ya se leyó, no vuelve a llamar a Google
    } catch (e) { console.error('Lector:', e.message); }
    const operacion = escrita || lector.normOp(leido && leido.operacion);
    if (!lector.valido(operacion)) throw new Aviso('Escribe el número de operación que aparece en tu constancia (letras y números, sin espacios).');
    const mail = pac.correo(b.correo);
    if (mail.error) throw new Aviso(mail.error);

    const d = await buscarCita(db, b.t);
    const ref = d.ref;
    const consultorioPago = await leerConsultorio(db);
    const alertas = leido ? lector.comparar(leido, { abono: d.data().abono, nombre: consultorioPago.pagoNombre, hoy, ayer, operacionEscrita: escrita }) : ['No se pudo leer la captura automáticamente.'];
    const lectura = leido ? { operacion: leido.operacion, monto: leido.monto, fecha: leido.fecha } : null;
    const opRef = db.doc(`operaciones/${operacion}`);

    const r = await db.runTransaction(async (tx) => {
      const [snap, opSnap] = await Promise.all([tx.get(ref), tx.get(opRef)]);
      const c = snap.data();
      const pacSnap = c.saldoUsado ? await tx.get(db.doc(`pacientes/${c.pacienteId}`)) : null;
      if (c.estado === 'confirmada') return { yaConfirmada: true };
      if (c.estado === 'cancelada') throw new Aviso('Esta cita fue cancelada. Reserva una nueva o escríbenos por WhatsApp.', 409);
      if (c.inicio.toMillis() <= ahora) throw new Aviso('La hora de esta cita ya pasó.', 409);
      if (opSnap.exists && opSnap.data().citaId !== ref.id) throw new Aviso('Ese número de operación ya se usó en otra cita. Revísalo o escríbenos por WhatsApp.', 409, 'OPERACION');

      // Si el plazo venció, solo se acepta si la hora sigue libre.
      if (!agenda.ocupa(c, ahora)) {
        const fecha = agenda.fechaLima(c.inicio.toMillis());
        const candado = db.doc(`turnos/${c.profesionalId}_${fecha}`);
        await tx.get(candado);
        const ocupados = await cargarOcupados(db, c.profesionalId, agenda.instante(fecha, 0), agenda.instante(agenda.sumarDias(fecha, 1), 0), ahora, { tx, excluirId: ref.id });
        const ini = c.inicio.toMillis(), fin = c.fin.toMillis();
        if (ocupados.some((o) => ini < o.fin && fin > o.inicio)) {
          throw new Aviso('Se venció el plazo y otra paciente tomó esa hora. Escríbenos por WhatsApp con tu captura y te ayudamos a reprogramar.', 409, 'VENCIDA');
        }
        tx.set(candado, { actualizadoEn: admin.firestore.FieldValue.serverTimestamp() });
      }

      const marca = admin.firestore.FieldValue.serverTimestamp();
      tx.set(opRef, { citaId: ref.id, creadoEn: marca });
      // La captura va en su propio documento para que la lista de citas del panel siga liviana.
      tx.set(db.doc(`pagos/${ref.id}`), { citaId: ref.id, captura: b.captura, operacion, monto: c.abono, creadoEn: marca });
      tx.update(ref, {
        estado: 'confirmada', confirmadaEn: marca, confirmadaPor: 'abono',
        // Aceptó la regla de confirmar asistencia al pagar: si no confirma a tiempo, su hora se puede liberar.
        reglaLimite: liberarActivo(consultorioPago),
        pago: { monto: c.abono, operacion, metodo: 'yape-plin', subidoEn: ts(ahora), revision: 'por-revisar', lectura, alertas },
        ...(mail.valor ? { 'paciente.correo': mail.valor } : {}),
      });
      // Saldo a favor usado en esta cita: se descuenta ahora que la cita se confirma
      const descontar = pacSnap && pacSnap.exists ? Math.min(c.saldoUsado, Math.max(0, Number(pacSnap.data().saldo) || 0)) : 0;
      if (mail.valor || descontar) tx.set(db.doc(`pacientes/${c.pacienteId}`), { ...(mail.valor ? { correo: mail.valor } : {}), ...(descontar ? { saldo: admin.firestore.FieldValue.increment(-descontar) } : {}) }, { merge: true });
      return {};
    });

    // Calendario y correos (no impiden la confirmación si algo falla)
    if (!r.yaConfirmada) await alConfirmar(db, ref.id, { conPago: true, req }).catch((e) => console.error('alConfirmar', e));

    const [d2, consultorio] = await Promise.all([ref.get(), leerConsultorio(db)]);
    const servSnap = await db.doc(`servicios/${d2.data().servicioId}`).get();
    res.status(200).json({
      ok: true, cita: { ...vista(d2, Date.now(), consultorio), indicaciones: servSnap.exists ? servSnap.data().indicaciones || [] : [] },
      consultorio: publico(consultorio),
    });
  } catch (e) {
    if (e instanceof Aviso) return res.status(e.estado).json({ ok: false, error: e.message, codigo: e.codigo });
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
};
