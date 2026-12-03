# App de citas · Resumen del Módulo 3 (Abono y confirmación automática)

**Estado:** código listo el 2-dic-2026, probado con una base de datos simulada (Gmail y Google Calendar simulados). Subido a `main`. Falta la configuración del doctor (Gmail y Calendar) y la prueba real.

## Qué hace

**Paciente** (`/`):
1. Reserva igual que antes (servicio → fecha y hora → datos). Ahora hay un 4.º paso: **Abono**.
2. **Paga tu abono:** monto grande (30 % del total, mínimo S/ 30, en soles enteros), QR, nombre que aparece al pagar, botón "Guardar QR en mi celular" (para pagar desde la galería si está en el mismo celular), número de Yape/Plin si está configurado, hora límite y regla de cancelación con casilla "Entiendo y acepto".
3. **Sube la captura:** captura (se achica en el celular) + número de operación + correo (recomendado).
4. **¡Tu cita está confirmada!:** resumen con abono y resto, "Guardar en mi calendario" (Google Calendar), "Cómo llegar", indicaciones y regla de cancelación.
- La dirección cambia a `/?c=<código secreto>`: si la paciente cierra y vuelve, ve su cita (para pagar, confirmada, vencida o cancelada).

**Al subir el abono (automático):**
- La cita pasa a **confirmada** con pago **por revisar**.
- **Google Calendar:** evento amarillo con datos de la paciente, abono y n.º de operación. Pasa a verde cuando el doctor marca "Pago recibido"; se borra si se cancela.
- **Correo al consultorio** con la captura adjunta y dos botones: "✓ Pago recibido" y "✗ No llegó · cancelar cita". Si la cita es hoy o mañana, el asunto empieza con "⚠ Cita para mañana, revisa el pago".
- **Correo a la paciente** (si dejó correo) con la confirmación.
- Si algo falla (Gmail o Calendar sin configurar), la cita igual queda confirmada y el error se ve en la tarjeta del panel.

**Botones del correo** (`/api/pago`): abren una página que pide confirmar (los correos a veces abren enlaces solos). "No llegó" cancela, libera la hora, borra el evento y avisa a la paciente por correo. Enlaces firmados con `ADMIN_CLAVE`.

**Panel:**
- **Citas:** grupos "Pagos por revisar", "Esperando abono", "Confirmadas", "Vencidas". En cada pago: monto, n.º de operación, "Ver captura", "✓ Pago recibido" / "✗ No llegó". "Confirmar sin abono" (p. ej. pagó en efectivo) también crea el evento y manda correo a la paciente. Cancelar borra el evento.
- **Consultorio › Pagos (Yape / Plin):** cambiar QR (sube foto o captura), nombre al pagar, número de Yape/Plin (opcional), % del abono, abono mínimo (con ejemplo en vivo), regla de cancelación, correo donde llegan los avisos.
- "Plazo para pagar el abono" (2 h por defecto).

## Google Calendar como agenda común (agregado 2-dic-2026)

- La disponibilidad también lee el Google Calendar del consultorio: **cualquier evento con hora** (citas de Acuity, eventos puestos a mano) ocupa esa hora.
- No bloquean: eventos de día completo, eventos marcados "Disponible", cancelados, ni los que crea esta app (llevan la marca `extendedProperties.private.app = citas-villamizar`, y además se excluyen por `gcalEventId`).
- Lo que ve la paciente se guarda 1 minuto; al reservar, al subir el abono y al confirmar desde el panel se lee al momento.
- Si Google no responde, la app sigue funcionando sin esos eventos (se anota en el registro de Vercel).
- Comprobado con el calendario real (jueves 3-dic): las citas de Acuity salen ocupadas.
- Pendiente: en Acuity activar que revise Google Calendar, para que tampoco ofrezca las horas que reserva esta app.
- Primer cruce detectado: Kiara (app, 8:15) sobre Patricia (Acuity, 8:00–9:00) el 3-dic, reservado antes de este cambio.

## Panel: reintentar avisos

Si una cita se confirmó cuando Gmail o Calendar fallaban, la tarjeta muestra un aviso corto ("No se pudo agregar a Google Calendar…") y el botón **Reintentar avisos**, que repite solo lo que falló (nunca manda un correo dos veces). `/estado` comprueba de verdad el acceso a Gmail.

## Textos con formato (agregado 2-dic-2026)

- Formato igual que WhatsApp: `*negrita*`, `_cursiva_`, líneas que empiezan con `- ` = lista, línea en blanco = separación. Se convierte en `js/formato.js` (lo usan la web, el panel y los correos; siempre escapa el HTML).
- Editor con botones **N**, *C*, **• Lista** y vista previa en: Consultorio › "Texto para todas las citas" (hasta 600 caracteres) y "Regla de cancelación" (800).
- Nueva pestaña **Servicios** en el panel: elegir servicio y editar sus indicaciones (título + texto con formato; subir, bajar, quitar, agregar; máx. 15). Se guardan en `servicios/{id}.indicaciones`.
- ⚠ Resembrar con `/api/sembrar?…&forzar=1` vuelve a poner las indicaciones de `data/servicios.json` y borra las editadas en el panel.

