# App de citas · Resumen general y hoja de ruta

**Última actualización:** 2-dic-2026 · **Estado:** Módulo 2 terminado y publicado. **Siguiente:** Módulo 3, "Abono y confirmación automática".
Para retomar en una conversación nueva: leer este archivo y `RESUMEN_MODULO_0/1/2.md` (están en el Proyecto de Claude y en el repositorio).

## Forma de trabajo (instrucciones del doctor)

- En cada paso: decir qué se entendió, proponer mejoras y **mostrar una maqueta antes de escribir el código final**.
- Todo **muy sencillo e intuitivo**: pacientes de distintos niveles de educación deben entender qué elegir, la fecha y la hora.
- Primero una versión funcional de prueba; luego crecer.
- Todo en español y **tratando de "tú"** al doctor (no "usted"). Cambios puntuales, no reescribir archivos completos.
- **Claude sube los cambios a GitHub** (rama `main`) cuando el doctor aprueba; Vercel publica solo. El doctor ya no sube archivos a mano. Si el doctor cambia algo directamente en GitHub, avisa antes.
- Claude puede abrir `citas.danielvillamizar.com` para revisar (dominio agregado a los permitidos). Las revisiones en la web real son de solo lectura: no crear reservas de prueba sin permiso, porque ocupan horas reales.
- Antes de publicar, Claude prueba con una base de datos simulada y un navegador sin pantalla.

## Dónde vive cada cosa

| Qué | Dónde |
|---|---|
| App de citas | https://citas.danielvillamizar.com (también `citas-villamizar.vercel.app`) |
| Panel | `/panel` (clave `ADMIN_CLAVE`), estado del sistema en `/estado` |
| Código | GitHub `gestamindapp/citas-villamizar` (público, sin claves) |
| Web principal | `danielvillamizar.com`, GitHub Pages, repo `gestamindapp/webvillamizar` (no se toca) |
| Servidor | Vercel, proyecto `citas-villamizar`, plan Hobby, Node 24 (máx. 12 funciones en `/api`; hoy hay 7) |
| Base de datos | Firebase `citas-villamizar`, Firestore `southamerica-east1`, cuenta de servicio `app-citas@…` (rol Usuario de Cloud Datastore) |
| Dominio | GoDaddy: CNAME `citas` → Vercel |
| Maqueta Módulo 2 | Lienzo de diseño "Maqueta Módulo 2 · Reserva de citas" |

Para cargar cambios del catálogo o del horario: agregar `SEED_TOKEN` en Vercel, abrir `/api/sembrar?token=…&forzar=1`, luego borrar `SEED_TOKEN` y hacer Redeploy.

## Hecho

**Módulo 0 · Base:** Vercel + Firebase + dominio propio.

**Módulo 1 · Configuración:** horario lun–vie 8–13 y 15–19, anticipación 12 h, 30 días, paso 15 min. 25 servicios con imágenes en 5 categorías, indicaciones de preparación. HyCoSy e histerosonografía: consulta +S/ 100 / +15 min (confirmado). Panel de feriados y bloqueos.

**Módulo 2 · Reserva** (detalle en `RESUMEN_MODULO_2.md`):
- Reserva en `/`: servicio → FUM (embarazo, avisa si está fuera de rango, sin bloquear) → fecha y hora → DNI + fecha de nacimiento → datos (nueva) o "¡Hola de nuevo!" (registrada, solo confirma celular) → pantalla final con "¿Qué sigue?" y "¿Tienes dudas? Escríbenos".
- Cita **pendiente** con plazo de 2 h **en horario de atención**; si no se confirma, la hora se libera sola. Máx. 2 pendientes por paciente. Transacción contra dobles reservas.
- Panel: **Citas** (confirmar, cancelar, "Enviar confirmación por WhatsApp" con mensaje listo y registro de envío), **Días bloqueados**, **Consultorio** (logo, nombre, dirección, Maps, WhatsApp, texto general "Llega 15 minutos antes y trae tu DNI.", plazo, máx. pendientes).

## Visión acordada (2-dic-2026)

El doctor **no debe tener que vigilar el panel**. Todo gira alrededor de un momento: **la cita queda confirmada**, y eso dispara lo demás automáticamente. El panel queda solo para excepciones (cancelar, reprogramar, pago dudoso).
A futuro, un **software propio del consultorio** que una citas, informes ecográficos y administración. Esta app ya guarda las pacientes por DNI + fecha de nacimiento (mismo formato que la app de informes) y el precio de cada cita (para finanzas).

## Hoja de ruta

1. **Módulo 3 · Abono y confirmación automática** (siguiente):
   - La paciente reserva → ve el QR de Yape/Plin y el monto → sube la captura → la cita se confirma sola.
   - Validación del pago: una captura se puede falsificar. Proponer cómo validar (monto, número de operación, quizá cruzar con las notificaciones de Yape) y qué casos van a revisión manual.
   - Al confirmarse: **correo al consultorio**, **evento en Google Calendar** (probablemente compartiendo el calendario con la cuenta de servicio), **confirmación a la paciente** por correo (WhatsApp automático más adelante, requiere API de WhatsApp Business de Meta, con costo por mensaje y verificación del negocio).
   - El plazo de 2 h pasaría a ser el plazo para subir el abono.
   - **Medicloud:** no se encontró información pública de integración. El doctor consulta a su soporte (¿API? ¿lee un calendario externo?). Mientras tanto, Google Calendar es la agenda central.
2. **Inicio de sesión con Google** (doctor y recepción) en lugar de `ADMIN_CLAVE`; reprogramar citas.
3. **Panel de edición**: servicios (precio, duración, textos, activar/pausar), imágenes, diseño, horario semanal.
4. **Software integral del consultorio** (citas + informes + administración).

## Preguntas abiertas para empezar el Módulo 3

1. Correo del consultorio que recibirá los avisos.
2. Cuenta de Google del calendario de citas (¿la misma del correo?).
3. Monto del abono: ¿fijo (ej. S/ 50) o porcentaje del precio? ¿Igual para todos los servicios?
4. Datos de Yape/Plin: imagen del QR y nombre que aparece al pagar.
5. Respuesta de Medicloud sobre integración.
6. ¿Qué pasa si la paciente no paga a tiempo o si el pago no coincide? (propuesta: se libera la hora y pasa a revisión).

## Pendientes menores

- Imágenes para control prenatal mensual, HyCoSy e histerosonografía.
- El doctor llena la pestaña Consultorio (dirección, logo, Maps).

## Datos útiles

- Marca: azul `#85B2C4` (acción `#3B7A91`), rosa `#F0AAB4`, gris `#5A5A59`. Tipografías Poppins (títulos) y Mulish (texto).
- WhatsApp de citas: 970 472 115. Acuity actual: `doctorvillamizar.as.me` (sigue activo mientras tanto).
- Variables en Vercel: `FIREBASE_SERVICE_ACCOUNT` (fija), `ADMIN_CLAVE` (fija), `SEED_TOKEN` (solo al resembrar).
