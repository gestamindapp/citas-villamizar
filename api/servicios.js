// GET /api/servicios — catálogo público de servicios activos (sin datos internos).
// GET /api/servicios?corto=<palabra> — enlace corto /s/<palabra> (vercel.json) con vista previa para WhatsApp.
// GET /api/servicios?cat=<palabra> · ?grupo=<palabra> — enlaces /c/<palabra> (categoría) y /g/<palabra> (grupo de servicios).
// GET /api/servicios?img=<id> — foto de un servicio o categoría subida desde el panel.
// GET /api/servicios?logo=1 — logo del consultorio como imagen (vista previa de los enlaces).
const { getDb } = require('./_lib/firebase');
const { leerConsultorio, publico } = require('./_lib/consultorio');
const catalogo = require('./_lib/catalogo');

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

// Página mínima con título, descripción e imagen (lo que lee WhatsApp) que lleva a la reserva.
function paginaEnlace(res, c, { titulo, destino, url }) {
  const desc = `Reserva tu cita en línea con el ${c.nombre}. Elige el día y la hora que te acomoden.`;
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
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${BASE}/img/compartir.jpg">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/img/favicon.png" type="image/png">
<meta http-equiv="refresh" content="0;url=${esc(destino)}">
<script>location.replace(${JSON.stringify(destino)})</script>
</head><body style="font:16px Arial,sans-serif;padding:24px"><a href="${esc(destino)}">Abrir la reserva</a></body></html>`);
}

// Foto subida desde el panel (servicio o categoría). Cada foto nueva tiene otro id, así que se guarda mucho tiempo.
async function imagen(db, id, res) {
  const snap = /^[\w-]{3,120}$/.test(id) ? await db.doc(`imagenes/${id}`).get() : null;
  const m = snap && snap.exists ? /^data:(image\/\w+);base64,(.+)$/.exec(snap.data().data || '') : null;
  if (!m) return res.status(404).send('Sin imagen');
  res.setHeader('content-type', m[1]);
  res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
  return res.status(200).send(Buffer.from(m[2], 'base64'));
}

// /s/<palabra> → /?servicio=<id>
async function enlaceCorto(db, palabra, res) {
  await catalogo.asegurar(db);
  const [snap, c] = await Promise.all([db.collection('servicios').get(), leerConsultorio(db)]);
  const id = enlaces.buscar(snap.docs, palabra);
  const serv = id ? snap.docs.find((d) => d.id === id).data() : null;
  const destino = serv && serv.activo !== false ? `/?servicio=${encodeURIComponent(id)}` : '/';
  return paginaEnlace(res, c, { titulo: serv ? serv.nombre : `Reserva tu cita · ${c.nombre}`, destino, url: BASE + '/s/' + enlaces.limpiar(palabra) });
}

// /c/<palabra> → /?cat=<id> · /g/<palabra> → /?g=<id>
async function enlaceLista(db, tipo, palabra, res) {
  const [x, c] = await Promise.all([catalogo.buscarEnlace(db, tipo, palabra), leerConsultorio(db)]);
  const destino = x ? `/?${tipo === 'c' ? 'cat' : 'g'}=${encodeURIComponent(x.id)}` : '/';
  return paginaEnlace(res, c, { titulo: x ? x.nombre : `Reserva tu cita · ${c.nombre}`, destino, url: `${BASE}/${tipo}/${enlaces.limpiar(palabra)}` });
}

module.exports = async (req, res) => {
  try {
    const db = getDb();
    if (req.query && req.query.logo) return await logo(db, res);
    if (req.query && req.query.img) return await imagen(db, String(req.query.img), res);
    if (req.query && req.query.corto) return await enlaceCorto(db, String(req.query.corto), res);
    if (req.query && req.query.cat) return await enlaceLista(db, 'c', String(req.query.cat), res);
    if (req.query && req.query.grupo) return await enlaceLista(db, 'g', String(req.query.grupo), res);
    const [cat, consultorio] = await Promise.all([catalogo.publico(db), leerConsultorio(db)]);
    // El catálogo cambia poco: se guarda 1 minuto en la red de Vercel.
    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
    res.status(200).json({ ok: true, consultorio: publico(consultorio), ...cat });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
