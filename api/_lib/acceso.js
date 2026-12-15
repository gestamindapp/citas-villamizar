// Acceso al panel (Módulo 7): inicio de sesión con Google, sesiones, usuarios y permisos.
//
// - Administrador principal: el correo de la variable ADMIN_PRINCIPAL de Vercel. Nadie puede quitarle el acceso
//   ni cambiar sus permisos desde la app; solo él agrega o quita administradores.
// - Administradores: todo el panel y pueden manejar asistentes.
// - Asistentes: acceso completo o solo las secciones elegidas. No ven Usuarios.
// - Clave de emergencia: ADMIN_CLAVE entra como administrador principal (5 intentos fallidos → 15 min bloqueada).
// - La sesión se cierra tras 3 horas sin uso (lo revisa el servidor en cada pedido).
//
// Datos:
//   usuarios/{correo}  → { nombre, correo, rol: 'admin'|'asistente', acceso: 'completo'|'secciones', secciones[], creadoEn, creadoPor, ultimoIngreso }
//   sesiones/{sha256}  → { correo, nombre, via: 'google'|'clave', creadaEn, ultimoUso } (el navegador guarda solo el token, en una cookie HttpOnly)
//   acceso/clave       → { fallos, desde, bloqueadaHasta } (intentos con la clave de emergencia)
const crypto = require('crypto');
const { admin, leerCredenciales } = require('./firebase');

const MIN = 60000;
const H = 60 * MIN;
const INACTIVIDAD = 3 * H; // se cierra sola tras 3 horas sin uso
const RECONFIRMAR = 5 * MIN; // acciones delicadas: el inicio con Google debe ser de hace menos de 5 min
const COOKIE = 'panel_ses';
const MAX_USUARIOS = 30;
const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);
const ms = (t) => (t && t.toMillis ? t.toMillis() : Number(t) || 0);
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

const SECCIONES = [
  { id: 'citas', nombre: 'Citas', desc: 'Ver, confirmar, reprogramar y cancelar citas; revisar abonos.' },
  { id: 'pac', nombre: 'Pacientes', desc: 'Buscar pacientes, corregir sus datos y ver el registro.' },
  { id: 'msj', nombre: 'Mensajes', desc: 'Leer y responder la bandeja de WhatsApp.' },
  { id: 'dias', nombre: 'Días bloqueados', desc: 'Bloquear días u horas y feriados.' },
  { id: 'wa', nombre: 'WhatsApp', desc: 'Mensajes automáticos, ajustes de la bandeja y avisos.' },
  { id: 'serv', nombre: 'Servicios', desc: 'Precios, duración, categorías, indicaciones e imágenes.' },
  { id: 'cons', nombre: 'Configuración del consultorio', desc: 'Datos del consultorio, recordatorios y abono.' },
  { id: 'delicadas', nombre: 'Acciones delicadas', desc: 'Borrar paciente y empezar desde cero. Siempre piden volver a confirmar.' },
];
const IDS = SECCIONES.map((s) => s.id);
const ROLES = { principal: 'Administrador principal', admin: 'Administrador', asistente: 'Asistente' };

const normCorreo = (c) => String(c || '').trim().toLowerCase();
const correoValido = (c) => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(c) && c.length <= 120;
const correoPrincipal = () => normCorreo(process.env.ADMIN_PRINCIPAL);

// Se puede cambiar en las pruebas.
const ext = { verificar: (token) => admin.auth().verifyIdToken(token) };

