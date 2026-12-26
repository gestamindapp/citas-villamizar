# App de citas · Resumen del Módulo 7 (Acceso al panel)

**Fecha:** 15-dic-2026. Maqueta: lienzo "Maqueta Módulo 7 · Acceso al panel".

## Qué hace
- **Entrar con Google** (Firebase Authentication). Solo entran el administrador principal y los correos de Panel › Usuarios.
- **Administrador principal:** el correo de `ADMIN_PRINCIPAL`. Nadie puede quitarle el acceso ni cambiar sus permisos desde la app. Solo él agrega, cambia o quita administradores.
- **Administradores:** todo el panel. Agregan, cambian o quitan asistentes.
- **Asistentes:** acceso completo (todo menos Usuarios) o solo las secciones elegidas: Citas, Pacientes, Mensajes, Días bloqueados, WhatsApp, Servicios, Configuración del consultorio, Acciones delicadas.
- **Panel › Usuarios:** lista, "+ Agregar persona" (nombre, correo de Google, rol, permisos), "Editar permisos" y "Quitar acceso" (pide tocar dos veces). Un cambio vale al instante, también en sesiones abiertas.
- **Cierre tras 3 horas sin uso.** Lo revisa el servidor. Las actualizaciones automáticas del panel no cuentan como uso. Botón "Salir".
- **Acciones delicadas** (borrar paciente, empezar desde cero): piden volver a entrar con Google (válido 5 min) o escribir otra vez la clave.
- **Clave de emergencia** (`ADMIN_CLAVE`): entra como administrador principal. 5 intentos fallidos la bloquean 15 min. Cada uso queda en el registro.
- **Registro:** guarda el correo de quien hizo cada cambio (correcciones, eliminaciones, accesos). Las respuestas de la bandeja guardan quién respondió.
- **Borrar paciente** ahora borra también sus conversaciones de la bandeja (por ficha, celular y BSUID).

## Técnico
- `api/_lib/acceso.js` (nuevo). Cambios en `api/panel.js` (sesión y permiso por sección antes de cada pedido), `api/_lib/pacientes.js`, `api/_lib/bandeja.js`, `panel.html`.
- Sesión: cookie `panel_ses` (HttpOnly, Secure, SameSite=Strict, Path=/api). En la base solo va su hash: `sesiones/{sha256}` → { correo, nombre, via, creadaEn, ultimoUso }.
- `usuarios/{correo}` → { nombre, correo, rol: admin|asistente, acceso: completo|secciones, secciones[], ultimoIngreso, creadoPor… }.
- `acceso/clave` → intentos fallidos de la clave.
- **Entrar con Google en la misma pestaña (26-dic):** antes una ventana en `firebaseapp.com` perdía su dato temporal en el iPhone ("missing initial state"). Ahora: `google-iniciar` (Firebase `createAuthUri`; cookie `panel_ida`, 10 min) → Google → `/panel?state=…&code=…` → `google-terminar` (`signInWithIdp` en el servidor). Ya no se carga Firebase JS en el navegador. Requiere `https://citas.danielvillamizar.com/panel` en Google Cloud › Clientes › Web client › URI de redireccionamiento autorizados. Desde `vercel.app` pasa primero al dominio oficial.
- La confirmación de acciones delicadas queda en la sesión (`reconfirmadoEn`): 5 min y una sola acción.
- Siguen siendo 11 funciones en `/api`. `x-clave` ya no se usa.
- **No cambiar `ADMIN_CLAVE`** sin pensarlo: también firma los enlaces y botones de WhatsApp ya enviados.
- Pruebas: 53 escenarios con Firestore en memoria y un navegador sin pantalla a 420 px.

## Pasos del doctor
1. Firebase › Authentication › Comenzar › Google › Habilitar.
2. Authentication › Configuración › Dominios autorizados: agregar `citas.danielvillamizar.com` y `citas-villamizar.vercel.app`.
3. Configuración del proyecto › General: copiar la **Clave de API web** (si no aparece, "Agregar app" › Web).
4. Vercel › Environment Variables: `FIREBASE_API_KEY` = esa clave y `ADMIN_PRINCIPAL` = tu Gmail. Luego Redeploy.
5. Entrar con Google y agregar a Kiara y Lucía en Panel › Usuarios.
