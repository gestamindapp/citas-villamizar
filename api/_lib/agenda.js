// Cálculo de horarios libres. Funciones puras: no tocan Firebase, se pueden probar solas.
// Todas las horas del horario están en hora de Lima (UTC−5, sin horario de verano).
// Los instantes (inicio/fin de citas y bloqueos) son milisegundos UTC.

const OFFSET_MIN = 5 * 60; // Lima = UTC−5
const DIAS = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];

const aMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const aHora = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const partes = (fecha) => fecha.split('-').map(Number);

// 'AAAA-MM-DD' + minutos del día en hora de Lima → instante UTC (ms)
function instante(fecha, min) {
  const [y, m, d] = partes(fecha);
  return Date.UTC(y, m - 1, d) + (min + OFFSET_MIN) * 60000;
}
// instante UTC → 'AAAA-MM-DD' en Lima
const fechaLima = (ms) => new Date(ms - OFFSET_MIN * 60000).toISOString().slice(0, 10);
function sumarDias(fecha, n) {
  const [y, m, d] = partes(fecha);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function diaSemana(fecha) {
  const [y, m, d] = partes(fecha);
  return DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

const duracion = (servicio, conConsulta) =>
  servicio.duracionMin + (conConsulta && servicio.consulta ? servicio.consulta.minutosExtra || 0 : 0);

const esFecha = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

/**
 * Horas de un día para un servicio.
 * ctx: { centro, profesional, servicio, conConsulta, ocupados: [{inicio, fin, motivo?, todoElDia?}], ahora }
 * Devuelve { fecha, dia, estado, motivo, bloques: [{ nombre, horas: [{ hora, libre }] }], libres }
 * estado: 'abierto' | 'cerrado' | 'bloqueado' | 'lleno' | 'vencido'
 */
function calcularDia(ctx, fecha) {
  const { centro, profesional, servicio, conConsulta, ocupados, ahora } = ctx;
  const dia = diaSemana(fecha);
  const tramos = (profesional.horario && profesional.horario[dia]) || [];
  const base = { fecha, dia, bloques: [], libres: 0, motivo: null };
  if (!tramos.length) return { ...base, estado: 'cerrado', motivo: 'No hay atención este día.' };

  // ¿Un bloqueo cubre toda la jornada? (feriado, vacaciones)
  const abre = instante(fecha, aMin(tramos[0].inicio));
  const cierra = instante(fecha, aMin(tramos[tramos.length - 1].fin));
  const total = ocupados.find((o) => o.bloqueo && o.inicio <= abre && o.fin >= cierra);
  if (total) return { ...base, estado: 'bloqueado', motivo: total.motivo || 'Día no disponible.' };

  // Plazo para reservar
  let minimo = ahora + (centro.anticipacionMinHoras || 0) * 3600000;
  let motivoPlazo = `Se reserva con al menos ${centro.anticipacionMinHoras} horas de anticipación.`;
  if (servicio.cierreDiaAnterior) {
    const limite = instante(sumarDias(fecha, -1), aMin(servicio.cierreDiaAnterior));
    if (ahora >= limite) {
      return { ...base, estado: 'vencido', motivo: `Este servicio se reserva hasta las ${aHora(aMin(servicio.cierreDiaAnterior))} del día anterior, por la preparación.` };
    }
  }

  const dur = duracion(servicio, conConsulta);
  const paso = centro.pasoAgendaMin || 15;
  const margen = (centro.margenEntreCitasMin || 0) * 60000;
  let vistas = 0;

  for (const t of tramos) {
    const horas = [];
    for (let m = aMin(t.inicio); m + dur <= aMin(t.fin); m += paso) {
      const ini = instante(fecha, m);
      const fin = ini + dur * 60000;
      if (ini < minimo) continue; // ya no se puede reservar esta hora
      vistas++;
      const choca = ocupados.some((o) => ini < o.fin + (o.bloqueo ? 0 : margen) && fin > o.inicio - (o.bloqueo ? 0 : margen));
      horas.push({ hora: aHora(m), libre: !choca });
    }
    if (horas.length) base.bloques.push({ nombre: aMin(t.inicio) < 12 * 60 ? 'Mañana' : 'Tarde', horas });
  }

  base.libres = base.bloques.reduce((n, b) => n + b.horas.filter((h) => h.libre).length, 0);
  if (base.libres) return { ...base, estado: 'abierto' };
  if (!vistas) return { ...base, estado: 'vencido', motivo: motivoPlazo };
  return { ...base, estado: 'lleno', motivo: 'No quedan horas libres este día.' };
}

// Días desde hoy (Lima) hasta la ventana de reserva, con su estado.
function calcularDias(ctx) {
  const hoy = fechaLima(ctx.ahora);
  const dias = [];
  for (let i = 0; i <= (ctx.centro.ventanaReservaDias || 30); i++) {
    const r = calcularDia(ctx, sumarDias(hoy, i));
    dias.push({ fecha: r.fecha, dia: r.dia, estado: r.estado, libres: r.libres, motivo: r.motivo });
  }
  return dias;
}

/**
 * Plazo para confirmar una cita pendiente: cuenta solo las horas de atención del horario.
 * Ej.: reserva a las 22:00 con plazo 2 h → vence a las 10:00 del siguiente día de atención.
 * Nunca vence después del inicio de la propia cita.
 */
function vencimiento(desdeMs, horas, horario, topeMs) {
  let resta = horas * 60; // minutos de atención que faltan
  let fecha = fechaLima(desdeMs);
  for (let i = 0; i < 31 && resta > 0; i++, fecha = sumarDias(fecha, 1)) {
    for (const t of (horario && horario[diaSemana(fecha)]) || []) {
      const ini = Math.max(instante(fecha, aMin(t.inicio)), desdeMs);
      const fin = instante(fecha, aMin(t.fin));
      if (fin <= ini) continue;
      const disp = (fin - ini) / 60000;
      if (disp >= resta) return Math.min(ini + resta * 60000, topeMs || Infinity);
      resta -= disp;
    }
  }
  return topeMs || desdeMs + horas * 3600000; // sin horario: horas corridas
}

// ¿Esta cita ocupa la agenda ahora? Confirmadas siempre; pendientes mientras no venza su plazo.
function ocupa(cita, ahora) {
  if (cita.estado === 'confirmada') return true;
  if (cita.estado !== 'pendiente') return false;
  return !cita.venceEn || cita.venceEn.toMillis() > ahora;
}

// Edad gestacional en días a una fecha dada, a partir de la FUM ('AAAA-MM-DD').
function diasGestacion(fum, fecha) {
  return Math.round((Date.parse(fecha) - Date.parse(fum)) / 86400000);
}

module.exports = { instante, fechaLima, sumarDias, diaSemana, duracion, esFecha, calcularDia, calcularDias, aMin, aHora, vencimiento, ocupa, diasGestacion };
