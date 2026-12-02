// GET /api/salud — comprueba que Vercel llega a Firebase y qué hay cargado.
// No devuelve datos de pacientes.
const { getDb } = require('./_lib/firebase');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const db = getDb();
    const [centro, servicios, profesionales] = await Promise.all([
      db.doc('config/centro').get(),
      db.collection('servicios').count().get(),
      db.collection('profesionales').count().get(),
    ]);
    res.status(200).json({
      ok: true,
      firebase: 'conectado',
      sembrado: centro.exists,
      centro: centro.exists ? centro.data().nombre : null,
      servicios: servicios.data().count,
      profesionales: profesionales.data().count,
      hora: new Date().toISOString(),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
