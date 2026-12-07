// GET /api/salud — comprueba que Vercel llega a Firebase y qué hay cargado.
// No devuelve datos de pacientes.
const { getDb } = require('./_lib/firebase');
const { leerConsultorio } = require('./_lib/consultorio');
const cal = require('./_lib/calendario');
const correo = require('./_lib/correo');
const lector = require('./_lib/lector');
const wa = require('./_lib/whatsapp');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const db = getDb();
    const [centro, servicios, profesionales, consultorio] = await Promise.all([
      db.doc('config/centro').get(),
      db.collection('servicios').count().get(),
      db.collection('profesionales').count().get(),
      leerConsultorio(db),
    ]);
    const calId = cal.calendarioId(consultorio.correoAvisos);
    const [calendario, gmail, ocr, whatsapp, waSuscrita, waDiag] = await Promise.all([cal.probar(calId), correo.probar(), lector.probar(), wa.probar(), wa.configurado() ? wa.suscrita() : null, db.doc('tareas/whatsapp').get()]);
    const ultimo = waDiag.exists ? waDiag.data().ultimoMensaje : null;
    res.status(200).json({
      ok: true,
      firebase: 'conectado',
      sembrado: centro.exists,
      centro: centro.exists ? centro.data().nombre : null,
      servicios: servicios.data().count,
      profesionales: profesionales.data().count,
      correo: gmail.ok ? 'configurado' : gmail.error,
      lector: ocr.ok ? 'conectado' : ocr.error,
      ...(ocr.ok ? {} : { lectorDetalle: ocr.detalle }),
      calendario: calendario.ok ? 'conectado' : calendario.error,
      calendarioId: calId,
      ...(calendario.ok ? {} : { compartirCon: calendario.cuentaServicio }),
      whatsapp: whatsapp.ok ? (consultorio.whatsappActivo ? 'activo' : 'conectado') : whatsapp.error,
      ...(whatsapp.ok ? { whatsappNumero: whatsapp.numero, whatsappRespuestas: waSuscrita === null ? 'no se pudo revisar' : waSuscrita ? 'conectadas' : 'cuenta sin suscribir a la app' } : {}),
      whatsappUltimoMensaje: ultimo ? { en: ultimo.en.toDate().toISOString(), error: ultimo.error || null, campos: ultimo.campos || null } : null,
      hora: new Date().toISOString(),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
