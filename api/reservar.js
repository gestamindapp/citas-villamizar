// POST /api/reservar — crea una cita "pendiente".
// Cuerpo: { servicioId, conConsulta, fecha:'AAAA-MM-DD', hora:'9:30',
//           paciente:{ tipoDoc, numDoc, fechaNacimiento, nombres, apellidos, celular, correo },
//           embarazo:{ fum:'AAAA-MM-DD'|null, semanasAprox:número|null }, consentimiento:true }
// Todo se revisa dentro de una transacción: si dos pacientes eligen la misma hora a la vez, solo una la obtiene.
const { admin, getDb } = require('./_lib/firebase');
const agenda = require('./_lib/agenda');
const pac = require('./_lib/paciente');
const { cargarOcupados, ts } = require('./_lib/ocupacion');
const { leerConsultorio, publico, pagoPublico, calcularAbono, liberarActivo } = require('./_lib/consultorio');

class Aviso extends Error {
  constructor(msg, estado = 400, codigo = null) { super(msg); this.estado = estado; this.codigo = codigo; }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método no permitido.' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    if (b.web) throw new Aviso('No se pudo reservar.'); // campo trampa para robots
    const ahora = Date.now();
    const hoy = agenda.fechaLima(ahora);

    // 1. Revisar lo que llegó
    const { fecha, hora } = b;
    if (!agenda.esFecha(fecha) || !/^\d{1,2}:\d{2}$/.test(String(hora || ''))) throw new Aviso('Falta elegir la fecha y la hora.');
    const p = b.paciente || {};
    const doc = pac.documento(p.tipoDoc, p.numDoc);
    if (doc.error) throw new Aviso(doc.error);
    const nac = pac.fechaNacimiento(p.fechaNacimiento, hoy);
    if (nac.error) throw new Aviso(nac.error);
    if (b.consentimiento !== true) throw new Aviso('Para reservar debes aceptar el uso de tus datos.');
    const cel = p.celular ? pac.celular(p.celular) : { valor: null };
    if (cel.error) throw new Aviso(cel.error);
    const mail = pac.correo(p.correo);
    if (mail.error) throw new Aviso(mail.error);

    const db = getDb();
    const servSnap = await db.doc(`servicios/${String(b.servicioId || '').replace(/\//g, '')}`).get();
    if (!b.servicioId || !servSnap.exists || !servSnap.data().activo) throw new Aviso('Ese servicio no está disponible.', 404);
    const servicio = servSnap.data();
    const conConsulta = !!(b.conConsulta && servicio.consulta);
    const profesionalId = (servicio.profesionales || [])[0];
    const [centroSnap, profSnap] = await Promise.all([db.doc('config/centro').get(), db.doc(`profesionales/${profesionalId}`).get()]);
    if (!profSnap.exists) throw new Aviso('El servicio no tiene profesional asignado.', 500);
    const centro = centroSnap.data();
    const profesional = profSnap.data();

    const inicio = agenda.instante(fecha, agenda.aMin(hora));
    const fin = inicio + agenda.duracion(servicio, conConsulta) * 60000;

    // Embarazo: semanas el día de la cita (solo aviso, nunca impide reservar)
    let eg = null;
    let embarazo = { fum: null, semanasAprox: null };
    if (servicio.eg && servicio.eg.requiereFUM) {
      const e = b.embarazo || {};
      if (e.fum) {
        if (!agenda.esFecha(e.fum) || e.fum > hoy) throw new Aviso('Revisa la fecha de tu última regla.');
        const dias = agenda.diasGestacion(e.fum, fecha);
        if (dias < 0 || dias > 44 * 7) throw new Aviso('Revisa la fecha de tu última regla: da un embarazo de más de 44 semanas.');
        embarazo.fum = e.fum;
        eg = { dias, texto: `${Math.floor(dias / 7)}+${dias % 7}`, aprox: false };
      } else if (Number.isInteger(e.semanasAprox) && e.semanasAprox >= 3 && e.semanasAprox <= 42) {
        embarazo.semanasAprox = e.semanasAprox;
        eg = { dias: e.semanasAprox * 7, texto: `unas ${e.semanasAprox} semanas`, aprox: true };
      }
      if (eg && servicio.eg.rangos) {
        const sem = Math.floor(eg.dias / 7);
        eg.fueraDeRango = !servicio.eg.rangos.some(([a, z]) => sem >= a && sem <= z);
      }
    }

