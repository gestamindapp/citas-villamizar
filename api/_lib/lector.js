// Lee la captura del pago (Yape / Plin / app del banco) con el lector de texto de Google (Cloud Vision)
// y saca: número de operación, monto, fecha y si aparece el nombre del doctor.
// Requisito: "Cloud Vision API" habilitada en el proyecto de Google Cloud (con facturación; 1000 lecturas gratis al mes).
const crypto = require('crypto');
const { token } = require('./calendario');

const MESES = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, set: 9, sep: 9, oct: 10, nov: 11, dic: 12 };
const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

async function leerTexto(dataUrl) {
  const m = /^data:image\/(?:jpeg|png|webp);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Imagen no válida.');
  const r = await fetch('https://vision.googleapis.com/v1/images:annotate', {
    method: 'POST',
    headers: { authorization: `Bearer ${await token('https://www.googleapis.com/auth/cloud-vision')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ requests: [{ image: { content: m[1] }, features: [{ type: 'TEXT_DETECTION' }], imageContext: { languageHints: ['es'] } }] }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Lector de Google: ' + ((d.error && d.error.message) || r.status));
  const res = (d.responses || [])[0] || {};
  if (res.error) throw new Error('Lector de Google: ' + res.error.message);
  return (res.fullTextAnnotation && res.fullTextAnnotation.text) || '';
}

// N.º de operación normalizado: mayúsculas, solo letras y números.
const normOp = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const valido = (s) => s.length >= 4 && s.length <= 24;

// Busca un código de operación en un trozo de texto. Números separados por espacios se unen ("123 456 789").
function buscarCodigo(tramo) {
  const t = String(tramo || '').replace(/^[\s:#°º.-]+/, '');
  const dig = /^\d[\d -]{2,30}\d\b/.exec(t);
  if (dig) { const c = dig[0].replace(/\D/g, ''); if (c.length >= 4 && c.length <= 24) return c; }
  for (const crudo of t.split(/\s+/)) {
    if (/[@.,/]/.test(crudo)) continue; // correos, montos, fechas
    const tok = crudo.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const digitos = (tok.match(/\d/g) || []).length;
    if (tok.length >= 6 && tok.length <= 24 && digitos >= 3 && !/^(19|20)\d{2}$/.test(tok)) return tok;
    if (/^\d{4,24}$/.test(tok) && !/^(19|20)\d{2}$/.test(tok)) return tok;
  }
  return null;
}

// Saca los datos del texto de una constancia.
function interpretar(texto, hoy) {
  const lineas = String(texto || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const res = { operacion: null, monto: null, fecha: null, nombres: sinTildes(texto) };

  // Número de operación: la etiqueta ("Nro. de operación", "Número de operación", "Código de operación"…) y el código
  // que viene después: en la misma línea, en las siguientes o, si la constancia lista primero todas las etiquetas
  // y luego los valores, más abajo. Puede tener letras (BBVA: 09B286A1C1F5) o solo números (Yape: 00034078).
  const etiqueta = /\b(n[°ºo]\.?|nro\.?|num\.?|n[uú]mero|c[oó]d(?:igo)?\.?|id)\s*(?:de\s*)?(?:la\s*)?(operaci[oó]n|transacci[oó]n)/i;
  for (let i = 0; i < lineas.length && !res.operacion; i++) {
    const e = etiqueta.exec(lineas[i]);
    if (!e) continue;
    const tramos = [lineas[i].slice(e.index + e[0].length), ...lineas.slice(i + 1, i + 14)];
    for (const tramo of tramos) { const cod = buscarCodigo(tramo); if (cod) { res.operacion = cod; break; } }
  }

  // Monto: el primer "S/ 45" o "S/ 45.00"
  const mm = /S\s*\/\.?\s*(\d{1,5}(?:[.,]\d{1,2})?)/i.exec(texto || '');
  if (mm) res.monto = Number(mm[1].replace(',', '.'));

  // Fecha: "02 dic. 2026", "2 de diciembre de 2026", "02/12/2026"
  const t = sinTildes(texto);
  const reMes = /\b(\d{1,2})\s*(?:de\s*)?(ene(?:ro)?|feb(?:rero)?|mar(?:zo)?|abr(?:il)?|may(?:o)?|jun(?:io)?|jul(?:io)?|ago(?:sto)?|set(?:iembre)?|sep(?:tiembre)?|oct(?:ubre)?|nov(?:iembre)?|dic(?:iembre)?)\b\.?\s*(?:de\s*|del\s*)?(\d{4})?/g;
  let dia, mes, anio;
  for (const f of t.matchAll(reMes)) { if (+f[1] >= 1 && +f[1] <= 31) { dia = +f[1]; mes = MESES[f[2].slice(0, 3)]; anio = f[3] ? +f[3] : null; break; } }
  if (!dia) for (const f of t.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/g)) { if (+f[1] >= 1 && +f[1] <= 31 && +f[2] >= 1 && +f[2] <= 12) { dia = +f[1]; mes = +f[2]; anio = +f[3] < 100 ? 2000 + +f[3] : +f[3]; break; } }
  if (dia && mes && dia <= 31 && mes <= 12) {
    const a = anio || +String(hoy).slice(0, 4);
    res.fecha = `${a}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  }
  return res;
}

// Compara lo leído con lo esperado y devuelve los avisos (en palabras sencillas).
function comparar(leido, { abono, nombre, hoy, ayer, operacionEscrita }) {
  const avisos = [];
  if (!leido) return ['No se pudo leer la captura.'];
  if (leido.monto != null && abono != null && Math.abs(leido.monto - abono) > 0.009) avisos.push(`La captura dice S/ ${leido.monto}, pero el abono es S/ ${abono}.`);
  if (leido.monto == null) avisos.push('No se ve el monto en la captura.');
  if (leido.fecha && leido.fecha !== hoy && leido.fecha !== ayer) avisos.push(`La captura es del ${leido.fecha.split('-').reverse().join('/')}, no de hoy.`);
  const partes = sinTildes(nombre).split(/\s+/).filter((p) => p.length > 2);
  if (partes.length && !partes.slice(0, 2).some((p) => leido.nombres.includes(p))) avisos.push('No aparece el nombre del consultorio en la captura.');
  if (operacionEscrita && leido.operacion && normOp(operacionEscrita) !== normOp(leido.operacion)) avisos.push(`El n.º de operación escrito (${operacionEscrita}) no es el de la captura (${leido.operacion}).`);
  if (!leido.operacion) avisos.push('No se encontró el n.º de operación en la captura.');
  return avisos;
}

// Lee una captura (guarda el resultado para no leer dos veces la misma imagen).
async function leerCaptura(db, dataUrl, hoy) {
  const hash = crypto.createHash('sha256').update(dataUrl).digest('hex');
  const ref = db.doc(`lecturas/${hash}`);
  const prev = await ref.get();
  // Ya leída: se vuelve a interpretar el texto guardado (así las mejoras del lector sirven también para capturas antiguas)
  if (prev.exists) return prev.data().texto ? interpretar(prev.data().texto, hoy) : prev.data().resultado;
  const texto = await leerTexto(dataUrl);
  const resultado = texto ? interpretar(texto, hoy) : null;
  await ref.set({ resultado, texto: texto.slice(0, 3000), creadoEn: new Date() });
  return resultado;
}

// Para /api/salud: ¿el lector de Google responde? (usa una imagen diminuta en blanco)
async function probar() {
  try { await leerTexto('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='); return { ok: true }; }
  catch (e) { return { ok: false, error: /has not been used|disabled|SERVICE_DISABLED/i.test(e.message) ? 'Falta habilitar "Cloud Vision API" en Google Cloud.' : /billing/i.test(e.message) ? 'Falta activar la facturación en Google Cloud.' : e.message, detalle: e.message.slice(0, 300) }; }
}

const hashCaptura = (dataUrl) => crypto.createHash('sha256').update(dataUrl).digest('hex');

module.exports = { normOp, valido, buscarCodigo, probar, leerTexto, interpretar, comparar, leerCaptura, hashCaptura };
