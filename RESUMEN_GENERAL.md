# App de citas · Resumen general y hoja de ruta

**Última actualización:** 2-dic-2026 · **Estado:** **Módulo 3 cerrado** (abono, confirmación automática, lectura de capturas, Google Calendar como agenda común, recordatorios por correo, confirmar/cancelar, saldo a favor). **Siguiente:** Módulo 4 · WhatsApp (esperando chip nuevo y cuenta de Meta del doctor).
Para retomar en una conversación nueva: leer este archivo y `RESUMEN_MODULO_0/1/2/3.md` (están en el Proyecto de Claude y en el repositorio).

## Forma de trabajo (instrucciones del doctor)

- En cada paso: decir qué se entendió, proponer mejoras y **mostrar una maqueta antes de escribir el código final**.
- Todo **muy sencillo e intuitivo**: pacientes de distintos niveles de educación deben entender qué elegir, la fecha y la hora.
- Primero una versión funcional de prueba; luego crecer.
- Todo en español y **tratando de "tú"** al doctor (no "usted"). Cambios puntuales, no reescribir archivos completos.
- **Antes de hacer cambios, decirle al doctor qué se encontró** (diagnóstico primero).
- **Claude sube los cambios a GitHub** (rama `main`) cuando el doctor aprueba; Vercel publica solo. El doctor ya no sube archivos a mano. Si el doctor cambia algo directamente en GitHub, avisa antes.
- Todo lo que el doctor pueda querer cambiar (QR, montos, textos, indicaciones) debe ser **editable desde el panel**, sin pedirle comandos a Claude.
- Claude puede abrir `citas.danielvillamizar.com` para revisar. Las revisiones en la web real son de solo lectura: no crear reservas de prueba sin permiso, porque ocupan horas reales.
- Antes de publicar, Claude prueba con una base de datos simulada (Firestore en memoria, Gmail/Calendar/Vision falsos) y un navegador sin pantalla.

## Dónde vive cada cosa

| Qué | Dónde |
|---|---|
| App de citas | https://citas.danielvillamizar.com (también `citas-villamizar.vercel.app`) |
| Panel | `/panel` (clave `ADMIN_CLAVE`): Citas, Días bloqueados, Servicios, Consultorio. Estado del sistema en `/estado` |
| Código | GitHub `gestamindapp/citas-villamizar` (público, sin claves) |
| Web principal | `danielvillamizar.com`, GitHub Pages, repo `gestamindapp/webvillamizar` (no se toca) |
| Servidor | Vercel, proyecto `citas-villamizar`, plan Hobby, Node 24 (máx. 12 funciones en `/api`; hoy hay 10) |
| Base de datos | Firebase `citas-villamizar` (proyecto Google Cloud n.º 763578389635, con facturación), Firestore `southamerica-east1`, cuenta de servicio `app-citas@citas-villamizar.iam.gserviceaccount.com` |
| Dominio | GoDaddy: CNAME `citas` → Vercel |
| Correos | Gmail ginecologodanielvillamizar@gmail.com con contraseña de aplicación "App Citas" |
| Agenda central | Google Calendar de ginecologodanielvillamizar@gmail.com, compartido con la cuenta de servicio. La app lee sus eventos (citas de Acuity incluidas) como horas ocupadas |
| Lectura de capturas | Google Cloud Vision (habilitado, 1000 lecturas gratis al mes) |
| Recordatorios | GitHub Actions cada hora + Vercel cron diario → `/api/cita?tarea=recordatorios` |
| Maquetas | Lienzos de diseño "Maqueta Módulo 2 · Reserva de citas" y "Maqueta Módulo 3 · Abono y confirmación" (incluye recordatorios y WhatsApp) |

Para cargar cambios del catálogo o del horario: agregar `SEED_TOKEN` en Vercel, abrir `/api/sembrar?token=…&forzar=1`, luego borrar `SEED_TOKEN` y hacer Redeploy. ⚠ Resembrar borra las indicaciones editadas en el panel.

## Hecho

**Módulo 0 · Base:** Vercel + Firebase + dominio propio.

**Módulo 1 · Configuración:** horario lun–vie 8–13 y 15–19, anticipación 12 h, 30 días, paso 15 min. 25 servicios con imágenes en 5 categorías. HyCoSy e histerosonografía: consulta +S/ 100 / +15 min. Panel de feriados y bloqueos.