    // 2. Transacción: hora libre, límite de pendientes y guardado
    const consultorio = await leerConsultorio(db);
    const pacRef = db.doc(`pacientes/${doc.clave}`);
    const citaRef = db.collection('citas').doc();
    // Documento "candado" por profesional y día: dos reservas del mismo día nunca se cruzan.
    const candado = db.doc(`turnos/${profesionalId}_${fecha}`);
    const codigo = pac.codigoCita();
    const tokenGestion = pac.token();

    const resultado = await db.runTransaction(async (tx) => {
      try { return await transaccion(tx); } catch (err) { err.pacRef = pacRef; throw err; }
    });
    async function transaccion(tx) {
      const [, pacSnap, propias, ocupados] = await Promise.all([
        tx.get(candado),
        tx.get(pacRef),
        tx.get(db.collection('citas').where('pacienteId', '==', doc.clave)),
        cargarOcupados(db, profesionalId, agenda.instante(fecha, 0), agenda.instante(agenda.sumarDias(fecha, 1), 0), ahora, { tx }),
      ]);

      // ¿Paciente registrada? Debe coincidir la fecha de nacimiento.
      let datos;
      const nueva = !pacSnap.exists;
      if (!nueva) {
        const reg = pacSnap.data();
        if (reg.intentos && reg.intentos.hasta > ahora) throw new Aviso('Demasiados intentos con este documento. Espera 15 minutos o escríbenos por WhatsApp.', 429);
        if (reg.fechaNacimiento !== nac.valor) throw new Aviso('La fecha de nacimiento no coincide con nuestro registro. Revísala o escríbenos por WhatsApp.', 400, 'NO_COINCIDE');
        datos = { ...reg };
        if (cel.valor && cel.valor !== reg.celular) {
          datos.celularesAnteriores = [...(reg.celularesAnteriores || []), reg.celular].filter(Boolean).slice(-5);
          datos.celular = cel.valor;
        }
        if (mail.valor) datos.correo = mail.valor;
      } else {
        const nombres = pac.nombrePropio(p.nombres);
        const apellidos = pac.nombrePropio(p.apellidos);
        if (nombres.length < 2) throw new Aviso('Escribe tus nombres.');
        if (apellidos.length < 2) throw new Aviso('Escribe tus apellidos.');
        if (!cel.valor) throw new Aviso('Escribe tu celular.');
        datos = { nombres, apellidos, tipoDoc: doc.tipoDoc, dni: doc.numDoc, fechaNacimiento: nac.valor, celular: cel.valor, correo: mail.valor, celularesAnteriores: [] };
      }

      // Límite de citas pendientes por paciente
      let pendientes = 0;
      propias.forEach((d) => { const c = d.data(); if (c.estado === 'pendiente' && agenda.ocupa(c, ahora) && c.inicio.toMillis() > ahora) pendientes++; });
      if (pendientes >= consultorio.maxPendientesPorDoc) {
        throw new Aviso(`Ya tienes ${pendientes} cita${pendientes > 1 ? 's' : ''} por confirmar. Escríbenos por WhatsApp para ayudarte.`, 409, 'LIMITE');
      }

      // ¿Sigue libre esa hora? (mismo cálculo que ve la paciente: horario, anticipación, bloqueos)
      const dia = agenda.calcularDia({ centro, profesional, servicio, conConsulta, ocupados, ahora }, fecha);
      const libre = dia.estado === 'abierto' && dia.bloques.some((bl) => bl.horas.some((h) => h.hora === agenda.aHora(agenda.aMin(hora)) && h.libre));
      if (!libre) throw new Aviso('Esa hora acaba de ser tomada. Elige otra, por favor.', 409, 'HORA_TOMADA');

      const venceEn = agenda.vencimiento(ahora, consultorio.plazoConfirmarHoras, inicio);
      const precio = servicio.precio == null ? null : servicio.precio + (conConsulta ? servicio.consulta.precio || 0 : 0);
      const abonoTotal = calcularAbono(precio, consultorio);
      // Saldo a favor (abono de una cita que canceló con 24 h o más): se descuenta del abono.
      const saldo = nueva ? 0 : Math.max(0, Number(pacSnap.data().saldo) || 0);
      const saldoUsado = Math.min(saldo, abonoTotal || 0);
      const abono = (abonoTotal || 0) - saldoUsado; // lo que falta pagar ahora
      const porSaldo = saldoUsado > 0 && abono === 0; // el saldo cubre todo: queda confirmada al instante
      const marca = admin.firestore.FieldValue.serverTimestamp();

      tx.set(candado, { actualizadoEn: marca });
      tx.set(pacRef, { ...datos, intentos: admin.firestore.FieldValue.delete(), actualizadoEn: marca, ...(nueva ? { creadoEn: marca } : {}),
        ...(porSaldo ? { saldo: admin.firestore.FieldValue.increment(-saldoUsado) } : {}) }, { merge: true });
      tx.create(citaRef, {
        codigo,
        profesionalId,
        servicioId: servSnap.id,
        servicioNombre: servicio.nombre,
        conConsulta,
        inicio: ts(inicio),
        fin: ts(fin),
        estado: porSaldo ? 'confirmada' : 'pendiente',
        venceEn: ts(venceEn),
        ...(porSaldo ? { confirmadaEn: marca, confirmadaPor: 'saldo', reglaLimite: liberarActivo(consultorio),
          pago: { monto: 0, operacion: null, metodo: 'saldo', subidoEn: ts(ahora), revision: 'recibido', alertas: [] } } : {}),
        pacienteId: doc.clave,
        pacienteNueva: nueva,
        paciente: {
          nombres: datos.nombres, apellidos: datos.apellidos, tipoDoc: doc.tipoDoc, dni: doc.numDoc,
          fechaNacimiento: nac.valor, celular: datos.celular, correo: datos.correo || null,
          fum: embarazo.fum, semanasAprox: embarazo.semanasAprox,
        },
        eg,
        requiereFUM: !!(servicio.eg && servicio.eg.requiereFUM),
        precio,
        abono,
        abonoTotal,
        saldoUsado,
        origen: 'web',
        tokenGestion,
        gcalEventId: null,
        creadoEn: marca,
      });
      return { nombre: datos.nombres.split(' ')[0], nombreCompleto: `${datos.nombres} ${datos.apellidos}`, celular: datos.celular, correo: datos.correo || null, venceEn, precio, abono, saldoUsado, porSaldo };
    }

