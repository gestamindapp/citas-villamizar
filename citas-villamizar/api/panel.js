// /api/panel — gestión de días bloqueados (feriados, vacaciones). Protegido con la clave ADMIN_CLAVE de Vercel.
// GET  ?mes=AAAA-MM                 → feriados del mes (con su estado) + bloqueos vigentes
// POST {accion:'bloquear', desde, hasta, motivo}
// POST {accion:'feriado', fecha, cerrado:true|false}
// POST {accion:'quitar', id}
// Provisional hasta el Módulo 3 (inicio de sesión del personal).
const crypto = require('crypto');
const { admin, getDb } = require('./_lib/firebase');
const agenda = require('./_lib/agenda');
const { feriadosDelMes, feriadosDelAnio } = require('./_lib/feriados');

function claveValida(req) {
  const esperada = process.env.ADMIN_CLAVE || '';
  const dada = String(req.headers['x-clave'] || '');
  if (!esperada || !dada) return false;
  const a = crypto.createHash('sha256').update(esperada).digest();
  const b = crypto.createHash('sha256').update(dada).digest();
  return crypto.timingSafeEqual(a, b);
}

const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);
const DIA_MS = 86400000;
// Un bloqueo de días completos: desde las 00:00 del primer día hasta las 00:00 del día siguiente al último (hora de Lima).
const rango = (desde, hasta) => ({ inicio: ts(agenda.instante(desde, 0)), fin: ts(agenda.instante(agenda.sumarDias(hasta, 1), 0)) });

function aVista(id, b) {
  const desde = agenda.fechaLima(b.inicio.toMillis());
  const hasta = agenda.fechaLima(b.fin.toMillis() - 1);
  return { id, desde, hasta, motivo: b.motivo || '', tipo: b.tipo || 'manual' };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.ADMIN_CLAVE) return res.status(403).json({ ok: false, error: 'Panel desactivado: falta ADMIN_CLAVE en Vercel.' });
  if (!claveValida(req)) return res.status(401).json({ ok: false, error: 'Clave incorrecta.' });

  const db = getDb();
  const bloqueos = db.collection('bloqueos');

  try {
    if (req.method === 'GET') {
      const hoy = agenda.fechaLima(Date.now());
      const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : hoy.slice(0, 7);
      const snap = await bloqueos.where('fin', '>', ts(agenda.instante(hoy, 0))).get();
      const vigentes = snap.docs.map((d) => aVista(d.id, d.data())).sort((a, b) => a.desde.localeCompare(b.desde));
      const feriados = feriadosDelMes(mes).map((f) => ({
        ...f,
        dia: agenda.diaSemana(f.fecha),
        pasado: f.fecha < hoy,
        cerrado: snap.docs.some((d) => d.id === `feriado-${f.fecha}`),
        // Si ya está dentro de otro bloqueo (p. ej. vacaciones), se indica y no hace falta tocarlo.
        cubiertoPor: (vigentes.find((b) => b.tipo !== 'feriado' && b.desde <= f.fecha && b.hasta >= f.fecha) || {}).motivo || null,
      }));
      return res.status(200).json({ ok: true, mes, hoy, feriados, bloqueos: vigentes });
    }

    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método no permitido.' });
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const ahora = admin.firestore.FieldValue.serverTimestamp();

    if (body.accion === 'bloquear') {
      const { desde, hasta } = body;
      const motivo = String(body.motivo || '').trim().slice(0, 80);
      if (!agenda.esFecha(desde) || !agenda.esFecha(hasta) || hasta < desde) return res.status(400).json({ ok: false, error: 'Revisa las fechas: "hasta" no puede ser antes de "desde".' });
      if ((Date.parse(hasta) - Date.parse(desde)) / DIA_MS > 120) return res.status(400).json({ ok: false, error: 'Máximo 120 días por bloqueo.' });
      const ref = await bloqueos.add({ profesionalId: null, ...rango(desde, hasta), motivo: motivo || 'No disponible', tipo: 'manual', creadoEn: ahora });
      return res.status(200).json({ ok: true, id: ref.id });
    }

    if (body.accion === 'feriado') {
      const f = agenda.esFecha(body.fecha) && feriadosDelAnio(Number(body.fecha.slice(0, 4))).find((x) => x.fecha === body.fecha);
      if (!f) return res.status(400).json({ ok: false, error: 'Esa fecha no es un feriado nacional.' });
      const ref = bloqueos.doc(`feriado-${f.fecha}`);
      if (body.cerrado) await ref.set({ profesionalId: null, ...rango(f.fecha, f.fecha), motivo: `Feriado: ${f.nombre}`, tipo: 'feriado', creadoEn: ahora });
      else await ref.delete();
      return res.status(200).json({ ok: true });
    }

    if (body.accion === 'quitar') {
      if (!body.id || typeof body.id !== 'string') return res.status(400).json({ ok: false, error: 'Falta el bloqueo.' });
      await bloqueos.doc(body.id).delete();
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ ok: false, error: 'Acción no reconocida.' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
