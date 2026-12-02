// Lee lo que ocupa la agenda de un profesional entre dos instantes: bloqueos y citas vigentes.
// Lo usan /api/disponibilidad (solo lectura), /api/reservar y el panel (dentro de una transacción).
const { admin } = require('./firebase');
const agenda = require('./agenda');
const cal = require('./calendario');
const { leerConsultorio } = require('./consultorio');

const DIA_MS = 86400000;
const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);

// Eventos de Google Calendar (p. ej. citas de Acuity). Si Google no responde, se sigue sin ellos.
async function ocupadosGoogle(db, desde, hasta, fresco) {
  try {
    const consultorio = await leerConsultorio(db);
    return await cal.ocupadosCalendario(cal.calendarioId(consultorio.correoAvisos), desde, hasta, { fresco });
  } catch (e) {
    console.error('No se pudo leer Google Calendar:', e.message);
    return [];
  }
}

// Consultas por un solo campo (no requieren índices compuestos); el resto se filtra aquí.
// Además de bloqueos y citas de esta app, cuenta los eventos con hora de Google Calendar.
async function cargarOcupados(db, profesionalId, desde, hasta, ahora, { tx, excluirId } = {}) {
  const leer = (q) => (tx ? tx.get(q) : q.get());
  const [bloqSnap, citasSnap, google] = await Promise.all([
    leer(db.collection('bloqueos').where('fin', '>', ts(desde))),
    leer(db.collection('citas').where('inicio', '>=', ts(desde - DIA_MS)).where('inicio', '<', ts(hasta))),
    ocupadosGoogle(db, desde, hasta, !!tx), // al reservar o confirmar se lee al momento, sin memoria
  ]);
  const ocupados = [];
  bloqSnap.forEach((d) => {
    const b = d.data();
    if (b.profesionalId && b.profesionalId !== profesionalId) return;
    if (b.inicio.toMillis() >= hasta) return;
    ocupados.push({ inicio: b.inicio.toMillis(), fin: b.fin.toMillis(), bloqueo: true, motivo: b.motivo || null });
  });
  const propios = new Set(); // eventos que creó esta app (las citas ya se cuentan arriba)
  citasSnap.forEach((d) => {
    const c = d.data();
    if (c.gcalEventId) propios.add(c.gcalEventId);
    if (d.id === excluirId || c.profesionalId !== profesionalId || !agenda.ocupa(c, ahora)) return;
    ocupados.push({ inicio: c.inicio.toMillis(), fin: c.fin.toMillis() });
  });
  for (const g of google) if (!propios.has(g.id)) ocupados.push({ inicio: g.inicio, fin: g.fin, externo: true });
  return ocupados;
}

module.exports = { cargarOcupados, ts };
