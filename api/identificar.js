// POST /api/identificar  { tipoDoc, numDoc, fechaNacimiento }
// ¿La paciente ya está registrada? Solo responde "sí" si coinciden el documento Y la fecha de nacimiento,
// para que nadie vea datos ajenos con solo un DNI. Tras 5 intentos fallidos, ese documento se bloquea 15 minutos.
const { admin, getDb } = require('./_lib/firebase');
const agenda = require('./_lib/agenda');
const pac = require('./_lib/paciente');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método no permitido.' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const doc = pac.documento(b.tipoDoc, b.numDoc);
    if (doc.error) return res.status(400).json({ ok: false, error: doc.error });
    const nac = pac.fechaNacimiento(b.fechaNacimiento, agenda.fechaLima(Date.now()));
    if (nac.error) return res.status(400).json({ ok: false, error: nac.error });

    const ref = getDb().doc(`pacientes/${doc.clave}`);
    const snap = await ref.get();
    if (!snap.exists) return res.status(200).json({ ok: true, registrada: false });

    const p = snap.data();
    const ahora = Date.now();
    const int = p.intentos || { n: 0, hasta: 0 };
    if (int.hasta > ahora) {
      return res.status(429).json({ ok: false, error: 'Demasiados intentos con este documento. Espera 15 minutos o escríbenos por WhatsApp.' });
    }
    if (p.fechaNacimiento !== nac.valor) {
      await pac.registrarIntentoFallido(ref);
      return res.status(200).json({ ok: true, registrada: false, noCoincide: true });
    }
    if (int.n) await ref.update({ intentos: admin.firestore.FieldValue.delete() });
    res.status(200).json({
      ok: true,
      registrada: true,
      nombre: String(p.nombres || '').split(' ').slice(0, 2).join(' '),
      celularFin: String(p.celular || '').slice(-3),
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
