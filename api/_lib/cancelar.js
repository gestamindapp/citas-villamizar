// Cancelación hecha por la paciente (desde el correo o desde WhatsApp).
// Con 24 h o más: lo pagado queda a favor (pacientes/{id}.saldo). Con menos: no se devuelve.
const { admin } = require('./firebase');
const correo = require('./correo');
const { alCancelar, leerTodo, urlBase, avisarDoctor } = require('./confirmacion');

const H = 3600000;

// Lo que pagó y lo que quedaría a favor si cancela ahora.
function regla(c, ahora = Date.now()) {
  const horas = (c.inicio.toMillis() - ahora) / H;
  const pagado = (c.pago && c.pago.metodo !== 'saldo' ? c.pago.monto || 0 : 0) + (c.saldoUsado || 0);
  return { horas, pagado, aFavor: horas >= 24 ? pagado : 0 };
}

// Cancela si sigue confirmada. Devuelve { ok, aFavor }. via: 'correo' | 'whatsapp'
async function cancelarPorPaciente(db, ref, { via, req } = {}) {
  let aFavor = 0;
  const ok = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const c = s.data();
    if (!s.exists || c.estado !== 'confirmada' || c.inicio.toMillis() <= Date.now()) return false;
    aFavor = regla(c).aFavor;
    const marca = admin.firestore.FieldValue.serverTimestamp();
    tx.update(ref, { estado: 'cancelada', canceladaEn: marca, canceladaPor: 'paciente', canceladaVia: via || 'correo', motivoCancelacion: 'paciente', abonoAFavor: aFavor, 'asistencia.estado': 'cancelo' });
    if (aFavor) tx.set(db.doc(`pacientes/${c.pacienteId}`), { saldo: admin.firestore.FieldValue.increment(aFavor) }, { merge: true });
    return true;
  });
  if (ok) {
    await alCancelar(db, ref.id).catch((e) => console.error(e));
    try {
      const { info, consultorio } = await leerTodo(db, ref.id);
      await correo.enviar({ para: consultorio.correoAvisos, nombre: 'Citas · ' + consultorio.nombre, asunto: `Cancelada por la paciente${via === 'whatsapp' ? ' (WhatsApp)' : ''} · ${info.cuando} · ${info.paciente}`, html: correo.correoCancelo(info, { aFavor, panel: `${urlBase(req)}/panel` }) });
      await avisarDoctor(db, 'cancelacion', info, `${aFavor ? `Canceló con 24 h o más: S/ ${aFavor} quedan a su favor` : 'Canceló con menos de 24 h: el abono no se devuelve'}${via === 'whatsapp' ? ' (por WhatsApp)' : ''}. La hora ya está libre`);
    } catch (e) { console.error('Aviso de cancelación', e.message); }
  }
  return { ok, aFavor };
}

module.exports = { regla, cancelarPorPaciente };
