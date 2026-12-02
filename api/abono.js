// /api/abono — la paciente paga su abono y sube la captura; la cita se confirma sola.
// GET  ?t=<token>  → estado de la cita y datos para pagar (QR, monto, regla de cancelación)
// POST { t, captura:'data:image/…', operacion, correo, acepto:true } → confirma la cita
const { admin, getDb } = require('./_lib/firebase');
const agenda = require('./_lib/agenda');
const pac = require('./_lib/paciente');
const { cargarOcupados, ts } = require('./_lib/ocupacion');
const { leerConsultorio, publico, pagoPublico } = require('./_lib/consultorio');
const { alConfirmar } = require('./_lib/confirmacion');

class Aviso extends Error {
  constructor(msg, estado = 400, codigo = null) { super(msg); this.estado = estado; this.codigo = codigo; }
}

async function buscarCita(db, t) {
  if (!t || typeof t !== 'string' || t.length < 20 || t.length > 40) throw new Aviso('Enlace no válido.', 404);
  const snap = await db.collection('citas').where('tokenGestion', '==', t).limit(1).get();
  if (snap.empty) throw new Aviso('No encontramos esta cita. Revisa el enlace o escríbenos por WhatsApp.', 404);
  return snap.docs[0];
}

function vista(d, ahora) {
  const c = d.data();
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
    abono: c.pago ? c.pago.monto : c.abono,
    venceEn: c.venceEn ? c.venceEn.toMillis() : null,
    nombre: (c.paciente.nombres || '').split(' ')[0],
    correo: c.paciente.correo || null,
    celular: c.paciente.celular,
    eg: c.eg || null,
    pagado: !!c.pago,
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
        ok: true, cita: { ...vista(d, ahora), indicaciones: servSnap.exists ? servSnap.data().indicaciones || [] : [] },
        consultorio: publico(consultorio), pago: pagoPublico(consultorio),
      });
    }
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método no permitido.' });

    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    if (b.acepto !== true) throw new Aviso('Marca la casilla "Entiendo y acepto" la regla de cancelación.');
    const operacion = String(b.operacion || '').replace(/\D/g, '');
    if (operacion.length < 4 || operacion.length > 20) throw new Aviso('Escribe el número de operación que aparece en tu constancia de Yape o Plin (solo números).');
    if (typeof b.captura !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.captura)) throw new Aviso('Sube la captura de tu pago.');
    if (b.captura.length > 900000) throw new Aviso('La captura pesa demasiado. Prueba con otra.');
    const mail = pac.correo(b.correo);
    if (mail.error) throw new Aviso(mail.error);

    const d = await buscarCita(db, b.t);
    const ref = d.ref;
    const opRef = db.doc(`operaciones/${operacion}`);

    const r = await db.runTransaction(async (tx) => {
      const [snap, opSnap] = await Promise.all([tx.get(ref), tx.get(opRef)]);
      const c = snap.data();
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
        pago: { monto: c.abono, operacion, metodo: 'yape-plin', subidoEn: ts(ahora), revision: 'por-revisar' },
        ...(mail.valor ? { 'paciente.correo': mail.valor } : {}),
      });
      if (mail.valor) tx.set(db.doc(`pacientes/${c.pacienteId}`), { correo: mail.valor }, { merge: true });
      return {};
    });

    // Calendario y correos (no impiden la confirmación si algo falla)
    if (!r.yaConfirmada) await alConfirmar(db, ref.id, { conPago: true, req }).catch((e) => console.error('alConfirmar', e));

    const [d2, consultorio] = await Promise.all([ref.get(), leerConsultorio(db)]);
    const servSnap = await db.doc(`servicios/${d2.data().servicioId}`).get();
    res.status(200).json({
      ok: true, cita: { ...vista(d2, Date.now()), indicaciones: servSnap.exists ? servSnap.data().indicaciones || [] : [] },
      consultorio: publico(consultorio),
    });
  } catch (e) {
    if (e instanceof Aviso) return res.status(e.estado).json({ ok: false, error: e.message, codigo: e.codigo });
    console.error(e);
    res.status(500).json({ ok: false, error: e.message });
  }
};
