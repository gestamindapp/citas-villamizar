// GET /api/servicios — catálogo público de servicios activos (sin datos internos).
const { getDb } = require('./_lib/firebase');
const categorias = require('../data/categorias.json');

module.exports = async (req, res) => {
  try {
    const snap = await getDb().collection('servicios').where('activo', '==', true).get();
    const servicios = snap.docs
      .map((d) => {
        const s = d.data();
        return {
          id: d.id,
          orden: s.orden,
          categoria: s.categoria,
          nombre: s.nombre,
          descripcion: s.descripcion,
          detalle: s.detalle || '',
          imagen: s.imagen || null,
          duracionMin: s.duracionMin,
          precio: s.precio,
          consulta: s.consulta || null,
          eg: s.eg || null,
          indicaciones: s.indicaciones || [],
          cierreDiaAnterior: s.cierreDiaAnterior || null,
        };
      })
      .sort((a, b) => a.orden - b.orden);
    // El catálogo cambia poco: se guarda 5 minutos en la red de Vercel.
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    // Solo categorías que tienen al menos un servicio activo, en su orden.
    const usadas = new Set(servicios.map((s) => s.categoria));
    const cats = categorias.filter((c) => usadas.has(c.categoria)).sort((a, b) => a.orden - b.orden);
    res.status(200).json({ ok: true, categorias: cats, servicios });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
