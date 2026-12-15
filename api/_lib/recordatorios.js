// Recordatorios a la paciente, según lo configurado en Panel › Consultorio › Recordatorios
// (horas antes, correo y/o WhatsApp, con o sin botones "Confirmo / Necesito cancelar", silencio nocturno).
// Lo corre /api/cita?tarea=recordatorios cada hora (GitHub Actions) y una vez al día (Vercel), como respaldo.
// Cada recordatorio se envía una sola vez por cita (cita.recordatorios.<id> = cuándo).
const { admin } = require('./firebase');
const agenda = require('./agenda');
const correo = require('./correo');
const { leerTodo, cuandoTexto, urlBase, whatsappActivo, anotarMensaje, firma, valoresWa } = require('./confirmacion');
const watextos = require('./watextos');
const { puedeReprogramar } = require('./reprogramar');
const wa = require('./whatsapp');
const { leerConsultorio, liberarActivo } = require('./consultorio');
const { momento, limite } = require('../../js/horario-recordatorios.js');

const H = 3600000;

// Compatibilidad con la versión anterior (antes se guardaban como correo24 / correo12)
const SET = (r, id) => r[id] || (id === 'r24' && r.correo24) || (id === 'r12' && r.correo12);
const momento12 = (inicioMs) => momento(inicioMs, 12, { desde: 21, hasta: 7 });

// "mañana a las 10:15 a. m." / "hoy a las 6:00 p. m."
function relativo(inicioMs, ahora) {
  const dia = agenda.fechaLima(inicioMs), hoy = agenda.fechaLima(ahora);
  const hora = cuandoTexto(inicioMs).split(', ')[1];
  return `${dia === hoy ? 'hoy' : dia === agenda.sumarDias(hoy, 1) ? 'mañana' : 'el ' + cuandoTexto(inicioMs).split(',')[0]} a las ${hora}`;
}

// Indicaciones del servicio (+ texto general si conGeneral) en un solo párrafo (Meta no acepta saltos de línea en un dato).
// En el recordatorio de 12 h van solo las del servicio: el texto general está escrito fijo en el mensaje.
function indicacionesEnLinea(info, consultorio, max = 450, { conGeneral = true } = {}) {
  const partes = [];
  for (const i of [...(info.indicaciones || []), ...(conGeneral && consultorio.textoGeneral ? [{ texto: consultorio.textoGeneral }] : [])]) {
    const lineas = String(i.texto || '').split('\n').map((l) => l.replace(/^\s*[-•]\s*/, '').replace(/[*_]/g, '').trim()).filter(Boolean);
    partes.push(...lineas.map((l) => l.replace(/[.;:]$/, '')));
  }
  let t = partes.join(' • ') || (conGeneral ? 'Revisa las indicaciones en el enlace de abajo' : 'No hay indicaciones adicionales');
  if (t.length > max) t = t.slice(0, max).replace(/\s+\S*$/, '') + '… (ver todo en el enlace)';
  return t;
}
// Completas y con formato, para mandarlas como mensaje libre (null si no hay nada que mandar).
function indicacionesCompletas(info, consultorio, { conGeneral = true } = {}) {
  const bloques = (info.indicaciones || []).map((i) => `*${i.titulo}*\n${i.texto}`);
  if (conGeneral && consultorio.textoGeneral) bloques.push(`*Para todas las citas*\n${consultorio.textoGeneral}`);
  if (!bloques.length) return null;
  return `Indicaciones para tu cita de *${info.servicio}*:\n\n${bloques.join('\n\n')}`.slice(0, 4000);
}
async function ventanaAbierta(db, cel) {
  const n = wa.numero(cel);
  if (!n) return false;
  const s = await db.doc(`waContactos/${n}`).get();
  return s.exists && s.data().ultimoEn && s.data().ultimoEn.toMillis() > Date.now() - 23 * H;
}

