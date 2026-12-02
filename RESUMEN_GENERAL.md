# App de citas · Resumen general y hoja de ruta

**Última actualización:** 2-dic-2026 · **Estado:** Módulo 3 (abono y confirmación automática) programado, probado y subido. **Falta:** que el doctor configure Gmail y Google Calendar y una prueba real.
Para retomar en una conversación nueva: leer este archivo y `RESUMEN_MODULO_0/1/2/3.md` (están en el Proyecto de Claude y en el repositorio).

## Forma de trabajo (instrucciones del doctor)

- En cada paso: decir qué se entendió, proponer mejoras y **mostrar una maqueta antes de escribir el código final**.
- Todo **muy sencillo e intuitivo**: pacientes de distintos niveles de educación deben entender qué elegir, la fecha y la hora.
- Primero una versión funcional de prueba; luego crecer.
- Todo en español y **tratando de "tú"** al doctor (no "usted"). Cambios puntuales, no reescribir archivos completos.
- **Claude sube los cambios a GitHub** (rama `main`) cuando el doctor aprueba; Vercel publica solo. El doctor ya no sube archivos a mano. Si el doctor cambia algo directamente en GitHub, avisa antes.
- Todo lo que el doctor pueda querer cambiar (QR, montos, textos) debe ser **editable desde el panel**, sin pedirle comandos a Claude.
- Claude puede abrir `citas.danielvillamizar.com` para revisar (dominio agregado a los permitidos). Las revisiones en la web real son de solo lectura: no crear reservas de prueba sin permiso, porque ocupan horas reales.
- Antes de publicar, Claude prueba con una base de datos simulada y un navegador sin pantalla (el emulador de Firestore no se puede descargar en el entorno de Claude: se usa un Firestore en memoria).

## Dónde vive cada cosa

| Qué | Dónde |
|---|---|
| App de citas | https://citas.danielvillamizar.com (también `citas-villamizar.vercel.app`) |
| Panel | `/panel` (clave `ADMIN_CLAVE`), estado del sistema en `/estado` |
| Código | GitHub `gestamindapp/citas-villamizar` (público, sin claves) |
| Web principal | `danielvillamizar.com`, GitHub Pages, repo `gestamindapp/webvillamizar` (no se toca) |
| Servidor | Vercel, proyecto `citas-villamizar`, plan Hobby, Node 24 (máx. 12 funciones en `/api`; hoy hay 9) |
| Base de datos | Firebase `citas-villamizar`, Firestore `southamerica-east1`, cuenta de servicio `app-citas@…` (rol Usuario de Cloud Datastore) |
| Dominio | GoDaddy: CNAME `citas` → Vercel |
| Correos | Gmail ginecologodanielvillamizar@gmail.com con contraseña de aplicación |
| Agenda central | Google Calendar de ginecologodanielvillamizar@gmail.com, compartido con la cuenta de servicio |
| Maquetas | Lienzos de diseño "Maqueta Módulo 2 · Reserva de citas" y "Maqueta Módulo 3 · Abono y confirmación" |

Para cargar cambios del catálogo o del horario: agregar `SEED_TOKEN` en Vercel, abrir `/api/sembrar?token=…&forzar=1`, luego borrar `SEED_TOKEN` y hacer Redeploy.

## Hecho

**Módulo 0 · Base:** Vercel + Firebase + dominio propio.

**Módulo 1 · Configuración:** horario lun–vie 8–13 y 15–19, anticipación 12 h, 30 días, paso 15 min. 25 servicios con imágenes en 5 categorías, indicaciones de preparación. HyCoSy e histerosonografía: consulta +S/ 100 / +15 min. Panel de feriados y bloqueos.

**Módulo 2 · Reserva** (`RESUMEN_MODULO_2.md`): servicio → FUM → fecha y hora → DNI + fecha de nacimiento → datos. Máx. 2 pendientes por paciente. Transacción contra dobles reservas. Panel con Citas, Días bloqueados y Consultorio.

**Módulo 3 · Abono y confirmación automática** (`RESUMEN_MODULO_3.md`):
- Paso 4 "Abono": QR de Yape/Plin (un solo QR sirve para ambos), monto (30 %, mínimo S/ 30), regla de cancelación aceptada, subir captura + n.º de operación → **cita confirmada sola**.
- Al confirmar: evento en Google Calendar (amarillo → verde al revisar), correo al consultorio con la captura y botones "Pago recibido" / "No llegó", correo a la paciente.
- Plazo de 2 h **de reloj**; si no paga, la hora se libera.
- Panel: "Pagos por revisar", "Ver captura", y sección **Pagos** en Consultorio (QR, nombre, número, %, mínimo, regla, correo de avisos).

## Decisiones del doctor (2-dic-2026)

- Abono **30 %** del total, **mínimo S/ 30**, soles enteros.
- Plazo de pago: **2 horas de reloj** desde la reserva.
- Cancelación: ≥ 24 h → abono queda para reprogramar; < 24 h o no asiste → no se devuelve; si el consultorio cambia la cita → devolución total.
- **Medicloud no respondió** → Google Calendar es la agenda central.
- El banco del doctor le envía un correo por cada Plin recibido (sirve para validar pagos automáticamente más adelante; falta saber qué banco).

## Visión acordada

El doctor **no debe tener que vigilar el panel**. Todo gira alrededor de un momento: **la cita queda confirmada**, y eso dispara lo demás automáticamente. El panel queda solo para excepciones.
A futuro, un **software propio del consultorio** que una citas, informes ecográficos y administración.

## Hoja de ruta

1. **Terminar Módulo 3:** configurar Gmail y Calendar (pasos en `RESUMEN_MODULO_3.md`), prueba real.
2. **Validación automática del Plin** leyendo los correos del banco.
3. **Inicio de sesión con Google** (doctor y recepción) en lugar de `ADMIN_CLAVE`; **reprogramar** citas (abono a cuenta).
4. **Panel de edición**: servicios (precio, duración, textos, activar/pausar), imágenes, diseño, horario semanal.
5. **Software integral del consultorio** (citas + informes + administración).
- WhatsApp automático (API de WhatsApp Business de Meta, con costo por mensaje) cuando se decida.

## Pendientes menores

- Imágenes para control prenatal mensual, HyCoSy e histerosonografía.
- El doctor llena la pestaña Consultorio (dirección, logo, Maps) y, si quiere, el número de Yape/Plin.
- Qué banco envía los correos de Plin.

## Datos útiles

- Marca: azul `#85B2C4` (acción `#3B7A91`), rosa `#F0AAB4`, gris `#5A5A59`. Tipografías Poppins (títulos) y Mulish (texto).
- WhatsApp de citas: 970 472 115. Acuity actual: `doctorvillamizar.as.me` (sigue activo mientras tanto).
- Variables en Vercel: `FIREBASE_SERVICE_ACCOUNT`, `ADMIN_CLAVE`, `GMAIL_USUARIO`, `GMAIL_CLAVE_APP` (fijas); `GOOGLE_CALENDAR_ID`, `APP_URL` (opcionales); `SEED_TOKEN` (solo al resembrar).
