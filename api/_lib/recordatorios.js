// Recordatorios por correo: 24 h antes (con "Confirmo" / "Necesito cancelar") y 12 h antes.
// Lo corre /api/cita?tarea=recordatorios cada hora (GitHub Actions) y una vez al día (Vercel), como respaldo.
// Cada recordatorio se envía una sola vez (cita.recordatorios.correo24 / correo12).
const { admin } = require('./firebase');
const agenda = require('./agenda');
const correo = require('./correo');
const { leerTodo, cuandoTexto, urlBase } = require('./confirmacion');

const H = 3600000;

// Hora del recordatorio de 12 h: nunca entre 9 p. m. y 7 a. m.
// 9 p. m.–medianoche → 8 p. m. ese día · medianoche–5 a. m. → 8 p. m. del día anterior · 5–7 a. m. → 7 a. m.
function momento12(inicioMs) {
  const t = inicioMs - 12 * H;
  const fecha = agenda.fechaLima(t);
  const min = Math.round((t - agenda.instante(fecha, 0)) / 60000);
  if (min >= 21 * 60) return agenda.instante(fecha, 20 * 60);
  if (min < 5 * 60) return agenda.instante(agenda.sumarDias(fecha, -1), 20 * 60);
  if (min < 7 * 60) return agenda.instante(fecha, 7 * 60);
  return t;
}

// "mañana a las 10:15 a. m." / "hoy a las 6:00 p. m."
function relativo(inicioMs, ahora) {
  const dia = agenda.fechaLima(inicioMs), hoy = agenda.fechaLima(ahora);
  const hora = cuandoTexto(inicioMs).split(', ')[1];
  return `${dia === hoy ? 'hoy' : dia === agenda.sumarDias(hoy, 1) ? 'mañana' : cuandoTexto(inicioMs).split(',')[0]} a las ${hora}`;
}

async function enviarRecordatorios(db, req) {
  const ahora = Date.now();
  // Candado: si otra ejecución corrió hace menos de 4 minutos, no se repite.
  const lock = db.doc('tareas/recordatorios');
  const puede = await db.runTransaction(async (tx) => {
    const s = await tx.get(lock);
    if (s.exists && s.data().en && s.data().en.toMillis() > ahora - 4 * 60000) return false;
    tx.set(lock, { en: admin.firestore.Timestamp.fromMillis(ahora) });
    return true;
  });
  if (!puede) return { omitido: true };

  const snap = await db.collection('citas')
    .where('inicio', '>=', admin.firestore.Timestamp.fromMillis(ahora))
    .where('inicio', '<', admin.firestore.Timestamp.fromMillis(ahora + 25 * H)).get();
  const base = urlBase(req);
  const res = { revisadas: snap.size, enviados24: 0, enviados12: 0, errores: [] };

  for (const d of snap.docs) {
    const c = d.data();
    if (c.estado !== 'confirmada') continue;
    const inicio = c.inicio.toMillis();
    const confirmada = c.confirmadaEn ? c.confirmadaEn.toMillis() : 0;
    const r = c.recordatorios || {};
    const falta = inicio - ahora;
    const t12 = momento12(inicio);
    // 24 h: solo si se confirmó con más de un día de anticipación (si no, el correo de confirmación hace de recordatorio)
    const toca24 = !r.correo24 && falta <= 24 * H && ahora < t12 && confirmada <= inicio - 23 * H;
    const toca12 = !r.correo12 && ahora >= t12 && confirmada < t12 - H;
    if (!toca24 && !toca12) continue;
    try {
      const { info } = await leerTodo(db, d.id);
      const datos = { ...info, cuandoMayus: info.cuando.charAt(0).toUpperCase() + info.cuando.slice(1), cuandoRelativo: relativo(inicio, ahora) };
      const marca = admin.firestore.Timestamp.fromMillis(ahora);
      if (toca24) {
        if (info.correo) {
          await correo.enviar({
            para: info.correo, nombre: 'Consultorio', asunto: `Mañana es tu cita · ${info.cuando}`,
            html: correo.correoRecordatorio24(datos, { confirmar: `${base}/api/cita?t=${c.tokenGestion}&a=confirmar`, cancelar: `${base}/api/cita?t=${c.tokenGestion}&a=cancelar` }),
          });
          res.enviados24++;
        }
        await d.ref.update({ 'recordatorios.correo24': info.correo ? marca : 'sin-correo' });
      } else if (toca12) {
        if (info.correo) {
          await correo.enviar({ para: info.correo, nombre: 'Consultorio', asunto: `Te esperamos ${datos.cuandoRelativo}`, html: correo.correoRecordatorio12(datos) });
          res.enviados12++;
        }
        await d.ref.update({ 'recordatorios.correo12': info.correo ? marca : 'sin-correo' });
      }
    } catch (e) { res.errores.push(`${c.codigo}: ${e.message}`); }
  }
  if (res.errores.length) console.error('Recordatorios', res.errores);
  return res;
}

module.exports = { enviarRecordatorios, momento12, relativo };
