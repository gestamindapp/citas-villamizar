// WhatsApp (API de Meta, Cloud API) para los avisos a la paciente.
// Variables en Vercel: WHATSAPP_TOKEN (clave permanente del usuario del sistema), WHATSAPP_PHONE_ID, WHATSAPP_WABA_ID,
// y WHATSAPP_VERIFY_TOKEN (palabra secreta para conectar el webhook).
// Los mensajes que inicia el consultorio son "plantillas" que Meta aprueba antes; las respuestas a lo que escribe
// la paciente (dentro de las 24 h) son mensajes libres.
const VERSION = 'v23.0';
const base = () => (process.env.APP_URL || 'https://citas.danielvillamizar.com').replace(/\/$/, '');

const configurado = () => !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID && process.env.WHATSAPP_WABA_ID);

async function api(ruta, { method = 'GET', body } = {}) {
  if (!configurado()) throw new Error('Faltan WHATSAPP_TOKEN, WHATSAPP_PHONE_ID o WHATSAPP_WABA_ID en Vercel.');
  const r = await fetch(`https://graph.facebook.com/${VERSION}/${ruta}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) {
    const e = d.error || {};
    throw new Error(`WhatsApp: ${e.error_user_msg || e.message || 'error ' + r.status}${e.code ? ` (código ${e.code})` : ''}`);
  }
  return d;
}

// Celular peruano de 9 dígitos → "51987654321". Devuelve null si no es válido.
function numero(cel) {
  const d = String(cel || '').replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, '');
  return /^9\d{8}$/.test(d) ? '51' + d : null;
}

// Meta no acepta saltos de línea, tabulaciones ni más de 4 espacios seguidos dentro de una variable.
const limpio = (v, max = 300) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, max) || '-';

// ---------------------------------------------------------------- Plantillas
// Los textos y las versiones viven en watextos.js. Aquí solo se habla con Meta.

// Envía una plantilla ya aprobada. v: versión { nombre, botones:[{tipo:'URL'|'QUICK_REPLY'}] }.
// params: textos de {{1}}, {{2}}…; token: va al final del enlace "Ver mi cita"; respuestas: payload de cada respuesta rápida.
async function enviarPlantilla(cel, v, { params = [], token, respuestas = [] } = {}) {
  const to = numero(cel);
  if (!to) throw new Error('El celular no es válido para WhatsApp.');
  const components = params.length ? [{ type: 'body', parameters: params.map((t) => ({ type: 'text', text: limpio(t, 900) })) }] : [];
  let rapida = 0;
  (v.botones || []).forEach((b, i) => {
    if (b.tipo === 'URL' && token && !b.fija) components.push({ type: 'button', sub_type: 'url', index: String(i), parameters: [{ type: 'text', text: token }] });
    if (b.tipo === 'QUICK_REPLY') components.push({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: respuestas[rapida++] || 'nada' }] });
  });
  const d = await api(`${process.env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    body: { messaging_product: 'whatsapp', to, type: 'template', template: { name: v.nombre, language: { code: 'es' }, components } },
  });
  return d.messages && d.messages[0] && d.messages[0].id;
}

// Respuestas libres (solo dentro de las 24 h después de que la paciente escribió).
// destino: número ("51987654321") o, si la paciente usa nombre de usuario en WhatsApp, su BSUID ("PE.1234…").
const aQuien = (destino) => (/^\d{8,15}$/.test(String(destino)) ? { to: String(destino) } : { recipient: String(destino) });
const mensaje = (destino, contenido) => {
  if (!destino) throw new Error('No se sabe a quién responder (el aviso de Meta no trajo número ni identificador).');
  return api(`${process.env.WHATSAPP_PHONE_ID}/messages`, { method: 'POST', body: { messaging_product: 'whatsapp', recipient_type: 'individual', ...aQuien(destino), ...contenido } });
};
const enviarTexto = (to, texto) => mensaje(to, { type: 'text', text: { body: texto } });
// botones: [{ id, titulo }] (máx. 3, títulos de hasta 20 letras)
const enviarBotones = (to, texto, botones) => mensaje(to, {
  type: 'interactive',
  interactive: { type: 'button', body: { text: texto }, action: { buttons: botones.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.titulo.slice(0, 20) } })) } },
});
const enviarEnlace = (to, texto, titulo, url) => mensaje(to, {
  type: 'interactive',
  interactive: { type: 'cta_url', body: { text: texto }, action: { name: 'cta_url', parameters: { display_text: titulo.slice(0, 20), url } } },
});

// Foto, audio o documento que mandó la paciente (Bandeja de mensajes). Meta da un enlace que dura minutos
// y pide la clave para abrirlo. Devuelve { mime, nombre?, datos (base64) } o { error }.
const MAX_MEDIA = 3 * 1024 * 1024; // Vercel no devuelve respuestas de más de ~4,5 MB
async function descargarMedia(id) {
  let info;
  try { info = await api(encodeURIComponent(id)); }
  catch (e) { return { error: 'Meta ya no tiene este archivo (los guarda unos 30 días).' }; }
  if (Number(info.file_size) > MAX_MEDIA) return { error: `El archivo pesa ${(Number(info.file_size) / 1048576).toFixed(1)} MB y el panel solo abre hasta 3 MB. Pídele a la paciente que lo envíe por correo.` };
  const r = await fetch(info.url, { headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } });
  if (!r.ok) return { error: 'No se pudo descargar el archivo de Meta.' };
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_MEDIA) return { error: 'El archivo es muy pesado para abrirlo en el panel.' };
  return { mime: info.mime_type || r.headers.get('content-type') || 'application/octet-stream', datos: buf.toString('base64') };
}

// ---------------------------------------------------------------- Estado y preparación
async function probar() {
  if (!configurado()) return { ok: false, error: 'falta configurar' };
  try {
    const d = await api(`${process.env.WHATSAPP_PHONE_ID}?fields=display_phone_number,verified_name,quality_rating,name_status`);
    return { ok: true, numero: d.display_phone_number, nombre: d.verified_name, calidad: d.quality_rating, estadoNombre: d.name_status };
  } catch (e) { return { ok: false, error: e.message }; }
}

// Plantillas que existen en Meta: { nombre: { estado: APPROVED|PENDING|REJECTED|PAUSED…, motivo } }
async function estadoPlantillas() {
  const d = await api(`${process.env.WHATSAPP_WABA_ID}/message_templates?fields=name,status,rejected_reason&limit=200`);
  const res = {};
  for (const t of d.data || []) res[t.name] = { estado: t.status, motivo: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null };
  return res;
}
const crearPlantilla = (def) => api(`${process.env.WHATSAPP_WABA_ID}/message_templates`, { method: 'POST', body: def });
const borrarPlantilla = (nombre) => api(`${process.env.WHATSAPP_WABA_ID}/message_templates?name=${encodeURIComponent(nombre)}`, { method: 'DELETE' });
// Conecta la cuenta de WhatsApp a la app (para recibir las respuestas de las pacientes).
const suscribir = () => api(`${process.env.WHATSAPP_WABA_ID}/subscribed_apps`, { method: 'POST' });
// ¿La cuenta de WhatsApp está conectada a alguna app para recibir las respuestas?
async function suscrita() {
  try { const d = await api(`${process.env.WHATSAPP_WABA_ID}/subscribed_apps`); return (d.data || []).length > 0; }
  catch (e) { return null; }
}

module.exports = { configurado, numero, limpio, base, enviarPlantilla, enviarTexto, enviarBotones, enviarEnlace, descargarMedia, probar, estadoPlantillas, crearPlantilla, borrarPlantilla, suscribir, suscrita };