// Hora límite para confirmar de una cita (ms), o null si la regla no aplica (apagada, o cita pagada antes de activarla).
function limiteDe(c, consultorio) {
  if (!c.reglaLimite || !liberarActivo(consultorio)) return null;
  return limite(c.inicio.toMillis(), Number(consultorio.liberarHoras), consultorio.silencio);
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

  const consultorio = await leerConsultorio(db);
  const activos = (consultorio.recordatorios || []).filter((r) => r.activo && (r.correo || r.whatsapp));
  // Citas que pueden necesitar un recordatorio: hasta el más anticipado configurado (+1 h)
  const alcance = (Math.max(0, ...activos.map((r) => r.horas)) + 1) * H;
  const snap = await db.collection('citas')
    .where('inicio', '>=', admin.firestore.Timestamp.fromMillis(ahora))
    .where('inicio', '<', admin.firestore.Timestamp.fromMillis(ahora + alcance)).get();
  const base = urlBase(req);
  const res = { revisadas: snap.size, enviados24: 0, enviados12: 0, errores: [] };

  res.enviados = 0;

  for (const d of snap.docs) {
    const c = d.data();
    if (c.estado !== 'confirmada') continue;
    const inicio = c.inicio.toMillis();
    const confirmada = c.confirmadaEn ? c.confirmadaEn.toMillis() : 0;
    const r = c.recordatorios || {};
    // Recordatorios que ya tocan: su hora llegó, la cita no empezó y se confirmó al menos 1 h antes de esa hora
    // (si se confirmó después, el correo de confirmación hace de recordatorio).
    const tocan = activos
      .map((x) => ({ ...x, hora: momento(inicio, x.horas, consultorio.silencio) }))
      .filter((x) => !SET(r, x.id) && ahora >= x.hora && ahora < inicio && confirmada <= x.hora - H);
    if (!tocan.length) continue;
    // Si por algún retraso tocan varios a la vez, se envía solo el más cercano a la cita.
    tocan.sort((x, y) => x.horas - y.horas);
    const envio = tocan[0];
    const marca = admin.firestore.Timestamp.fromMillis(ahora);
    const cambios = {};
    for (const x of tocan.slice(1)) cambios[`recordatorios.${x.id}`] = 'omitido';
    try {
      const { info } = await leerTodo(db, d.id);
      const datos = { ...info, cuandoMayus: info.cuando.charAt(0).toUpperCase() + info.cuando.slice(1), cuandoRelativo: relativo(inicio, ahora) };
      // Hora límite para confirmar: solo si la regla aplica a esta cita, aún no confirmó y el límite no pasó.
      const limiteMs = limiteDe(c, consultorio);
      const conLimite = !!limiteMs && limiteMs > ahora && !(c.asistencia && c.asistencia.estado === 'confirmada');
      const limiteTxt = conLimite ? cuandoTexto(limiteMs) : null;
      let enviado = false, intentos = 0;
      if (envio.correo && info.correo) try {
        intentos++;
        const html = envio.botones
          ? correo.correoRecordatorio24(datos, { confirmar: `${base}/api/cita?t=${c.tokenGestion}&a=confirmar`, cancelar: `${base}/api/cita?t=${c.tokenGestion}&a=cancelar`, reprogramar: puedeReprogramar(c, consultorio).ok ? `${base}/?c=${c.tokenGestion}&r=1` : null, horas: consultorio.reprogramarHastaHoras, limite: limiteTxt })
          : correo.correoRecordatorio12(datos, { confirmar: limiteTxt ? `${base}/api/cita?t=${c.tokenGestion}&a=confirmar` : null, limite: limiteTxt });
        await correo.enviar({ para: info.correo, nombre: 'Consultorio', asunto: `Recordatorio: tu cita es ${datos.cuandoRelativo}`, html });
        enviado = true;
      } catch (e) { res.errores.push(`${c.codigo} correo: ${e.message}`); }
      if (envio.whatsapp && whatsappActivo(consultorio) && info.celularWa) {
        try {
          intentos++;
          const valores = valoresWa(c, info, consultorio, { fecha: datos.cuandoRelativo, indicaciones: indicacionesEnLinea(info, consultorio) });
          // 12 h: si el texto aprobado ya trae escrito "Para tu cita", [indicaciones] lleva solo las del servicio (sin repetir el texto general).
          const valores12 = (aprobado) => /para tu cita/i.test(aprobado)
            ? { ...valores, indicaciones: indicacionesEnLinea(info, consultorio, 450, { conGeneral: false }) } : valores;
          // Servicio sin indicaciones propias: versión sin la línea "Según tu servicio" (si Meta aún no la aprueba, la normal).
          const sinIndicaciones = !(info.indicaciones || []).some((i) => String(i.texto || '').trim());
          const aviso12 = async () => {
            if (sinIndicaciones) {
              try { return await watextos.enviar(db, 'avisoSimple', info.celularWa, valores, { token: info.token }); }
              catch (e) { if (!e.sinAprobar) throw e; }
            }
            return watextos.enviar(db, 'aviso', info.celularWa, valores12, { token: info.token });
          };
          const respuestas = ['confirmar', 'reprogramar', 'cancelar'].map((a) => `${a}.${d.id}.${firma(d.id, 'wa-' + a)}`);
          // Con hora límite: versión con botones que dice hasta cuándo confirmar. Si Meta aún no la aprueba, la de siempre
          // (y como no lleva la hora límite, esa cita no se libera sola).
          let llevaLimite = false;
          const conHoraLimite = async (k) => {
            if (!conLimite) return null;
            try { const m = await watextos.enviar(db, k, info.celularWa, { ...valores, limite: limiteTxt }, { token: info.token, respuestas }); llevaLimite = true; return m; }
            catch (e) { if (!e.sinAprobar) throw e; return null; }
          };
          const msj = envio.botones
            ? (await conHoraLimite('recordatorioLimite')) || await watextos.enviar(db, 'recordatorio', info.celularWa, valores, { token: info.token, respuestas })
            : (await conHoraLimite('avisoConfirmar')) || await aviso12();
          // Si la paciente escribió en las últimas 24 h, WhatsApp deja mandarle texto libre: van las indicaciones completas.
          const completas = !envio.botones && !llevaLimite && indicacionesCompletas(info, consultorio, { conGeneral: false });
          if (completas && await ventanaAbierta(db, info.celularWa)) {
            await wa.enviarTexto(wa.numero(info.celularWa), completas).catch((e) => res.errores.push(`${c.codigo} indicaciones: ${e.message}`));
          }
          await anotarMensaje(db, msj, d.id, 'recordatorio', { limite: llevaLimite });
          enviado = true;
        } catch (e) { res.errores.push(`${c.codigo} WhatsApp: ${e.message}`); }
      }
      if (enviado) {
        res.enviados++;
        if (envio.botones) res.enviados24++; else res.enviados12++;
      }
      // Si se intentó y todo falló, no se marca: se reintenta en la próxima hora.
      if (enviado || !intentos) cambios[`recordatorios.${envio.id}`] = enviado ? marca : 'sin-canal';
      if (Object.keys(cambios).length) await d.ref.update(cambios);
    } catch (e) { res.errores.push(`${c.codigo}: ${e.message}`); }
  }
  if (res.errores.length) console.error('Recordatorios', res.errores);
  return res;
}

module.exports = { limiteDe, enviarRecordatorios, momento12, relativo, indicacionesEnLinea, indicacionesCompletas, ventanaAbierta };
