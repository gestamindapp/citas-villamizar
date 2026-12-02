// Validación de los datos de la paciente. Funciones puras.
const crypto = require('crypto');

const TIPOS = {
  DNI: { nombre: 'DNI', patron: /^\d{8}$/, error: 'El DNI debe tener 8 números.' },
  CE: { nombre: 'Carné de extranjería', patron: /^[A-Z0-9]{8,12}$/, error: 'El carné de extranjería debe tener entre 8 y 12 caracteres.' },
  PAS: { nombre: 'Pasaporte', patron: /^[A-Z0-9]{6,12}$/, error: 'El pasaporte debe tener entre 6 y 12 caracteres.' },
};

const limpiarDoc = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const limpiarCel = (v) => String(v || '').replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, '');
const nombrePropio = (v) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, 60)
  .toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

// Documento → { tipoDoc, numDoc, clave } o { error }
function documento(tipo, numero) {
  const t = TIPOS[tipo] ? tipo : 'DNI';
  const num = limpiarDoc(numero);
  if (!TIPOS[t].patron.test(num)) return { error: TIPOS[t].error };
  return { tipoDoc: t, numDoc: num, clave: `${t}-${num}` };
}

// 'AAAA-MM-DD' real, edad entre 10 y 100 años.
function fechaNacimiento(v, hoy) {
  const s = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { error: 'Revisa tu fecha de nacimiento.' };
  const d = new Date(s + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== s) return { error: 'Esa fecha de nacimiento no existe. Revísala.' };
  const edad = edadEn(s, hoy);
  if (edad < 10 || edad > 100) return { error: 'Revisa el año de tu fecha de nacimiento.' };
  return { valor: s };
}

function edadEn(nac, fecha) {
  const [y, m, d] = nac.split('-').map(Number);
  const [Y, M, D] = fecha.split('-').map(Number);
  return Y - y - (M < m || (M === m && D < d) ? 1 : 0);
}

function celular(v) {
  const c = limpiarCel(v);
  if (!/^9\d{8}$/.test(c)) return { error: 'El celular debe tener 9 números y empezar con 9.' };
  return { valor: c };
}

function correo(v) {
  const c = String(v || '').trim().toLowerCase().slice(0, 100);
  if (c && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c)) return { error: 'Revisa tu correo (o déjalo vacío).' };
  return { valor: c || null };
}

// Código corto para ubicar la cita: VZ-XXXX (sin letras que se confundan).
const LETRAS = 'ACDEFGHJKMNPQRTUVWXY34679';
const codigoCita = () => 'VZ-' + Array.from(crypto.randomBytes(4), (b) => LETRAS[b % LETRAS.length]).join('');
const token = () => crypto.randomBytes(18).toString('base64url');

// Fecha de nacimiento equivocada: tras 5 intentos el documento se bloquea 15 minutos (evita adivinar datos ajenos).
const MAX_INTENTOS = 5;
const ESPERA_MS = 15 * 60000;
async function registrarIntentoFallido(ref) {
  const snap = await ref.get();
  if (!snap.exists) return;
  const n = ((snap.data().intentos || {}).n || 0) + 1;
  await ref.update({ intentos: n >= MAX_INTENTOS ? { n: 0, hasta: Date.now() + ESPERA_MS } : { n, hasta: 0 } });
}

module.exports = { registrarIntentoFallido, TIPOS, documento, fechaNacimiento, edadEn, celular, correo, nombrePropio, codigoCita, token };