**Módulo 2 · Reserva** (`RESUMEN_MODULO_2.md`): servicio → FUM → fecha y hora → DNI + fecha de nacimiento → datos. Transacción contra dobles reservas.

**Módulo 3 · Abono y confirmación automática** (`RESUMEN_MODULO_3.md`, cerrado el 2-dic-2026):
- Paso 4 "Abono": QR editable desde el panel, 30 % (mínimo S/ 30), regla de cancelación aceptada, captura → **cita confirmada sola**.
- **Lectura automática de la captura** (Google Vision): n.º de operación (con letras o solo números), monto, fecha y nombre; avisa si algo no cuadra.
- Al confirmar: evento en Google Calendar (amarillo → verde), correo al consultorio con la captura y botones "Pago recibido" / "No llegó", correo a la paciente.
- **Google Calendar como agenda común:** las horas ocupadas en el calendario (Acuity, eventos a mano) no se ofrecen.
- **Recordatorios editables en el panel** (horas antes, correo/WhatsApp, botones, silencio nocturno). Por defecto 24 h con "Confirmo" / "Necesito cancelar" y 12 h, nunca de 9 p. m. a 7 a. m. **Saldo a favor** al cancelar con ≥ 24 h, que se usa solo en la siguiente reserva.
- **Textos con formato** (negrita, cursiva, listas) y pestaña **Servicios** para editar indicaciones.
- Panel: pagos por revisar, ver captura, reintentar avisos, asistencia, cancelaciones.

## Decisiones del doctor (2-dic-2026)

- Abono **30 %** del total, **mínimo S/ 30**, soles enteros. Plazo de pago: **2 horas de reloj**.
- Cancelación: ≥ 24 h → abono a favor para la próxima cita; < 24 h o no asiste → no se devuelve; si el consultorio cambia la cita → devolución total.
- Confirmar/cancelar **solo desde el correo de 24 h** (no en la web).
- **Correo de la paciente: opcional** (no obligatorio), aun sin WhatsApp.
- WhatsApp: **opción B** (número nuevo solo para avisos, directo con Meta). Tiene RUC.
- **Medicloud no respondió** → Google Calendar es la agenda central.

## Hoja de ruta

1. **Módulo 4 · WhatsApp** (siguiente): confirmación, recordatorio 24 h con botones, recordatorio 12 h, respuesta automática que deriva al 970 472 115. Pasos del doctor: chip nuevo, cuenta en business.facebook.com, verificación con RUC. Costo aprox. US$ 41/mes (400 citas × 3 mensajes). Falta 1 función en `/api` (`whatsapp.js`, quedarían 11 de 12).
2. Arranque con pacientes: marcha blanca de una semana junto a Acuity; luego reemplazar el enlace de Acuity.
3. **Validación automática del Plin** leyendo los correos del banco (BBVA).
4. **Inicio de sesión con Google** (doctor y recepción) en lugar de `ADMIN_CLAVE`; **reprogramar** citas.
5. **Panel de edición**: servicios (precio, duración, activar/pausar), imágenes, diseño, horario semanal.
6. **Software integral del consultorio** (citas + informes + administración).
- Idea en evaluación: **app de citas para la esposa del doctor**, más sencilla, con lo mismo incluido (ver conversación del 2-dic-2026: recomendación = mismo código, instalación separada).

## Pendientes menores

- En **Acuity**, activar que revise Google Calendar para que no ofrezca las horas que reserva esta app.
- El doctor llena Panel › Consultorio (dirección, referencia, Maps, logo) y, si quiere, el número de Yape/Plin.
- Imágenes para control prenatal mensual, HyCoSy e histerosonografía.

## Datos útiles

- Marca: azul `#85B2C4` (acción `#3B7A91`), rosa `#F0AAB4`, gris `#5A5A59`. Tipografías Poppins (títulos) y Mulish (texto).
- WhatsApp de citas: 970 472 115. Acuity actual: `doctorvillamizar.as.me` (sigue activo mientras tanto).
- Banco del doctor para Plin: BBVA (sus constancias tienen n.º de operación con letras).
- Variables en Vercel: `FIREBASE_SERVICE_ACCOUNT`, `ADMIN_CLAVE`, `GMAIL_USUARIO`, `GMAIL_CLAVE_APP` (fijas); `GOOGLE_CALENDAR_ID`, `APP_URL` (opcionales); `SEED_TOKEN` (solo al resembrar).
