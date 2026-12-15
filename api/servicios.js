// GET /api/servicios — catálogo público de servicios activos (sin datos internos).
// GET /api/servicios?corto=<palabra> — enlace corto /s/<palabra> (vercel.json) con vista previa para WhatsApp.
// GET /api/servicios?logo=1 — logo del consultorio como imagen (vista previa de los enlaces).
const { getDb } = require('./_lib/firebase');
const categorias = require('../data/categorias.json');
const { leerConsultorio, publico } = require('./_lib/consultorio');

const enlaces = require('./_lib/enlaces');
const { esc } = require('./_lib/correo');

const BASE = (process.env.APP_URL || 'https://citas.danielvillamizar.com').replace(/\/$/, '');

// Logo del consultorio como imagen (para la vista previa de los enlaces en WhatsApp).
// Se usa la versión JPG cuadrada que arma el panel al guardar (logoVista); si no hay, el logo tal cual.
async function logo(db, res) {
  const c = await leerConsultorio(db);
  const m = /^data:(image\/\w+);base64,(.+)$/.exec(c.logoVista || c.logo || '');
  if (!m) return res.status(404).send('Sin logo');
  res.setHeader('content-type', m[1]);
  res.setHeader('Cache-Control', 'public, s-maxage=3600, max-age=3600');
  return res.status(200).send(Buffer.from(m[2], 'base64'));
}

// /s/<palabra> → página mínima con título, descripción y logo (lo que lee WhatsApp) que lleva a /?servicio=<id>.
async function enlaceCorto(db, palabra, res) {
  const [snap, c] = await Promise.all([db.collection('servicios').get(), leerConsultorio(db)]);
  const id = enlaces.buscar(snap.docs, palabra);
  const serv = id ? snap.docs.find((d) => d.id === id).data() : null;
  const destino = serv && serv.activo !== false ? `/?servicio=${encodeURIComponent(id)}` : '/';
  const titulo = serv ? serv.nombre : `Reserva tu cita · ${c.nombre}`;
  const desc = `Reserva tu cita en línea con el ${c.nombre}. Elige el día y la hora que te acomoden.`;
  const img = (c.logoVista || c.logo) ? `${BASE}/api/servicios?logo=1&v=${String((c.logoVista || c.logo).length)}` : null;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  return res.status(200).send(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(c.nombre)}">
<meta property="og:title" content="${esc(titulo)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(BASE + '/s/' + enlaces.limpiar(palabra))}">
${img ? `<meta property="og:image" content="${esc(img)}">\n<meta property="og:image:width" content="300">\n<meta property="og:image:height" content="300">` : ''}
<meta http-equiv="refresh" content="0;url=${esc(destino)}">
<script>location.replace(${JSON.stringify(destino)})</script>
</head><body style="font:16px Arial,sans-serif;padding:24px"><a href="${esc(destino)}">Abrir la reserva</a></body></html>`);
}

module.exports = async (req, res) => {
  try {
    const db = getDb();
    if (req.query && req.query.logo) return await logo(db, res);
    if (req.query && req.query.corto) return await enlaceCorto(db, String(req.query.corto), res);
    const [snap, consultorio] = await Promise.all([
      db.collection('servicios').where('activo', '==', true).get(),
      leerConsultorio(db),
    ]);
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
    // El catálogo cambia poco: se guarda 1 minuto en la red de Vercel.
    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
    // Solo categorías que tienen al menos un servicio activo, en su orden.
    const usadas = new Set(servicios.map((s) => s.categoria));
    const cats = categorias.filter((c) => usadas.has(c.categoria)).sort((a, b) => a.orden - b.orden);
    res.status(200).json({ ok: true, consultorio: publico(consultorio), categorias: cats, servicios });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
