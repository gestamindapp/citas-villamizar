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
  plazoConfirmarHoras: 2,     // horas (de reloj, desde la reserva) para subir el abono
  maxPendientesPorDoc: 2,     // citas pendientes a la vez por paciente
  reservaDias: 90,            // hasta cuántos días adelante se puede reservar
  // Pagos (Yape / Plin)
  qrPago: null,               // imagen del QR (data:image/…), se cambia desde el panel; sin ella se usa /img/pago/qr.jpg
  pagoNombre: 'Daniel Villamizar Hernandez', // nombre que aparece al pagar
  pagoCelular: '',            // número para Yape/Plin (opcional): se muestra para pagar sin escanear
  abonoPorcentaje: 30,        // % del precio total
  abonoMinimo: 30,            // S/ mínimo de abono
  politicaCancelacion: 'Con 24 horas o más de anticipación: tu abono se guarda para tu nueva cita. Con menos de 24 horas o si no asistes: el abono no se devuelve. Si el consultorio cambia tu cita, te devolvemos todo.',
  correoAvisos: 'ginecologodanielvillamizar@gmail.com', // a dónde llegan los avisos de citas confirmadas
  // Recordatorios a la paciente (editables en el panel). WhatsApp se usa cuando esté conectado.
  recordatorios: [
    { id: 'r24', activo: true, horas: 24, correo: true, whatsapp: true, botones: true },
    { id: 'r12', activo: true, horas: 12, correo: true, whatsapp: true, botones: false },
  ],
  silencio: { desde: 22, hasta: 6 }, // no enviar entre las 22:00 y las 06:00
  // Si la paciente no confirma su asistencia hasta estas horas antes, la hora se libera (0 = no liberar).
  // Solo en citas pagadas después de activarlo (cita.reglaLimite) y si le llegó un WhatsApp con la hora límite.
  liberarHoras: 8,
  // Frase que se agrega a la regla de cancelación cuando la liberación está activa ([horas] = horas antes).
  textoConfirmarAsistencia: 'Te pediremos *confirmar tu asistencia* por WhatsApp. Si no confirmas hasta [horas] horas antes de tu cita, tu hora se liberará y el abono no se devuelve.',
  // Mensaje del botón "Enviar por WhatsApp" de Panel › Servicios ([servicio] = nombre). El enlace va al final.
  textoEnlaceServicio: 'Hola. Aquí puedes reservar tu *[servicio]*: elige el día y la hora que te acomoden.',
  // WhatsApp al doctor cuando una paciente cancela o cuando se libera una hora (sale del número de avisos).
  avisoDoctor: { celular: '970472115', cancelaciones: true, liberadas: true },
  reprogramarHastaHoras: 12,  // la paciente puede cambiar su cita (una vez) hasta estas horas antes
  whatsappActivo: false,      // avisos por WhatsApp (se activa en el panel cuando Meta aprueba los mensajes)
};
const DIAS_RESERVA = [30, 60, 90, 120, 180];
const HORAS_RECORDATORIO = [1, 2, 3, 4, 6, 8, 12, 18, 24, 36, 48, 72];

const QR_PREDETERMINADO = '/img/pago/qr.jpg';

