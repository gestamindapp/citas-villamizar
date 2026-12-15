// A qué hora sale cada recordatorio. Lo usan el servidor (envío) y el panel (ejemplo en vivo).
// Regla: "horas antes" de la cita; si cae dentro del silencio nocturno (p. ej. 21:00–07:00):
//   - en las 2 últimas horas del silencio → sale al terminar el silencio (07:00);
//   - si no → sale 1 hora antes de que empiece el silencio, la noche anterior (20:00).
// Perú no cambia de hora: Lima = UTC−5.
(function (raiz) {
  const H = 3600000, LIMA = -5 * H;
  const horaLocal = (ms) => { const d = new Date(ms + LIMA); return d.getUTCHours() + d.getUTCMinutes() / 60; };
  const inicioDia = (ms) => { const d = new Date(ms + LIMA); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - LIMA; };
  const enSilencio = (h, desde, hasta) => (desde > hasta ? h >= desde || h < hasta : h >= desde && h < hasta);

  function momento(inicioMs, horas, silencio) {
    const t = inicioMs - horas * H;
    const desde = silencio ? silencio.desde : null, hasta = silencio ? silencio.hasta : null;
    if (desde == null || hasta == null || desde === hasta) return t;
    const h = horaLocal(t);
    if (!enSilencio(h, desde, hasta)) return t;
    const finSilencio = inicioDia(t) + hasta * H + (h >= desde && desde > hasta ? 24 * H : 0);
    if (finSilencio - t <= 2 * H && finSilencio < inicioMs) return finSilencio;
    // noche en que empezó el silencio
    const inicioSilencio = h >= desde ? inicioDia(t) + desde * H : inicioDia(t) - 24 * H + desde * H;
    return inicioSilencio - H;
  }

  // Hora límite para que la paciente confirme su asistencia: "horas antes" de la cita;
  // si cae dentro del silencio nocturno, se adelanta al inicio del silencio de esa noche (p. ej. 22:00).
  function limite(inicioMs, horas, silencio) {
    const t = inicioMs - horas * H;
    const desde = silencio ? silencio.desde : null, hasta = silencio ? silencio.hasta : null;
    if (desde == null || hasta == null || desde === hasta) return t;
    const h = horaLocal(t);
    if (!enSilencio(h, desde, hasta)) return t;
    return h >= desde ? inicioDia(t) + desde * H : inicioDia(t) - 24 * H + desde * H;
  }

  const Recordatorios = { momento, limite, horaLocal };
  if (typeof module !== 'undefined' && module.exports) module.exports = Recordatorios;
  else raiz.HorarioRecordatorios = Recordatorios;
})(typeof window !== 'undefined' ? window : this);
