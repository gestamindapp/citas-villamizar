// Conexión a Firebase desde el servidor (Vercel).
// La clave de la cuenta de servicio vive SOLO en la variable de entorno
// FIREBASE_SERVICE_ACCOUNT de Vercel: nunca en el código ni en GitHub.
const admin = require('firebase-admin');

function leerCredenciales() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('Falta la variable FIREBASE_SERVICE_ACCOUNT en Vercel.');
  // Acepta el JSON pegado tal cual o codificado en base64.
  const texto = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  try {
    return JSON.parse(texto);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT no es un JSON válido. Pega el contenido completo del archivo de clave.');
  }
}

function getDb() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(leerCredenciales()) });
  }
  return admin.firestore();
}

module.exports = { admin, getDb, leerCredenciales };
