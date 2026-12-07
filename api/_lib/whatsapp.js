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
// Textos fijos (los aprueba Meta). Lo que cambia por cita va en {{1}}, {{2}}…
const PIE = 'Este número solo envía avisos.';
const EJEMPLO_TOKEN = 'ejemplo1234567890abcdef';
function plantillas() {
  const verCita = (texto) => ({ type: 'URL', text: texto, url: `${base()}/?c={{1}}`, example: [`${base()}/?c=${EJEMPLO_TOKEN}`] });
  return [
    {
      name: 'cita_confirmada', language: 'es', category: 'UTILITY',
      components: [
        { type: 'BODY', text: 'Hola, {{1}}. Tu cita está confirmada.\n\n*{{2}}*\n{{3}}\n{{4}}\n\n{{5}}\nCódigo: {{6}}\n\nTe esperamos.',
          example: { body_text: [['María Elena', 'Ecografía morfológica 5D', 'jueves 10 de diciembre, 9:30 a. m.', 'Av. Javier Prado Este 1234, San Isidro', 'Abono recibido: S/ 105 · Resto a pagar el día de la cita: S/ 245', 'VZ-4821']] } },
        { type: 'FOOTER', text: PIE },
        { type: 'BUTTONS', buttons: [verCita('Ver mi cita e indicaciones')] },
      ],
    },
    {
      name: 'recordatorio_cita', language: 'es', category: 'UTILITY',
      components: [
        { type: 'BODY', text: 'Hola, {{1}}. Te recordamos tu cita de *{{2}}*:\n{{3}}\n\nLugar: {{4}}\n\n¿Asistirás?',
          example: { body_text: [['María Elena', 'Ecografía morfológica 5D', 'mañana a las 9:30 a. m.', 'Av. Javier Prado Este 1234, San Isidro']] } },
        { type: 'FOOTER', text: PIE },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Sí, asistiré' }, { type: 'QUICK_REPLY', text: 'Necesito cancelar' }, verCita('Ver indicaciones')] },
      ],
    },
    {
      name: 'recordatorio_aviso', language: 'es', category: 'UTILITY',
      components: [
        { type: 'BODY', text: 'Hola, {{1}}. Te recordamos tu cita de *{{2}}*:\n{{3}}\n\nLugar: {{4}}\n\nRevisa las indicaciones antes de venir.',
          example: { body_text: [['María Elena', 'Ecografía morfológica 5D', 'hoy a las 9:30 a. m.', 'Av. Javier Prado Este 1234, San Isidro']] } },
        { type: 'FOOTER', text: PIE },
        { type: 'BUTTONS', buttons: [verCita('Ver indicaciones')] },
      ],
    },
  ];
}
const NOMBRES = plantillas().map((p) => p.name);

// Envía una plantilla. cuerpo: textos de {{1}}, {{2}}…; token: va al final del enlace "Ver mi cita";
// respuestas: payload de cada botón de respuesta rápida (en orden).
async function enviarPlantilla(cel, nombre, { cuerpo = [], token, respuestas = [] } = {}) {
  const to = numero(cel);
  if (!to) throw new Error('El celular de la paciente no es válido para WhatsApp.');
  const def = plantillas().find((p) => p.name === nombre);
  const botones = (def.components.find((c) => c.type === 'BUTTONS') || { buttons: [] }).buttons;
  const components = [{ type: 'body', parameters: cuerpo.map((t) => ({ type: 'text', text: limpio(t) })) }];
  let rapida = 0;
  botones.forEach((b, i) => {
    if (b.type === 'URL' && token) components.push({ type: 'button', sub_type: 'url', index: String(i), parameters: [{ type: 'text', text: token }] });
    if (b.type === 'QUICK_REPLY') components.push({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: respuestas[rapida++] || 'nada' }] });
  });
  const d = await api(`${process.env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    body: { messaging_product: 'whatsapp', to, type: 'template', template: { name: nombre, language: { code: 'es' }, components } },
  });
  return d.messages && d.messages[0] && d.messages[0].id;
}

// Respuestas libres (solo dentro de las 24 h después de que la paciente escribió).
const mensaje = (to, contenido) => api(`${process.env.WHATSAPP_PHONE_ID}/messages`, { method: 'POST', body: { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...contenido } });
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

// ---------------------------------------------------------------- Estado y preparación
async function probar() {
  if (!configurado()) return { ok: false, error: 'falta configurar' };
  try {
    const d = await api(`${process.env.WHATSAPP_PHONE_ID}?fields=display_phone_number,verified_name,quality_rating,name_status`);
    return { ok: true, numero: d.display_phone_number, nombre: d.verified_name, calidad: d.quality_rating, estadoNombre: d.name_status };
  } catch (e) { return { ok: false, error: e.message }; }
}

// Estado de cada plantilla en Meta: APPROVED, PENDING, REJECTED o "falta" (aún no se envió).
async function estadoPlantillas() {
  const d = await api(`${process.env.WHATSAPP_WABA_ID}/message_templates?fields=name,status,language,rejected_reason&limit=100`);
  const hay = (d.data || []).filter((t) => NOMBRES.includes(t.name));
  return NOMBRES.map((n) => {
    const t = hay.find((x) => x.name === n);
    return { nombre: n, estado: t ? t.status : 'falta', motivo: t && t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null };
  });
}

// Conecta la cuenta a la app (para recibir las respuestas) y envía a Meta las plantillas que falten.
async function preparar() {
  const res = { suscrita: false, creadas: [], errores: [] };
  try { await api(`${process.env.WHATSAPP_WABA_ID}/subscribed_apps`, { method: 'POST' }); res.suscrita = true; }
  catch (e) { res.errores.push(e.message); }
  const actuales = await estadoPlantillas();
  for (const p of plantillas()) {
    if (actuales.find((a) => a.nombre === p.name).estado !== 'falta') continue;
    try { await api(`${process.env.WHATSAPP_WABA_ID}/message_templates`, { method: 'POST', body: p }); res.creadas.push(p.name); }
    catch (e) { res.errores.push(`${p.name}: ${e.message}`); }
  }
  return res;
}

module.exports = { configurado, numero, limpio, plantillas, NOMBRES, enviarPlantilla, enviarTexto, enviarBotones, enviarEnlace, probar, estadoPlantillas, preparar };
