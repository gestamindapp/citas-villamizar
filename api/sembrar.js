// GET /api/sembrar?token=TU_PALABRA — carga la configuración inicial en Firestore.
// Solo funciona si existe la variable SEED_TOKEN en Vercel y el token coincide.
// Bórrala de Vercel después de sembrar y este enlace queda desactivado.
// Si ya se sembró antes, no sobrescribe nada salvo que agregues &forzar=1.
const { admin, getDb } = require('./_lib/firebase');
const servicios = require('../data/servicios.json');

const CENTRO = {
  nombre: 'Consultorio Dr. Daniel Villamizar Hernández',
  zonaHoraria: 'America/Lima',
  moneda: 'PEN',
  pasoAgendaMin: 15,          // cada cuánto se ofrecen horarios (8:00, 8:15, 8:30…)
  anticipacionMinHoras: 2,    // no se puede reservar con menos de 2 h
  ventanaReservaDias: 60,     // se puede reservar hasta 60 días adelante
  margenEntreCitasMin: 0,     // en Acuity era 0
};

const PROFESIONAL = {
  nombre: 'Dr. Daniel Villamizar Hernández',
  especialidad: 'Ginecología y Obstetricia · Medicina Fetal',
  color: '#0f5f57',
  activo: true,
  horario: null,              // se define en el Módulo 1
  servicios: servicios.map((s) => s.id),
  googleCalendarId: null,     // se conecta en el Módulo 4
  orden: 1,
};

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const esperado = process.env.SEED_TOKEN;
  if (!esperado) return res.status(403).json({ ok: false, error: 'Sembrado desactivado (no hay SEED_TOKEN).' });
  if (req.query.token !== esperado) return res.status(403).json({ ok: false, error: 'Token incorrecto.' });

  try {
    const db = getDb();
    const ref = db.doc('config/centro');
    if ((await ref.get()).exists && req.query.forzar !== '1') {
      return res.status(409).json({ ok: false, error: 'Ya estaba sembrado. Usa &forzar=1 solo si quieres reponer los valores iniciales.' });
    }

    const ahora = admin.firestore.FieldValue.serverTimestamp();
    const lote = db.batch();
    lote.set(ref, { ...CENTRO, actualizadoEn: ahora });
    lote.set(db.doc('profesionales/dr-villamizar'), { ...PROFESIONAL, actualizadoEn: ahora });
    for (const s of servicios) {
      const { id, ...datos } = s;
      lote.set(db.doc(`servicios/${id}`), { ...datos, activo: true, profesionales: ['dr-villamizar'], indicaciones: '', actualizadoEn: ahora });
    }
    await lote.commit();

    res.status(200).json({ ok: true, servicios: servicios.length, profesionales: 1, mensaje: 'Listo. Ahora borra SEED_TOKEN en Vercel.' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
