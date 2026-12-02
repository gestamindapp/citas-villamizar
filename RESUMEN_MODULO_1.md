# App de citas · Resumen del Módulo 1 (Configuración)

**Estado:** ✅ terminado y publicado el 1-dic-2026. `/prueba` y `/panel` probados por el doctor en citas.danielvillamizar.com.

## Configuración aplicada

- **Horario:** lun–vie 8:00–13:00 y 15:00–19:00. Sábado y domingo cerrado.
- **Centro:** anticipación mínima 12 h · reservas hasta 30 días · margen entre citas 0 · paso de agenda 15 min.
- **Catálogo:** 25 servicios. Nuevos: HyCoSy (30 min, S/ 600) e Histerosonografía (30 min, S/ 400), ambos con "agregar consulta" +S/ 100 / +15 min (supuesto: 15 min, por confirmar). Seguimiento folicular S/ 50. Ecografía genética 11+0 a 13+6 (`rangos [[11,13]]`).
- **Reserva hasta el día anterior a las 17:00** (`cierreDiaAnterior`): Ecografía de endometriosis y HyCoSy, por la preparación.
- **Indicaciones** (texto, campo `indicaciones: [{titulo, texto}]`): endometriosis (de la infografía del doctor), HyCoSy e histerosonografía (borradores aprobados por el doctor).
- **Feriados:** el doctor suele atender. No se bloquean solos: el panel muestra los 16 feriados nacionales de cada mes con "Atiendo / Cerrado". Feriados extraordinarios se bloquean a mano.

## Archivos nuevos

| Archivo | Para qué |
|---|---|
| `api/_lib/agenda.js` | Cálculo de horas libres (funciones puras, hora de Lima) |
| `api/_lib/feriados.js` | 16 feriados nacionales, con Jueves y Viernes Santo calculados |
| `api/servicios.js` | `GET /api/servicios` — catálogo público |
| `api/disponibilidad.js` | `GET /api/disponibilidad?servicio=&consulta=&fecha=` — días y horas (solo lectura) |
| `api/panel.js` | `GET/POST /api/panel` — feriados y bloqueos, protegido con `ADMIN_CLAVE` |
| `prueba.html` | Vista previa de horarios (`/prueba`) |
| `panel.html` | Panel de días bloqueados (`/panel`) |
| `vercel.json` | `cleanUrls` para direcciones sin `.html` |

## Reglas del cálculo

- Una hora se ofrece si cabe completa dentro del tramo (duración del servicio + minutos extra de la consulta si se marca).
- Ocupan agenda: citas en estado `pendiente` o `confirmada` y cualquier `bloqueo` (con `profesionalId` null = todo el centro).
- Bloqueo de días completos: desde las 00:00 del primer día hasta las 00:00 del día siguiente al último (hora de Lima). Los feriados usan el id `feriado-AAAA-MM-DD`.
- Consultas a Firestore por un solo campo (sin índices compuestos); el resto se filtra en el servidor.
- Por ahora un profesional por servicio (el primero de `profesionales`).

## Variables en Vercel

- `FIREBASE_SERVICE_ACCOUNT` (fija)
- `ADMIN_CLAVE` (fija, clave del panel; provisional hasta el Módulo 3)
- `SEED_TOKEN` (solo mientras se resiembra; luego se borra)

## Pendiente

- Confirmar los 15 min extra de la consulta en HyCoSy e histerosonografía.
- Módulo 2: reserva (datos de la paciente, FUM y semanas, transacción contra choques).