## Lectura automática de la captura (agregado 2-dic-2026)

- Al elegir la captura, la app la lee con **Google Cloud Vision** (`api/_lib/lector.js`, desde `/api/abono` con `accion: 'leer'`) y llena sola el n.º de operación. También lee monto, fecha y si aparece el nombre del consultorio.
- Si algo no cuadra (monto distinto, captura de otro día, otro nombre, n.º escrito distinto al leído) se avisa a la paciente (puede enviar igual) y el pago queda con `pago.alertas`: el correo al doctor llega con asunto "⚠ Revisar pago con cuidado" y el panel lo marca. Si todo cuadra: "✓ La captura coincide".
- Si Google no puede leerla, la paciente escribe el número como antes.
- El n.º de operación puede tener **letras y números** (BBVA: `09B286A1C1F5`; Yape: `00034078`). Se guarda en mayúsculas, sin espacios. El casillero abre el teclado normal. El lector busca el código después de la etiqueta en la misma línea, en las siguientes o más abajo (constancias que listan primero las etiquetas y luego los valores). Las capturas ya leídas se reinterpretan con el texto guardado.
- Elección del código: se juntan los candidatos de la línea de la etiqueta y de las 13 siguientes y gana el de mayor puntaje (letras+números de 8 o más > solo números de 6 o más > 4–5 dígitos solo en la misma línea), luego el más cercano. Se descartan dígitos enmascarados (•7270, ***115), horas, años, montos y correos. El monto es el mayor "S/ …" de la constancia (no la comisión S/ 0.00).
- Cada imagen se lee una sola vez (`lecturas/{sha256}`); máximo 8 lecturas por cita. Costo: 1000 lecturas gratis al mes, luego US$ 1.50 por 1000.
- Requisitos: facturación activa en Google Cloud (hecho) y "Cloud Vision API" habilitada. `/estado` muestra "Lectura de capturas".

## Recordatorios, confirmar y cancelar, saldo a favor (agregado 2-dic-2026)

- (Valores por defecto; editables en el panel, ver abajo.) **Correo 24 h antes** con "✓ Sí, confirmo que asistiré" y "Necesito cancelar". Solo si la cita se confirmó con más de un día de anticipación (si no, el correo de confirmación hace de recordatorio).
- **Correo 12 h antes** (sin cancelar, con "escríbenos"). Nunca entre 9 p. m. y 7 a. m.: 9 p. m.–medianoche → 8 p. m. ese día; medianoche–5 a. m. → 8 p. m. del día anterior; 5–7 a. m. → 7 a. m.
- En la web no hay botones de confirmar/cancelar (decisión del doctor); solo en el correo de 24 h.
- **Confirmar:** `/api/cita?t=…&a=confirmar` se confirma con un toque (`cita.asistencia`). Panel: "✓ Asistirá".
- **Cancelar:** `/api/cita?t=…&a=cancelar` explica la regla y pide confirmar. Con ≥ 24 h el abono (más el saldo que haya usado) queda **a favor** (`pacientes/{id}.saldo`); con < 24 h no se devuelve. Libera la hora, borra el evento y avisa al consultorio por correo. Panel: grupo "Canceladas por la paciente".
- **Saldo a favor:** en la siguiente reserva se descuenta solo. Si cubre todo el abono, la cita queda confirmada al instante (`pago.metodo = 'saldo'`); si no, paga la diferencia y el saldo se descuenta al subir el abono.
- **Tarea horaria:** `/api/cita?tarea=recordatorios` (no repite envíos; candado de 4 min). La llama GitHub Actions cada hora (`.github/workflows/recordatorios.yml`, minuto 7) y Vercel una vez al día como respaldo (`vercel.json`, 8 a. m. Lima). Ojo: GitHub pausa las tareas programadas de un repositorio sin actividad durante 60 días.
- Funciones en `/api`: 10 de 12 (falta `whatsapp.js`).

## Recordatorios editables desde el panel (agregado 2-dic-2026)

- Panel › Consultorio › **Recordatorios a la paciente**: hasta 4 recordatorios; cada uno con horas antes (1, 2, 3, 4, 6, 8, 12, 18, 24, 36, 48 o 72), Correo y/o WhatsApp, con o sin botones "Confirmo / Necesito cancelar", y activo/apagado. Más el **silencio nocturno** (desde 7–11 p. m. hasta 5–8 a. m.). Muestra ejemplos en vivo para citas de 8:00, 12:30 y 18:00.
- Guardado en `config/consultorio.recordatorios` (id = `r<horas>`) y `config/consultorio.silencio`. Por defecto: 24 h con botones y 12 h sin botones, correo + WhatsApp, silencio 21:00–07:00.
- Regla del silencio (`js/horario-recordatorios.js`, la usan servidor y panel): si cae en las 2 últimas horas del silencio sale al terminar (7 a. m.); si no, 1 hora antes de que empiece el silencio, la noche anterior (8 p. m.).
- Si por un retraso tocan varios a la vez, se envía solo el más cercano a la cita. Cada uno se envía una vez por cita (`cita.recordatorios.r<horas>`).
- La opción WhatsApp queda guardada; se enviará cuando se conecte Meta (Módulo 4).

