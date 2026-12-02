# App de citas · Resumen del Módulo 2 (Reserva)

**Estado:** código listo el 2-dic-2026, probado con una base de datos simulada. Falta publicarlo y probarlo en citas.danielvillamizar.com.

## Qué hace

**Paciente** (`/`, antes era la página de estado, que pasó a `/estado`):
1. **Servicio**: categoría → servicio (+ consulta si aplica).
2. **FUM** (solo servicios de embarazo), antes de la fecha: muestra "Hoy tienes X semanas" y el rango ideal. Si no la recuerda: "unas X semanas" o "No sé". Nunca impide reservar.
3. **Fecha y hora**: al tocar un día dice cuántas semanas tendrá ese día (verde si está en rango, amarillo si no).
4. **Quién eres**: DNI (o carné de extranjería / pasaporte) + fecha de nacimiento (día, mes, año en casillas).
   - **Ya registrada** (coinciden documento y fecha): "¡Hola de nuevo, María Elena!" y solo confirma el celular (o escribe el nuevo).
   - **Nueva**: nombres, apellidos, celular; correo opcional.
   - Casilla de consentimiento obligatoria.
5. **Listo**: resumen, código (VZ-XXXX), "¿Qué sigue?" (el consultorio te enviará la confirmación por WhatsApp a tu número), "te guardamos la hora hasta…", indicaciones del servicio + texto general, y un botón discreto "¿Tienes dudas? Escríbenos".

**Panel** (`/panel`, misma clave `ADMIN_CLAVE`), tres pestañas:
- **Citas**: Por confirmar (con cuenta regresiva), Confirmadas, Vencidas. Confirmar / Cancelar / Abrir WhatsApp. Se actualiza cada minuto.
  - Al confirmar aparece **"Enviar confirmación por WhatsApp"**: abre WhatsApp con el mensaje listo para la paciente (servicio, día, hora, lugar, mapa, código, indicaciones de preparación y texto general). Al tocarlo queda anotado "✓ Confirmación enviada · hora" (con "Reenviar").
- **Días bloqueados**: lo del Módulo 1, sin cambios.
- **Consultorio**: logo, nombre, subtítulo, dirección, referencia, Google Maps, WhatsApp, texto general, plazo para confirmar, máximo de pendientes.

## Reglas

- La cita nace **pendiente** y ocupa la hora durante el plazo (2 h por defecto), **contado solo en horario de atención**. Si se reserva de noche, el plazo empieza al abrir. Nunca vence después del inicio de la cita.
- Vencida = la hora queda libre (se calcula al leer; no hace falta un proceso programado). En el panel se puede "Confirmar igual" si la hora sigue libre.
- Máximo **2 pendientes por documento** (editable).
- Reconocimiento: documento + fecha de nacimiento. 5 fechas equivocadas → ese documento se bloquea 15 min (en identificar y en reservar).
- Contra dobles reservas: transacción con un documento candado `turnos/{profesional}_{fecha}`; dentro se recalcula la hora con las mismas reglas que ve la paciente.
- Campo trampa oculto contra robots.

## Datos nuevos en Firestore

- **`pacientes/{TIPO-NUMERO}`** (ej. `DNI-45871236`): nombres, apellidos, tipoDoc, dni, fechaNacimiento, celular, correo, celularesAnteriores[], intentos, creadoEn.
- **`citas/{id}`**: codigo, profesionalId, avisadaEn (cuándo se envió la confirmación), servicioId, servicioNombre, conConsulta, inicio, fin, estado, **venceEn**, pacienteId, pacienteNueva, paciente{…, fum, semanasAprox}, eg{dias, texto, aprox, fueraDeRango}, requiereFUM, precio, origen, tokenGestion, gcalEventId, creadoEn, confirmadaEn/canceladaEn.
- **`config/consultorio`**: datos de la pestaña Consultorio (logo guardado como imagen pequeña dentro del documento).
- **`turnos/{profesional}_{fecha}`**: solo candado, sin datos.

## Archivos

| Archivo | Cambio |
|---|---|
| `index.html` | Nueva página de reserva |
| `estado.html` | Página de estado (antes `index.html`) |
| `panel.html` | Pestañas Citas y Consultorio |
| `api/reservar.js` | Nuevo: crea la cita |
| `api/identificar.js` | Nuevo: reconoce a la paciente |
| `api/_lib/ocupacion.js` | Nuevo: lee bloqueos y citas que ocupan |
| `api/_lib/consultorio.js` | Nuevo: datos del consultorio |
| `api/_lib/paciente.js` | Nuevo: validación de documento, fecha, celular |
| `api/_lib/agenda.js` | + plazo en horario de atención, semanas |
| `api/disponibilidad.js` | Usa ocupacion.js (las vencidas ya no ocupan) |
| `api/servicios.js` | Devuelve también los datos del consultorio |
| `api/panel.js` | Citas, confirmar/cancelar, consultorio |
| `vercel.json` | `/prueba` redirige a `/` |

## Pendiente / siguiente

- El doctor ya no recibe un WhatsApp de la paciente al reservar: debe revisar el panel (la pestaña del navegador muestra "(2) Panel" con las pendientes). En el siguiente módulo: aviso automático al doctor (correo) y confirmación automática a la paciente tras el abono.

- El doctor llena la pestaña Consultorio (dirección, logo).
- `prueba.html` se puede borrar del repositorio (ya redirige).
- **Abono Yape/Plin** (módulo aparte): será la forma de confirmar. La paciente sube la captura y la app confirma. Ojo: una captura se puede falsificar; revisar en ese módulo cómo validarla (monto, número de operación, comparar con las notificaciones de Yape).
- Módulo 3: inicio de sesión con Google en lugar de `ADMIN_CLAVE`.
