// Datos del consultorio que se editan desde el panel (pestaña "Consultorio").
// Se guardan en config/consultorio; si falta algún campo se usa el valor de aquí.
const PREDETERMINADO = {
  nombre: 'Dr. Daniel Villamizar Hernández',
  subtitulo: 'Ginecología, obstetricia y medicina fetal',
  logo: null,                 // imagen pequeña (data:image/…), se sube desde el panel
  direccion: '',
  referencia: '',
  mapsUrl: '',
  whatsapp: '970472115',
  textoGeneral: 'Llega 15 minutos antes y trae tu DNI.',
  plazoConfirmarHoras: 2,     // horas de atención para confirmar una cita pendiente
  maxPendientesPorDoc: 2,     // citas pendientes a la vez por paciente
};

async function leerConsultorio(db, tx) {
  const ref = db.doc('config/consultorio');
  const snap = await (tx ? tx.get(ref) : ref.get());
  return { ...PREDETERMINADO, ...(snap.exists ? snap.data() : {}) };
}

// Limpia lo que llega del panel. Devuelve { datos } o { error }.
function validarConsultorio(b) {
  const txt = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  const datos = {
    nombre: txt(b.nombre, 80),
    subtitulo: txt(b.subtitulo, 100),
    direccion: txt(b.direccion, 150),
    referencia: txt(b.referencia, 150),
    mapsUrl: txt(b.mapsUrl, 300),
    whatsapp: txt(b.whatsapp, 20).replace(/\D/g, ''),
    textoGeneral: txt(b.textoGeneral, 300),
    plazoConfirmarHoras: Number(b.plazoConfirmarHoras),
    maxPendientesPorDoc: Number(b.maxPendientesPorDoc),
  };
  if (!datos.nombre) return { error: 'Escribe el nombre del consultorio.' };
  if (!/^9\d{8}$/.test(datos.whatsapp)) return { error: 'El WhatsApp debe tener 9 dígitos y empezar con 9.' };
  if (datos.mapsUrl && !/^https:\/\//.test(datos.mapsUrl)) return { error: 'El enlace de Google Maps debe empezar con https://' };
  if (![1, 2, 3, 4, 6, 12, 24].includes(datos.plazoConfirmarHoras)) return { error: 'Plazo para confirmar no válido.' };
  if (![1, 2, 3].includes(datos.maxPendientesPorDoc)) return { error: 'Máximo de pendientes no válido.' };
  if (b.logo !== undefined) {
    if (b.logo === null) datos.logo = null;
    else if (typeof b.logo === 'string' && /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(b.logo) && b.logo.length < 300000) datos.logo = b.logo;
    else return { error: 'El logo no es válido o pesa demasiado.' };
  }
  return { datos };
}

// Lo que ve la paciente (sin las reglas internas).
const publico = (c) => ({
  nombre: c.nombre, subtitulo: c.subtitulo, logo: c.logo, direccion: c.direccion,
  referencia: c.referencia, mapsUrl: c.mapsUrl, whatsapp: c.whatsapp, textoGeneral: c.textoGeneral,
});

module.exports = { PREDETERMINADO, leerConsultorio, validarConsultorio, publico };