function igualSeguro(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

// ---------------------------------------------------------------- Configuración para el navegador
function configPublica() {
  let projectId = process.env.FIREBASE_PROJECT_ID || '';
  if (!projectId) { try { projectId = leerCredenciales().project_id || ''; } catch (e) { projectId = ''; } }
  const apiKey = process.env.FIREBASE_API_KEY || '';
  return {
    google: !!(apiKey && projectId && correoPrincipal()),
    clave: !!process.env.ADMIN_CLAVE,
    firebase: apiKey && projectId ? { apiKey, projectId, authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com` } : null,
  };
}

// ---------------------------------------------------------------- Cookies
function leerCookie(req) {
  const raw = String((req.headers && req.headers.cookie) || '');
  for (const parte of raw.split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === COOKIE) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return '';
}
const cookieSesion = (token) => `${COOKIE}=${encodeURIComponent(token)}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${14 * 24 * 3600}`;
const cookieBorrar = () => `${COOKIE}=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

// ---------------------------------------------------------------- Quién es y qué puede
// Permisos efectivos de una persona. null = no tiene acceso.
function permisos(correo, u) {
  if (correo && correo === correoPrincipal()) return { rol: 'principal', secciones: IDS.slice(), usuarios: true };
  if (!u) return null;
  if (u.rol === 'admin') return { rol: 'admin', secciones: IDS.slice(), usuarios: true };
  if (u.rol === 'asistente') {
    const secciones = u.acceso === 'completo' ? IDS.slice() : (u.secciones || []).filter((s) => IDS.includes(s));
    return { rol: 'asistente', secciones, usuarios: false };
  }
  return null;
}

async function leerUsuario(db, correo) {
  if (!correo) return null;
  const s = await db.doc(`usuarios/${correo}`).get();
  return s.exists ? s.data() : null;
}

const perfil = (a) => ({
  correo: a.correo, nombre: a.nombre, rol: a.rol, rolTexto: ROLES[a.rol], via: a.via, secciones: a.secciones, usuarios: a.usuarios,
  principal: a.rol === 'principal', inactividadMin: INACTIVIDAD / MIN,
});

async function crearSesion(db, { correo, nombre, via }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const ahora = Date.now();
  await db.doc(`sesiones/${hash(token)}`).set({ correo, nombre: nombre || '', via, creadaEn: ts(ahora), ultimoUso: ts(ahora) });
  // De paso, borra sesiones vencidas (como máximo 50 por vez).
  db.collection('sesiones').where('ultimoUso', '<', ts(ahora - INACTIVIDAD)).limit(50).get()
    .then((s) => Promise.all(s.docs.map((d) => d.ref.delete()))).catch(() => {});
  return token;
}

// ---------------------------------------------------------------- Entrar
async function entrarGoogle(db, idToken) {
  if (!idToken || typeof idToken !== 'string' || idToken.length > 5000) return { error: 'No llegó el inicio de sesión de Google.' };
  if (!correoPrincipal()) return { error: 'Falta ADMIN_PRINCIPAL en Vercel. Entra con la clave de emergencia.' };
  let t;
  try { t = await ext.verificar(idToken); } catch (e) { return { error: 'Google no confirmó el inicio de sesión. Intenta de nuevo.' }; }
  const correo = normCorreo(t.email);
  if (!correo || t.email_verified === false) return { error: 'Tu cuenta de Google no tiene un correo verificado.' };
  const u = await leerUsuario(db, correo);
  const p = permisos(correo, u);
  if (!p) return { error: `${correo} no tiene acceso al panel. Pídeselo al doctor.`, sinAcceso: true };
  const nombre = (u && u.nombre) || String(t.name || '').slice(0, 60) || correo;
  const ahora = ts(Date.now());
  await db.doc(`usuarios/${correo}`).set(p.rol === 'principal'
    ? { correo, nombre, rol: 'principal', ultimoIngreso: ahora }
    : { ultimoIngreso: ahora, uid: t.uid || null }, { merge: true });
  const token = await crearSesion(db, { correo, nombre, via: 'google' });
  return { token, perfil: perfil({ correo, nombre, via: 'google', ...p }) };
}

async function entrarClave(db, clave) {
  const esperada = process.env.ADMIN_CLAVE || '';
  if (!esperada) return { error: 'La clave de emergencia está desactivada.' };
  const ref = db.doc('acceso/clave');
  const ahora = Date.now();
  const s = await ref.get();
  const x = s.exists ? s.data() : {};
  if (ms(x.bloqueadaHasta) > ahora) return { error: `Demasiados intentos. Espera ${Math.ceil((ms(x.bloqueadaHasta) - ahora) / MIN)} min.` };
  if (!clave || !igualSeguro(esperada, clave)) {
    const fallos = ms(x.desde) > ahora - 15 * MIN ? (x.fallos || 0) + 1 : 1;
    await ref.set({ fallos, desde: fallos === 1 ? ts(ahora) : x.desde, ...(fallos >= 5 ? { bloqueadaHasta: ts(ahora + 15 * MIN) } : {}) });
    return { error: fallos >= 5 ? 'Clave incorrecta. Se bloqueó 15 min por seguridad.' : 'Clave incorrecta.' };
  }
  await ref.set({ fallos: 0, desde: null, bloqueadaHasta: null });
  const correo = correoPrincipal() || 'clave-emergencia';
  const u = correoPrincipal() ? await leerUsuario(db, correo) : null;
  const nombre = (u && u.nombre) || 'Administrador principal';
  await anotar(db, { tipo: 'acceso', nombre, documento: correoPrincipal() || '', detalle: 'Entró con la clave de emergencia', por: 'clave de emergencia' });
  const token = await crearSesion(db, { correo, nombre, via: 'clave' });
  return { token, perfil: perfil({ correo, nombre, via: 'clave', rol: 'principal', secciones: IDS.slice(), usuarios: true }) };
}

// ---------------------------------------------------------------- Sesión de cada pedido
// auto: pedido automático del panel (se actualiza solo); no cuenta como uso.
async function leerSesion(db, req, { auto = false } = {}) {
  const token = leerCookie(req);
  if (!token) return { error: 'Inicia sesión.' };
  const ref = db.doc(`sesiones/${hash(token)}`);
  const s = await ref.get();
  if (!s.exists) return { error: 'Inicia sesión.' };
  const ses = s.data();
  const ahora = Date.now();
  if (ms(ses.ultimoUso) + INACTIVIDAD < ahora) {
    await ref.delete().catch(() => {});
    return { error: 'Tu sesión se cerró porque pasaron 3 horas sin uso.', expirada: true };
  }
  // Clave de emergencia: siempre principal. Google: se leen los permisos de ahora (un cambio vale al instante).
  const p = ses.via === 'clave'
    ? { rol: 'principal', secciones: IDS.slice(), usuarios: true }
    : permisos(ses.correo, await leerUsuario(db, ses.correo));
  if (!p) { await ref.delete().catch(() => {}); return { error: 'Ya no tienes acceso al panel.' }; }
  if (!auto && ms(ses.ultimoUso) < ahora - MIN) await ref.update({ ultimoUso: ts(ahora) }).catch(() => {});
  return { actor: { correo: ses.correo, nombre: ses.nombre, via: ses.via, ...p }, ref };
}

async function salir(db, req) {
  const token = leerCookie(req);
  if (token) await db.doc(`sesiones/${hash(token)}`).delete().catch(() => {});
}

const puede = (actor, seccion) => seccion === null || (seccion === 'usuarios' ? !!actor.usuarios : actor.secciones.includes(seccion));
// Lo que se anota en el registro como "quién lo hizo".
const quien = (actor) => (actor.via === 'clave' ? 'clave de emergencia' : actor.correo);

// Qué sección del panel necesita cada pedido. null = cualquiera con sesión.
const VISTAS = {
  citas: 'citas', captura: 'citas', consultorio: 'cons', servicios: 'serv', whatsapp: 'wa', 'bandeja-config': 'wa',
  bandeja: 'msj', chat: 'msj', media: 'msj', pacientes: 'pac', paciente: 'pac', registro: 'pac', exportar: 'pac',
  'desde-cero': 'delicadas', usuarios: 'usuarios', yo: null,
};
const ACCIONES = {
  bloquear: 'dias', feriado: 'dias', quitar: 'dias', calendario: 'dias',
  archivar: 'citas', avisada: 'citas', asistira: 'citas', recuperar: 'citas', confirmar: 'citas', cancelar: 'citas', reintentar: 'citas', pago: 'citas',
  corto: 'serv', catalogo: 'serv', indicaciones: 'serv', whatsapp: 'wa', consultorio: 'cons', usuarios: 'usuarios',
};
function seccionDe(metodo, query, body) {
  if (metodo === 'GET') {
    if (!query.vista) return 'dias';
    return Object.prototype.hasOwnProperty.call(VISTAS, query.vista) ? VISTAS[query.vista] : 'x';
  }
  if (body.accion === 'bandeja') return body.op === 'config' ? 'wa' : 'msj';
  if (body.accion === 'paciente') return ['borrar', 'desde-cero'].includes(body.op) ? 'delicadas' : 'pac';
  return ACCIONES[body.accion] || 'x';
}
const nombreSeccion = (id) => (id === 'usuarios' ? 'Usuarios' : (SECCIONES.find((s) => s.id === id) || {}).nombre || 'esta sección');

// Acciones delicadas: volver a entrar con Google (hace menos de 5 min) o escribir otra vez la clave de emergencia.
async function reconfirmado(actor, body) {
  if (actor.via === 'clave') {
    const esperada = process.env.ADMIN_CLAVE || '';
    return !!(esperada && body.reconfirmarClave && igualSeguro(esperada, body.reconfirmarClave));
  }
  if (!body.reconfirmar || typeof body.reconfirmar !== 'string') return false;
  try {
    const t = await ext.verificar(body.reconfirmar);
    return normCorreo(t.email) === actor.correo && Number(t.auth_time) * 1000 > Date.now() - RECONFIRMAR;
  } catch (e) { return false; }
}

// ---------------------------------------------------------------- Registro
function anotar(db, datos) {
  return db.collection('registro').add({ ...datos, en: admin.firestore.FieldValue.serverTimestamp() });
}

// ---------------------------------------------------------------- Pestaña Usuarios
const textoAcceso = (u) => (u.rol === 'admin' ? 'Todo el panel' : u.acceso === 'completo' ? 'Acceso completo'
  : (u.secciones || []).map(nombreSeccion).join(', ') || 'Ninguna sección');

async function listar(db, actor) {
  const snap = await db.collection('usuarios').get();
  const principal = correoPrincipal();
  const lista = [];
  let p = null;
  snap.forEach((d) => {
    const u = d.data();
    if (d.id === principal) { p = u; return; }
    if (!['admin', 'asistente'].includes(u.rol)) return;
    lista.push({
      correo: d.id, nombre: u.nombre || d.id, rol: u.rol, rolTexto: ROLES[u.rol], acceso: u.acceso || 'completo', secciones: u.secciones || [],
      resumen: textoAcceso(u), ultimoIngreso: ms(u.ultimoIngreso) || null,
      editable: actor.rol === 'principal' || (actor.rol === 'admin' && u.rol === 'asistente'),
    });
  });
  lista.sort((a, b) => (a.rol === b.rol ? a.nombre.localeCompare(b.nombre) : a.rol === 'admin' ? -1 : 1));
  return {
    principal: principal ? { correo: principal, nombre: (p && p.nombre) || 'Administrador principal', ultimoIngreso: p ? ms(p.ultimoIngreso) || null : null } : null,
    usuarios: lista, secciones: SECCIONES, puedeAdmins: actor.rol === 'principal', inactividadMin: INACTIVIDAD / MIN,
  };
}

// ¿actor puede crear, cambiar o quitar a alguien con este rol (antes y después)?
function autorizado(actor, correo, ...roles) {
  if (correo === correoPrincipal()) return 'Nadie puede cambiar ni quitar al administrador principal.';
  if (correo === actor.correo) return 'No puedes cambiar tu propio acceso.';
  if (actor.rol === 'principal') return null;
  if (actor.rol === 'admin' && roles.every((r) => !r || r === 'asistente')) return null;
  return actor.rol === 'admin' ? 'Solo el administrador principal agrega, cambia o quita administradores.' : 'No tienes permiso para manejar usuarios.';
}

async function guardar(db, actor, d) {
  d = d || {};
  const correo = normCorreo(d.correo);
  const nombre = String(d.nombre || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!nombre) return { error: 'Escribe su nombre.' };
  if (!correoValido(correo)) return { error: 'Escribe un correo válido (el de su cuenta de Google).' };
  const rol = d.rol === 'admin' ? 'admin' : 'asistente';
  const acceso = rol === 'admin' || d.acceso === 'completo' ? 'completo' : 'secciones';
  const secciones = acceso === 'secciones' ? IDS.filter((s) => Array.isArray(d.secciones) && d.secciones.includes(s)) : [];
  if (acceso === 'secciones' && !secciones.length) return { error: 'Elige al menos una sección o dale acceso completo.' };
  const ref = db.doc(`usuarios/${correo}`);
  const s = await ref.get();
  const antes = s.exists && ['admin', 'asistente'].includes(s.data().rol) ? s.data() : null;
  const no = autorizado(actor, correo, rol, antes && antes.rol);
  if (no) return { error: no, status: 403 };
  if (d.nuevo && antes) return { error: `${correo} ya está en la lista. Usa "Editar permisos".` };
  if (!d.nuevo && !antes) return { error: 'Esta persona ya no está en la lista.' };
  if (d.nuevo) {
    const total = await db.collection('usuarios').get();
    if (total.size >= MAX_USUARIOS) return { error: `Máximo ${MAX_USUARIOS} personas.` };
  }
  const nuevo = { nombre, correo, rol, acceso, secciones };
  await ref.set({ ...nuevo, actualizadoEn: ts(Date.now()), actualizadoPor: quien(actor),
    ...(d.nuevo ? { creadoEn: ts(Date.now()), creadoPor: quien(actor) } : {}) }, { merge: true });
  const detalle = d.nuevo ? `Agregada como ${ROLES[rol]} · ${textoAcceso(nuevo)}`
    : antes.rol !== rol ? `Ahora es ${ROLES[rol]} · ${textoAcceso(nuevo)}` : `Permisos: ${textoAcceso(nuevo)}`;
  await anotar(db, { tipo: 'acceso', nombre, documento: correo, detalle, por: quien(actor) });
  return { ok: true };
}

async function quitar(db, actor, correoDado) {
  const correo = normCorreo(correoDado);
  const ref = db.doc(`usuarios/${correo}`);
  const s = correo ? await ref.get() : null;
  if (correo === correoPrincipal()) return { error: 'Nadie puede quitar al administrador principal.', status: 403 };
  if (!s || !s.exists) return { ok: true };
  const u = s.data();
  const no = autorizado(actor, correo, u.rol);
  if (no) return { error: no, status: 403 };
  await ref.delete();
  const ses = await db.collection('sesiones').where('correo', '==', correo).get();
  await Promise.all(ses.docs.map((x) => x.ref.delete()));
  await anotar(db, { tipo: 'acceso', nombre: u.nombre || correo, documento: correo, detalle: 'Se le quitó el acceso', por: quien(actor) });
  return { ok: true };
}

module.exports = {
  SECCIONES, IDS, INACTIVIDAD, COOKIE, ext, correoPrincipal, configPublica, cookieSesion, cookieBorrar, leerCookie,
  entrarGoogle, entrarClave, leerSesion, salir, puede, quien, seccionDe, nombreSeccion, reconfirmado, perfil, permisos,
  listar, guardar, quitar,
};
