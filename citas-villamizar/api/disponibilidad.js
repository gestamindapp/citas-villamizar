// GET /api/disponibilidad?servicio=ID&consulta=1&fecha=AAAA-MM-DD
// Devuelve los días reservables (hasta la ventana del centro) y las horas del día pedido.
// Si no se indica fecha, usa el primer día con horas libres. Solo lectura: no reserva nada.
const { admin, getDb } = require('./_lib/firebase');
const agenda = require('./_lib/agenda');

const ESTADOS_QUE_OCUPAN = ['pendiente', 'confirmada'];
const DIA_MS = 86400000;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { servicio: servicioId, fecha } = req.query;
  const conConsulta = req.query.consulta === '1';
  if (!servicioId) return res.status(400).json({ ok: false, error: 'Falta el servicio.' });
  if (fecha && !agenda.esFecha(fecha)) return res.status(400).json({ ok: false, error: 'Fecha no válida.' });

  try {
    const db = getDb();
    const [centroSnap, servSnap] = await Promise.all([
      db.doc('config/centro').get(),
      db.doc(`servicios/${servicioId}`).get(),
    ]);
    if (!servSnap.exists || !servSnap.data().activo) return res.status(404).json({ ok: false, error: 'Servicio no encontrado.' });
    const centro = centroSnap.data();
    const servicio = servSnap.data();

    // Por ahora un solo profesional por servicio (el primero de la lista).
    const profesionalId = (servicio.profesionales || [])[0];
    const profSnap = await db.doc(`profesionales/${profesionalId}`).get();
    if (!profSnap.exists) return res.status(500).json({ ok: false, error: 'El servicio no tiene profesional asignado.' });
    const profesional = profSnap.data();

    // Rango a revisar: desde hoy hasta el final de la ventana de reserva.
    const ahora = Date.now();
    const hoy = agenda.fechaLima(ahora);
    const desde = agenda.instante(hoy, 0);
    const hasta = agenda.instante(agenda.sumarDias(hoy, (centro.ventanaReservaDias || 30) + 1), 0);
    const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);

    // Consultas por un solo campo (no requieren índices compuestos); el resto se filtra aquí.
    const [bloqSnap, citasSnap] = await Promise.all([
      db.collection('bloqueos').where('fin', '>', ts(desde)).get(),
      db.collection('citas').where('inicio', '>=', ts(desde - DIA_MS)).where('inicio', '<', ts(hasta)).get(),
    ]);
    const ocupados = [];
    bloqSnap.forEach((d) => {
      const b = d.data();
      if (b.profesionalId && b.profesionalId !== profesionalId) return;
      ocupados.push({ inicio: b.inicio.toMillis(), fin: b.fin.toMillis(), bloqueo: true, motivo: b.motivo || null });
    });
    citasSnap.forEach((d) => {
      const c = d.data();
      if (c.profesionalId !== profesionalId || !ESTADOS_QUE_OCUPAN.includes(c.estado)) return;
      ocupados.push({ inicio: c.inicio.toMillis(), fin: c.fin.toMillis() });
    });

    const ctx = { centro, profesional, servicio, conConsulta, ocupados, ahora };
    const dias = agenda.calcularDias(ctx);
    const elegido = fecha || (dias.find((d) => d.estado === 'abierto') || dias[0]).fecha;
    const dentro = dias.some((d) => d.fecha === elegido);

    res.status(200).json({
      ok: true,
      servicio: { id: servSnap.id, nombre: servicio.nombre, duracionMin: agenda.duracion(servicio, conConsulta), conConsulta },
      dias,
      dia: dentro
        ? agenda.calcularDia(ctx, elegido)
        : { fecha: elegido, estado: 'fuera', motivo: `Solo se puede reservar hasta ${centro.ventanaReservaDias} días adelante.`, bloques: [], libres: 0 },
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
