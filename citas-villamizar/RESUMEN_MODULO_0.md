# App de citas · Resumen del Módulo 0 (Base)

**Estado:** ✅ terminado el 1-dic-2026. Página de estado en verde en https://citas.danielvillamizar.com (23 servicios, 1 profesional).

## Puesta en marcha (cómo quedó)

- **Dirección:** `citas.danielvillamizar.com` (CNAME en GoDaddy → Vercel). También responde `citas-villamizar.vercel.app`. La web principal `danielvillamizar.com` sigue en GitHub Pages (repo `gestamindapp/webvillamizar`), sin cambios.
- **Código:** repo `gestamindapp/citas-villamizar` (público; no contiene claves ni datos de pacientes). Cada commit en `main` publica solo en Vercel.
- **Vercel:** proyecto `citas-villamizar`, plan Hobby, Node 24.x. Variable `FIREBASE_SERVICE_ACCOUNT` en Production. `SEED_TOKEN` se borra tras sembrar.
- **Firebase:** proyecto `citas-villamizar`, Firestore en `southamerica-east1`. El servidor usa la cuenta de servicio **`app-citas@citas-villamizar.iam.gserviceaccount.com`** con rol **Usuario de Cloud Datastore** (la cuenta `firebase-adminsdk` original se borró tras exponerse su clave). Si un módulo futuro necesita otro servicio de Google (Storage, Auth), hay que agregarle ese rol.

## Forma de trabajo

- Un módulo por conversación, dentro de un Proyecto de Claude. Al empezar cada módulo se adjunta este resumen y los archivos que se van a tocar.
- Antes de escribir código: resumen, dudas, confirmación del doctor.
- Cambios puntuales; no reescribir archivos completos.
- Todo en español.

## Decisiones tomadas

- **Tecnología:** HTML + JavaScript sin compilación (como GestaMind). Funciones del servidor en `/api` sobre Vercel (Node 24). Firebase Firestore con `firebase-admin`.
- **Proyecto Firebase nuevo:** `citas-villamizar`, separado de GestaMind. Firestore en `southamerica-east1`.
- **Seguridad:** el navegador no toca la base de datos. Las reglas niegan todo; el servidor entra con la cuenta de servicio (variable `FIREBASE_SERVICE_ACCOUNT`). En el Módulo 3 se abre acceso solo al personal con sesión.
- **Varios profesionales:** desde el inicio. Cada servicio indica qué profesionales lo ofrecen.
- **Catálogo:** 28 servicios de Acuity unificados en 23. Se unieron las versiones con y sin consulta (endometriosis, transvaginal ginecológica, mamaria, genética, morfológica) en un solo servicio con la opción "Agregar consulta" (precio y minutos extra propios).
- **Zona horaria:** America/Lima (UTC−5, sin horario de verano). Las fechas se guardan en UTC.
- **Integraciones futuras previstas:** la cita guarda nombre, DNI y fecha de nacimiento con el mismo formato que la app de informes, y precio final para la app de finanzas.

## Modelo de datos (Firestore)

**`config/centro`** — nombre, zonaHoraria, moneda, pasoAgendaMin (15), anticipacionMinHoras (2), ventanaReservaDias (60), margenEntreCitasMin (0).

**`profesionales/{id}`** — nombre, especialidad, color, activo, orden, servicios[ids], horario (Módulo 1), googleCalendarId (Módulo 4).
Formato previsto de horario: `{ lun:[{inicio:"08:00",fin:"13:00"},{inicio:"15:00",fin:"20:00"}], mar:[…], … }`.

**`servicios/{id}`** — nombre, categoria, descripcion, duracionMin, precio (null = variable), consulta {precio, minutosExtra} o null, eg {requiereFUM, rangos:[[semMin, semMax]]} o null, indicaciones, activo, orden, profesionales[ids].
`rangos` es inclusivo: `[20,24]` = desde 20+0 hasta 24+6.

**`citas/{id}`** (Módulo 2) — profesionalId, servicioId, conConsulta, inicio, fin, estado (pendiente | confirmada | atendida | cancelada | no_asistio), paciente {nombres, apellidos, dni, fechaNacimiento, celular, correo, fum}, precio, origen (web | manual | whatsapp), tokenGestion, gcalEventId, creadoEn.
Las reservas se crean solo desde el servidor, dentro de una transacción que revisa choques de horario del mismo profesional (evita dobles reservas).

**`bloqueos/{id}`** (Módulo 1) — profesionalId (o null = todo el centro), inicio, fin, motivo.

**`usuarios/{uid}`** (Módulo 3) — rol (admin | profesional | recepcion), profesionalId.

## Catálogo (duración · precio · ventana EG)

| Servicio | Min | S/ | +Consulta | EG |
|---|---|---|---|---|
| Ecografía de endometriosis | 45 | 350 | +50 / +0 min | — |
| Consulta fertilidad + TV 5D | 45 | 300 | — | — |
| Consulta fertilidad + chequeo ginecológico | 45 | 500 | — | — |
| Seguimiento folicular | 15 | variable | — | — |
| Consulta de embarazo + ecografía | 30 | 250 | — | FUM |
| Inicio de control prenatal | 45 | 250 | — | FUM |
| Control prenatal mensual | 30 | 200 | — | FUM |
| TV obstétrica 5D | 15 | 150 | — | 6–11 |
| Ecografía obstétrica de control | 15 | 150 | — | 12–40 |
| Revelación de sexo 5D | 15 | 150 | — | 17–40 |
| Caritas fetales 5D | 20 | 250 | — | 28–32 |
| Consulta ginecológica | 30 | 150 | — | — |
| Ecografía TV ginecológica | 15 | 100 | +100 / +15 min | — |
| Paquete ginecológico + mamaria | 45 | 500 | — | — |
| Paquete ginecológico | 30 | 350 | — | — |
| Consulta + Pap + IVAA + Schiller | 25 | 250 | — | — |
| Consulta + Pap + IVAA | 25 | 220 | — | — |
| Consulta + TV + mamaria | 45 | 300 | — | — |
| Ecografía mamaria | 20 | 150 | +100 / +10 min | — |
| Consulta anticonceptivos | 30 | 150 | — | — |
| Ecografía genética 5D | 30 | 350 | +50 / +15 min | 12–14 |
| Ecografía morfológica 5D | 45 | 350 | +50 / +0 min | 20–24 |
| Ecografía de crecimiento | 25 | 280 | — | 28–32 y 35–37 |

## Pendiente para el Módulo 1 (Configuración)

1. Horario semanal de atención (y refrigerio).
2. Ventana de la ecografía genética: ¿12–14 como en Acuity, o 11+0 a 13+6 según la FMF?
3. Indicaciones de preparación de cada servicio que las tenga.
4. Precio del seguimiento folicular (o regla para calcularlo).
5. Confirmar valores del centro: anticipación mínima (2 h), reservas hasta 60 días, margen entre citas (0).