// Abono en soles enteros: % del precio total, con un mínimo, y nunca más que el precio.
function calcularAbono(precio, c) {
  const pct = Number(c.abonoPorcentaje) || 0;
  const min = Number(c.abonoMinimo) || 0;
  if (precio == null) return min || null;
  return Math.min(precio, Math.max(min, Math.round((precio * pct) / 100)));
}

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
    textoGeneral: String(b.textoGeneral == null ? '' : b.textoGeneral).replace(/\r\n?/g, '\n').trim().slice(0, 600),
    plazoConfirmarHoras: Number(b.plazoConfirmarHoras),
    maxPendientesPorDoc: Number(b.maxPendientesPorDoc),
    pagoNombre: txt(b.pagoNombre, 80),
    pagoCelular: txt(b.pagoCelular, 20).replace(/\D/g, ''),
    abonoPorcentaje: Number(b.abonoPorcentaje),
    abonoMinimo: Number(b.abonoMinimo),
    politicaCancelacion: String(b.politicaCancelacion == null ? '' : b.politicaCancelacion).replace(/\r\n?/g, '\n').trim().slice(0, 800),
    correoAvisos: txt(b.correoAvisos, 100).toLowerCase(),
  };
  if (!datos.nombre) return { error: 'Escribe el nombre del consultorio.' };
  if (!/^9\d{8}$/.test(datos.whatsapp)) return { error: 'El WhatsApp debe tener 9 dígitos y empezar con 9.' };
  if (datos.mapsUrl && !/^https:\/\//.test(datos.mapsUrl)) return { error: 'El enlace de Google Maps debe empezar con https://' };
  if (![1, 2, 3, 4, 6, 12, 24].includes(datos.plazoConfirmarHoras)) return { error: 'Plazo para pagar el abono no válido.' };
  if (![1, 2, 3].includes(datos.maxPendientesPorDoc)) return { error: 'Máximo de pendientes no válido.' };
  if (!datos.pagoNombre) return { error: 'Escribe el nombre que aparece al pagar con Yape o Plin.' };
  if (datos.pagoCelular && !/^9\d{8}$/.test(datos.pagoCelular)) return { error: 'El número de Yape/Plin debe tener 9 dígitos y empezar con 9 (o déjalo vacío).' };
  if (!Number.isInteger(datos.abonoPorcentaje) || datos.abonoPorcentaje < 0 || datos.abonoPorcentaje > 100) return { error: 'El % del abono debe ser un número entre 0 y 100.' };
  if (!Number.isInteger(datos.abonoMinimo) || datos.abonoMinimo < 0 || datos.abonoMinimo > 1000) return { error: 'El abono mínimo debe ser un número de soles entre 0 y 1000.' };
  if (!datos.politicaCancelacion) return { error: 'Escribe la regla de cancelación.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(datos.correoAvisos)) return { error: 'Revisa el correo donde llegan los avisos.' };
  // Recordatorios
  if (b.recordatorios !== undefined) {
    if (!Array.isArray(b.recordatorios) || b.recordatorios.length > 4) return { error: 'Máximo 4 recordatorios.' };
    const lista = [];
    for (const r of b.recordatorios) {
      const horas = Number(r && r.horas);
      if (!HORAS_RECORDATORIO.includes(horas)) return { error: 'Elige las horas de cada recordatorio de la lista.' };
      if (lista.some((x) => x.horas === horas)) return { error: `Hay dos recordatorios de ${horas} horas.` };
      const id = `r${horas}`; // cada recordatorio se identifica por sus horas
      lista.push({ id, activo: r.activo !== false, horas, correo: !!r.correo, whatsapp: !!r.whatsapp, botones: !!r.botones });
    }
    lista.sort((a, z) => z.horas - a.horas);
    datos.recordatorios = lista;
  }
  if (b.silencio !== undefined) {
    const desde = Number(b.silencio && b.silencio.desde), hasta = Number(b.silencio && b.silencio.hasta);
    if (![19, 20, 21, 22, 23].includes(desde) || ![5, 6, 7, 8].includes(hasta)) return { error: 'Revisa el horario de silencio.' };
    datos.silencio = { desde, hasta };
  }
  if (b.reprogramarHastaHoras !== undefined) {
    const h = Number(b.reprogramarHastaHoras);
    if (![6, 12, 24, 48].includes(h)) return { error: 'Elige hasta cuántas horas antes se puede reprogramar.' };
    datos.reprogramarHastaHoras = h;
  }
  if (b.reservaDias !== undefined) {
    const n = Number(b.reservaDias);
    if (!DIAS_RESERVA.includes(n)) return { error: 'Elige hasta cuántos días adelante se puede reservar.' };
    datos.reservaDias = n;
  }
  if (b.liberarHoras !== undefined) {
    const h = Number(b.liberarHoras);
    if (![0, 6, 8, 12].includes(h)) return { error: 'Elige hasta cuántas horas antes debe confirmar la paciente.' };
    datos.liberarHoras = h;
  }
  if (b.textoConfirmarAsistencia !== undefined) {
    datos.textoConfirmarAsistencia = String(b.textoConfirmarAsistencia || '').replace(/\r\n?/g, '\n').trim().slice(0, 400);
    if (!datos.textoConfirmarAsistencia) return { error: 'Escribe la frase sobre confirmar la asistencia.' };
  }
  if (b.textoEnlaceServicio !== undefined) {
    datos.textoEnlaceServicio = String(b.textoEnlaceServicio || '').replace(/\r\n?/g, '\n').trim().slice(0, 300);
    if (!datos.textoEnlaceServicio) return { error: 'Escribe el mensaje para enviar el enlace de un servicio.' };
  }
  if (b.avisoDoctor !== undefined) {
    const a = b.avisoDoctor || {};
    const celular = txt(a.celular, 20).replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, '');
    if (celular && !/^9\d{8}$/.test(celular)) return { error: 'El celular para tus avisos debe tener 9 dígitos y empezar con 9.' };
    datos.avisoDoctor = { celular, cancelaciones: !!a.cancelaciones, liberadas: !!a.liberadas };
  }
  if (b.whatsappActivo !== undefined) datos.whatsappActivo = b.whatsappActivo === true;
  if (b.qrPago !== undefined) {
    if (b.qrPago === null) datos.qrPago = null;
    else if (typeof b.qrPago === 'string' && /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(b.qrPago) && b.qrPago.length < 450000) datos.qrPago = b.qrPago;
    else return { error: 'El QR no es válido o pesa demasiado.' };
  }
  // Versión cuadrada en JPG del logo, para la vista previa de los enlaces en WhatsApp (la arma el panel).
  if (b.logoVista !== undefined) {
    if (b.logoVista === null) datos.logoVista = null;
    else if (typeof b.logoVista === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.logoVista) && b.logoVista.length < 200000) datos.logoVista = b.logoVista;
    else return { error: 'No se pudo preparar el logo para los enlaces.' };
  }
  if (b.logo !== undefined) {
    if (b.logo === null) { datos.logo = null; datos.logoVista = null; }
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

// Regla de cancelación + la de confirmar asistencia (si está activa). La acepta la paciente antes de pagar.
const liberarActivo = (c) => Number(c.liberarHoras) > 0 && !!c.whatsappActivo;
const politicaCompleta = (c) => c.politicaCancelacion + (liberarActivo(c)
  ? '\n\n' + String(c.textoConfirmarAsistencia || '').replace(/\[horas\]/gi, String(Number(c.liberarHoras)))
  : '');

// Lo que ve la paciente para pagar.
const pagoPublico = (c) => ({
  qr: c.qrPago || QR_PREDETERMINADO, nombre: c.pagoNombre, celular: c.pagoCelular || '',
  politica: politicaCompleta(c), porcentaje: c.abonoPorcentaje,
});

module.exports = { liberarActivo, politicaCompleta, HORAS_RECORDATORIO, PREDETERMINADO, leerConsultorio, validarConsultorio, publico, pagoPublico, calcularAbono };