    // Si el saldo a favor cubrió el abono, la cita ya está confirmada: calendario y correo a la paciente.
    if (resultado.porSaldo) await require('./_lib/confirmacion').alConfirmar(db, citaRef.id, { conPago: false, req }).catch((e) => console.error(e));

    res.status(200).json({
      ok: true,
      cita: {
        codigo,
        servicio: servicio.nombre,
        conConsulta,
        fecha,
        hora: agenda.aHora(agenda.aMin(hora)),
        duracionMin: agenda.duracion(servicio, conConsulta),
        precio: resultado.precio,
        abono: resultado.abono,
        saldoUsado: resultado.saldoUsado,
        estado: resultado.porSaldo ? 'confirmada' : 'pendiente',
        pagado: resultado.porSaldo,
        token: tokenGestion,
        correo: resultado.correo,
        nombre: resultado.nombre,
        nombreCompleto: resultado.nombreCompleto,
        celular: resultado.celular,
        documento: `${doc.tipoDoc === 'DNI' ? 'DNI' : pac.TIPOS[doc.tipoDoc].nombre} ${doc.numDoc}`,
        venceEn: resultado.venceEn,
        eg,
        indicaciones: servicio.indicaciones || [],
      },
      consultorio: publico(consultorio),
      pago: pagoPublico(consultorio),
    });
  } catch (e) {
    if (e.codigo === 'NO_COINCIDE' && e.pacRef) await pac.registrarIntentoFallido(e.pacRef).catch(() => {});
    if (e instanceof Aviso) return res.status(e.estado).json({ ok: false, error: e.message, codigo: e.codigo === 'NO_COINCIDE' ? null : e.codigo });
    res.status(500).json({ ok: false, error: e.message });
  }
};
