// Google Calendar con la misma cuenta de servicio de Firebase (FIREBASE_SERVICE_ACCOUNT).
// Requisitos (una sola vez): activar "Google Calendar API" en el proyecto de Google Cloud y
// compartir el calendario del consultorio con el correo de la cuenta de servicio
// ("Hacer cambios en los eventos"). El calendario se elige con GOOGLE_CALENDAR_ID (por defecto, el correo de avisos).
const crypto = require('crypto');
const { leerCredenciales } = require('./firebase');

const tokens = new Map(); // permiso → { token, vence }

// Token de acceso de la cuenta de servicio para un permiso de Google (calendario, lector de texto…).
async function token(scope = 'https://www.googleapis.com/auth/calendar.events') {
  const cache = tokens.get(scope);
  if (cache && cache.vence > Date.now() + 60000) return cache.token;
  const cred = leerCredenciales();
  const ahora = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const cuerpo = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: cred.client_email, scope,
    aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600,
  })}`;
  const firma = crypto.sign('RSA-SHA256', Buffer.from(cuerpo), cred.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${cuerpo}.${firma}` }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error('Google no dio acceso: ' + (d.error_description || d.error || r.status));
  tokens.set(scope, { token: d.access_token, vence: Date.now() + d.expires_in * 1000 });
  return d.access_token;
}

const calendarioId = (porDefecto) => process.env.GOOGLE_CALENDAR_ID || porDefecto;
const base = (id) => `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events`;

async function pedir(url, opciones = {}) {
  const r = await fetch(url, { ...opciones, headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json', ...(opciones.headers || {}) } });
  if (r.status === 204 || r.status === 410) return {};
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (d.error && d.error.message) || r.status;
    if (r.status === 404) throw new Error('No se encontró el calendario: compártelo con la cuenta de servicio (ver /estado).');
    if (r.status === 403) throw new Error('Sin permiso en el calendario: actívalo en Google Cloud y compártelo con "Hacer cambios en los eventos". ' + msg);
    throw new Error('Google Calendar: ' + msg);
  }
  return d;
}

// Crea el evento de una cita confirmada. Devuelve el id del evento.
async function crearEvento(calId, ev) {
  const d = await pedir(base(calId), {
    method: 'POST',
    body: JSON.stringify({
      summary: ev.titulo,
      description: ev.descripcion,
      location: ev.lugar || undefined,
      start: { dateTime: new Date(ev.inicio).toISOString(), timeZone: 'America/Lima' },
      end: { dateTime: new Date(ev.fin).toISOString(), timeZone: 'America/Lima' },
      colorId: ev.colorId || undefined,
      reminders: { useDefault: true },
      extendedProperties: { private: { app: 'citas-villamizar' } }, // para no contarlo dos veces al leer el calendario
    }),
  });
  return d.id;
}

// Evento de un bloqueo del panel. Con hora (inicio/fin en ms) o de días completos (desde/hasta 'AAAA-MM-DD', ambos incluidos).
async function crearBloqueo(calId, b) {
  const conHora = b.inicio != null;
  const sig = (f) => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  const d = await pedir(base(calId), {
    method: 'POST',
    body: JSON.stringify({
      summary: b.titulo,
      description: 'Bloqueado desde el panel de citas. Para quitarlo, usa el panel (Días bloqueados).',
      start: conHora ? { dateTime: new Date(b.inicio).toISOString(), timeZone: 'America/Lima' } : { date: b.desde },
      end: conHora ? { dateTime: new Date(b.fin).toISOString(), timeZone: 'America/Lima' } : { date: sig(b.hasta) },
      colorId: '8', // grafito
      transparency: 'opaque', // "Ocupado": así Acuity tampoco ofrece esas horas
      reminders: { useDefault: false },
      extendedProperties: { private: { app: 'citas-villamizar', tipo: 'bloqueo' } },
    }),
  });
  return d.id;
}

const actualizarEvento =(calId, id, cambios) => pedir(`${base(calId)}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(cambios) });
const borrarEvento = (calId, id) => pedir(`${base(calId)}/${encodeURIComponent(id)}`, { method: 'DELETE' });

/**
 * Horas ocupadas en Google Calendar entre dos instantes (citas de Acuity, eventos puestos a mano…).
 * No cuentan: eventos de día completo, eventos marcados "Disponible", cancelados, ni los que creó esta app.
 * Devuelve [{ inicio, fin, id }] en ms. Guarda el resultado 1 minuto, salvo que se pida fresco.
 */
const memoria = new Map();
async function ocupadosCalendario(calId, desde, hasta, { fresco } = {}) {
  const clave = `${calId}|${desde}|${hasta}`;
  const guardado = memoria.get(clave);
  if (!fresco && guardado && guardado.en > Date.now() - 60000) return guardado.lista;
  const lista = [];
  let pagina = '';
  for (let i = 0; i < 5; i++) {
    const q = new URLSearchParams({
      timeMin: new Date(desde).toISOString(), timeMax: new Date(hasta).toISOString(),
      singleEvents: 'true', maxResults: '2500', showDeleted: 'false',
      fields: 'nextPageToken,items(id,status,start,end,transparency,extendedProperties)',
    });
    if (pagina) q.set('pageToken', pagina);
    const d = await pedir(`${base(calId)}?${q}`);
    for (const e of d.items || []) {
      if (e.status === 'cancelled' || e.transparency === 'transparent') continue;
      if (!e.start || !e.start.dateTime || !e.end || !e.end.dateTime) continue; // día completo
      if (e.extendedProperties && e.extendedProperties.private && e.extendedProperties.private.app === 'citas-villamizar') continue;
      lista.push({ inicio: Date.parse(e.start.dateTime), fin: Date.parse(e.end.dateTime), id: e.id });
    }
    pagina = d.nextPageToken;
    if (!pagina) break;
  }
  if (memoria.size > 50) memoria.clear();
  memoria.set(clave, { en: Date.now(), lista });
  return lista;
}

// Para /api/salud: ¿llegamos al calendario?
async function probar(calId) {
  try {
    await pedir(`${base(calId)}?maxResults=1&timeMin=${encodeURIComponent(new Date().toISOString())}`);
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message, cuentaServicio: (() => { try { return leerCredenciales().client_email; } catch { return null; } })() }; }
}

module.exports = { token, calendarioId, ocupadosCalendario, crearEvento, crearBloqueo,actualizarEvento, borrarEvento, probar };
