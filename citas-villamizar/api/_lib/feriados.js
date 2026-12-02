// Feriados nacionales del Perú (16 por año). Jueves y Viernes Santo dependen de la Pascua.
// No se bloquean solos: el panel los muestra para que el doctor decida si atiende o cierra.
// Feriados extraordinarios (decretados por el gobierno) se bloquean a mano con "Bloquear otra fecha".

const FIJOS = [
  ['01-01', 'Año Nuevo'],
  ['05-01', 'Día del Trabajo'],
  ['06-07', 'Batalla de Arica y Día de la Bandera'],
  ['06-29', 'San Pedro y San Pablo'],
  ['07-23', 'Día de la Fuerza Aérea'],
  ['07-28', 'Fiestas Patrias'],
  ['07-29', 'Fiestas Patrias'],
  ['08-06', 'Batalla de Junín'],
  ['08-30', 'Santa Rosa de Lima'],
  ['10-08', 'Combate de Angamos'],
  ['11-01', 'Todos los Santos'],
  ['12-08', 'Inmaculada Concepción'],
  ['12-09', 'Batalla de Ayacucho'],
  ['12-25', 'Navidad'],
];

// Domingo de Pascua (algoritmo gregoriano anónimo) → 'AAAA-MM-DD'
function pascua(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, mes - 1, dia));
}
const iso = (dt) => dt.toISOString().slice(0, 10);

function feriadosDelAnio(y) {
  const p = pascua(y);
  const lista = FIJOS.map(([md, nombre]) => ({ fecha: `${y}-${md}`, nombre }));
  lista.push({ fecha: iso(new Date(p - 3 * 86400000)), nombre: 'Jueves Santo' });
  lista.push({ fecha: iso(new Date(p - 2 * 86400000)), nombre: 'Viernes Santo' });
  return lista.sort((a, b) => a.fecha.localeCompare(b.fecha));
}

// mes: 'AAAA-MM'
const feriadosDelMes = (mes) => feriadosDelAnio(Number(mes.slice(0, 4))).filter((f) => f.fecha.startsWith(mes));

module.exports = { feriadosDelAnio, feriadosDelMes };
