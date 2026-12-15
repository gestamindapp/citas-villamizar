// Libera la hora de las pacientes que no confirmaron su asistencia a tiempo (Panel › Consultorio › Recordatorios).
// Lo corre /api/cita?tarea=recordatorios cada hora, antes de enviar los recordatorios.
//
// Una cita se libera solo si TODO se cumple:
//  - la regla está activa (liberarHoras > 0 y WhatsApp encendido) y la paciente la aceptó al pagar (cita.reglaLimite);
//  - le LLEGÓ un WhatsApp con la hora límite (cita.limiteEntregado; si no le llegó, el panel muestra "Sin respuesta");
//  - no confirmó (ni por WhatsApp, ni por correo, ni el doctor con "Marcar asistirá");
//  - ya pasó la hora límite y la cita aún no empieza.
// El abono no se devuelve (así lo dice la regla). El doctor puede usar "Recuperar cita" mientras la hora siga libre.
const { admin } = require('./firebase');
const correo = require('./correo');
const watextos = require('./watextos');
const { leerConsultorio, liberarActivo } = require('./consultorio');
const { limiteDe } = require('./recordatorios');
const { leerTodo, alCancelar, whatsappActivo, anotarMensaje, urlBase, avisarDoctor } = require('./confirmacion');

const H = 3600000;
const ts = (ms) => admin.firestore.Timestamp.fromMillis(ms);

function debeLiberarse(c, consultorio, ahora) {
  if (c.estado !== 'confirmada' || !c.limiteEntregado) return false;
  if (c.asistencia && c.asistencia.estado === 'confirmada') return false;
  const lim = limiteDe(c, consultorio);
  return !!lim && ahora >= lim && ahora < c.inicio.toMillis();
}

async function liberarSinConfirmar(db, req) {
  const consultorio = await leerConsultorio(db);
  if (!liberarActivo(consultorio)) return { activo: false };
  const ahora = Date.now();
  // El límite es como mucho "liberarHoras" antes, o la noche anterior por el silencio: con 24 h extra alcanza.
  const snap = await db.collection('citas')
    .where('inicio', '>=', ts(ahora))
    .where('inicio', '<', ts(ahora + (Number(consultorio.liberarHoras) + 24) * H)).get();
  const res = { revisadas: snap.size, liberadas: 0, errores: [] };
  for (const d of snap.docs) {
    if (!debeLiberarse(d.data(), consultorio, ahora)) continue;
    try {
      const ok = await db.runTransaction(async (tx) => {
        const s = await tx.get(d.ref);
        if (!s.exists || !debeLiberarse(s.data(), consultorio, Date.now())) return false;
        tx.update(d.ref, {
          estado: 'cancelada', canceladaEn: admin.firestore.FieldValue.serverTimestamp(), canceladaPor: 'sistema',
          motivoCancelacion: 'sin-confirmar', abonoAFavor: 0, 'asistencia.estado': 'no-confirmo',
        });
        return true;
      });
      if (!ok) continue;
      res.liberadas++;
      await alLiberar(db, d.id, req, res.errores);
    } catch (e) { res.errores.push(`${d.data().codigo}: ${e.message}`); }
  }
  if (res.errores.length) console.error('Liberar sin confirmar', res.errores);
  return res;
}

// Avisos tras liberar: Google Calendar, paciente (WhatsApp y correo), doctor (correo y WhatsApp a su celular).
async function alLiberar(db, id, req, errores = []) {
  await alCancelar(db, id).catch((e) => errores.push('Calendario: ' + e.message));
  const { c, info, consultorio } = await leerTodo(db, id);
  const datos = { ...info, resto: null, cuandoMayus: info.cuando.charAt(0).toUpperCase() + info.cuando.slice(1) };
  if (whatsappActivo(consultorio) && info.celularWa) {
    try {
      const msj = await watextos.enviar(db, 'liberada', info.celularWa, { nombre: info.nombre, servicio: info.servicio, fecha: info.cuando, codigo: info.codigo, whatsapp: info.whatsapp });
      await anotarMensaje(db, msj, id, 'liberada');
    } catch (e) { errores.push(`${c.codigo} WhatsApp a la paciente: ${e.message}`); }
  }
  if (info.correo) {
    await correo.enviar({ para: info.correo, nombre: consultorio.nombre, asunto: `Tu hora del ${info.cuando} se liberó`, html: correo.correoLiberada(datos, { paraPaciente: true }) })
      .catch((e) => errores.push(`${c.codigo} correo a la paciente: ${e.message}`));
  }
  await correo.enviar({ para: consultorio.correoAvisos, nombre: 'Citas · ' + consultorio.nombre, asunto: `Hora liberada (no confirmó) · ${info.cuando} · ${info.paciente}`, html: correo.correoLiberada(datos, { panel: `${urlBase(req)}/panel` }) })
    .catch((e) => errores.push(`${c.codigo} correo al consultorio: ${e.message}`));
  const pagado = (c.pago && c.pago.metodo !== 'saldo' ? c.pago.monto || 0 : 0) + (c.saldoUsado || 0);
  await avisarDoctor(db, 'liberada', info, `No confirmó a tiempo${pagado ? `. El abono de S/ ${pagado} no se devuelve` : ''}. La hora ya está libre para otra paciente`);
}

module.exports = { liberarSinConfirmar, debeLiberarse };
