// Lee lo que ocupa la agenda de un profesional entre dos instantes: bloqueos y citas vigentes.
// Lo usan /api/disponibilidad (solo lectura), /api/reservar y el panel (dentro de una transacción).
const { admin } = require('./firebase');
const agenda = require('./agenda');

const DIA_MS = 86400000;
const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);

// Consultas por un solo campo (no requieren índices compuestos); el resto se filtra aquí.
async function cargarOcupados(db, profesionalId, desde, hasta, ahora, { tx, excluirId } = {}) {
  const leer = (q) => (tx ? tx.get(q) : q.get());
  const [bloqSnap, citasSnap] = await Promise.all([
    leer(db.collection('bloqueos').where('fin', '>', ts(desde))),
    leer(db.collection('citas').where('inicio', '>=', ts(desde - DIA_MS)).where('inicio', '<', ts(hasta))),
  ]);
  const ocupados = [];
  bloqSnap.forEach((d) => {
    const b = d.data();
    if (b.profesionalId && b.profesionalId !== profesionalId) return;
    if (b.inicio.toMillis() >= hasta) return;
    ocupados.push({ inicio: b.inicio.toMillis(), fin: b.fin.toMillis(), bloqueo: true, motivo: b.motivo || null });
  });
  citasSnap.forEach((d) => {
    const c = d.data();
    if (d.id === excluirId || c.profesionalId !== profesionalId || !agenda.ocupa(c, ahora)) return;
    ocupados.push({ inicio: c.inicio.toMillis(), fin: c.fin.toMillis() });
  });
  return ocupados;
}

module.exports = { cargarOcupados, ts };