## WhatsApp (pendiente: cuenta de Meta)

- Decisión: **opción B**, número nuevo solo para avisos, conectado directo a la API de Meta (sin intermediario). El doctor tiene RUC.
- Mensajes: confirmación al pagar, recordatorio 24 h con "✓ Confirmo" / "Necesito cancelar", recordatorio 12 h, respuesta automática que deriva al 970 472 115.
- Pasos del doctor: chip nuevo (sin instalar WhatsApp), cuenta en business.facebook.com, verificación del negocio con RUC.

## Reglas

- **Plazo de 2 h de reloj** desde la reserva, a cualquier hora (antes contaba solo horas de atención). Con la anticipación mínima de 12 h, la hora siempre se libera al menos 10 h antes de la cita.
- Abono = `min(precio, max(mínimo, redondeo(precio × %)))`. Servicios con precio "a consultar": el mínimo.
- Un n.º de operación no se acepta en dos citas distintas (`operaciones/{numero}`).
- Si la paciente sube el abono después del plazo y la hora sigue libre, se acepta; si ya la tomó otra, se le pide escribir por WhatsApp.
- Regla de cancelación (texto editable): ≥ 24 h → el abono queda para reprogramar; < 24 h o no asiste → no se devuelve; si el consultorio cambia la cita → devolución total. La paciente la acepta antes de pagar.

## Datos nuevos en Firestore

- `citas/{id}`: + `abono`, `pago{monto, operacion, metodo, subidoEn, revision: por-revisar|recibido|no-llego, revisadoEn}`, `confirmadaPor` (abono|panel), `motivoCancelacion`, `avisos{calendario, correoDoctor, correoPaciente, errores[], en}`, `gcalEventId` (ya existía).
- `pagos/{citaId}`: captura (imagen), operación, monto. Aparte para que el panel cargue rápido.
- `operaciones/{numero}`: evita números repetidos.
- `config/consultorio`: + `qrPago`, `pagoNombre`, `pagoCelular`, `abonoPorcentaje` (30), `abonoMinimo` (30), `politicaCancelacion`, `correoAvisos`.

## Archivos

| Archivo | Cambio |
|---|---|
| `index.html` | Pantallas de abono, subir captura, confirmada, vencida/cancelada; paso 4 |
| `panel.html` | Pagos por revisar, ver captura, sección Pagos en Consultorio |
| `estado.html` | Filas de Gmail y Google Calendar |
| `api/abono.js` | Nuevo: ver cita por enlace y subir abono |
| `api/pago.js` | Nuevo: botones del correo |
| `api/_lib/confirmacion.js` | Nuevo: qué pasa al confirmar/cancelar |
| `api/_lib/correo.js` | Nuevo: Gmail y plantillas |
| `api/_lib/calendario.js` | Nuevo: Google Calendar con la cuenta de servicio |
| `api/_lib/consultorio.js` | Campos de pago, cálculo del abono |
| `api/_lib/agenda.js` | Plazo de reloj |
| `api/reservar.js`, `api/panel.js`, `api/salud.js`, `api/_lib/firebase.js` | Ajustes |
| `img/pago/qr.jpg` | QR de Plin por defecto |
| `package.json` | + `nodemailer` |

Funciones en `/api`: 9 de 12.

## Configuración pendiente (la hace el doctor, una vez)

1. **Gmail:** activar verificación en 2 pasos en ginecologodanielvillamizar@gmail.com → crear "Contraseña de aplicación" → en Vercel agregar `GMAIL_USUARIO` y `GMAIL_CLAVE_APP` → Redeploy.
2. **Google Calendar:** en Google Cloud (proyecto `citas-villamizar`) activar "Google Calendar API". En Google Calendar compartir el calendario con el correo de la cuenta de servicio (`app-citas@…`, se ve en `/estado`) con permiso "Hacer cambios en los eventos".
3. Revisar `/estado`: Correos y Google Calendar deben salir en verde.
4. Opcional: llenar el número de Yape/Plin en Panel › Consultorio › Pagos.
- Opcional: `GOOGLE_CALENDAR_ID` en Vercel si se quiere otro calendario que no sea el del correo de avisos.

## Siguiente

- Validación automática con los correos de Plin del banco (el doctor recibe un correo por cada Plin; falta saber qué banco).
- Reprogramar desde el panel (abono a cuenta de la nueva cita).
