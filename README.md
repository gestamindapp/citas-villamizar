# App de citas · Módulo 0: puesta en marcha

Objetivo: dejar la app en línea en Vercel, conectada a un proyecto nuevo de Firebase y con tus 23 servicios cargados. Tiempo estimado: 20–30 minutos. Hazlo desde tu Mac.

## Paso 1 · Crear el proyecto en Firebase

1. Entra a **console.firebase.google.com** → **Agregar proyecto**.
2. Nombre: `citas-villamizar`. Desactiva Google Analytics (no hace falta) → **Crear proyecto**.
3. Menú izquierdo → **Compilación → Firestore Database → Crear base de datos**. (Si el menú tiene otros nombres, busca "Firestore" en el buscador de la consola.)
   - Ubicación: **southamerica-east1 (São Paulo)**, la más cercana a Perú. No se puede cambiar después.
   - Modo: **producción**.
4. Pestaña **Reglas** → borra lo que hay, pega el contenido de `firestore.rules` → **Publicar**.

## Paso 2 · Descargar la clave del servidor

1. Engranaje ⚙️ → **Configuración del proyecto → Cuentas de servicio**.
2. **Generar nueva clave privada** → se descarga un archivo `.json`.
3. Guárdalo en un lugar seguro. **No lo subas a GitHub ni lo pegues en el chat**: da acceso total a la base de datos.

## Paso 3 · Subir el código a GitHub

1. En **github.com** → **New repository** → nombre `citas-villamizar` → **Private** → **Create**.
2. En la página del repositorio vacío → **uploading an existing file**.
3. Arrastra **el contenido** de la carpeta `citas-villamizar` (las carpetas `api` y `data`, y los archivos sueltos) → **Commit changes**.
   - Si `.gitignore` no se sube por ser un archivo oculto, no pasa nada.
   - Revisa que el archivo de clave del Paso 2 **no** esté entre lo que subiste.

## Paso 4 · Publicar en Vercel

1. **vercel.com** → **Add New… → Project** → importa `citas-villamizar`.
2. Framework Preset: **Other**. No cambies nada más.
3. Despliega **Environment Variables** y agrega dos:

| Nombre | Valor |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | Abre el `.json` del Paso 2 con TextEdit, copia **todo** y pégalo aquí |
| `SEED_TOKEN` | Una palabra que inventes, por ejemplo `tarapoto2026` |

4. **Deploy**. En 1–2 minutos tendrás una dirección como `citas-villamizar.vercel.app`.

## Paso 5 · Cargar los servicios (sembrar)

Abre en el navegador, cambiando la dirección y tu palabra:

```
https://citas-villamizar.vercel.app/api/sembrar?token=tarapoto2026
```

Debe responder `"ok": true` con `"servicios": 23`.

Después, en Vercel → **Settings → Environment Variables**, **borra `SEED_TOKEN`** y vuelve a desplegar (Deployments → ⋯ → Redeploy). Así ese enlace queda desactivado.

## Paso 6 · Comprobar

Abre `https://citas-villamizar.vercel.app`. Debes ver todo en verde: servidor, base de datos, configuración, 23 servicios y 1 profesional.

Si algo sale en rojo, toma una captura y envíamela.

## Paso 7 · Usar tu dominio: citas.danielvillamizar.com

Hazlo solo cuando el Paso 6 esté todo en verde. Tu web principal (GitHub Pages) no se toca.

1. En Vercel → tu proyecto → **Settings → Domains** → escribe `citas.danielvillamizar.com` → **Add**.
2. Vercel te mostrará un registro **CNAME** (Nombre: `citas`, Valor: el que te indique). Cópialo tal cual.
3. Entra donde compraste o administras tu dominio (la misma página donde configuraste GitHub Pages) → **DNS** → agrega ese registro CNAME.
   - No borres ni cambies los registros que ya existen: son los de tu web.
4. Espera entre 5 minutos y unas horas. Cuando Vercel muestre **Valid Configuration**, abre `https://citas.danielvillamizar.com`. El candado (https) lo pone Vercel solo.

## Qué hay en esta carpeta

| Archivo | Para qué sirve |
|---|---|
| `index.html` | Página de estado (se reemplaza en el Módulo 2 por la página de reservas) |
| `api/salud.js` | Comprueba la conexión con Firebase |
| `api/sembrar.js` | Carga la configuración inicial, una sola vez |
| `api/_lib/firebase.js` | Conexión compartida a Firebase (no es una página) |
| `data/servicios.json` | Catálogo de tus 23 servicios |
| `firestore.rules` | Reglas de seguridad de la base de datos |
| `package.json` | Le dice a Vercel qué instalar y qué versión de Node usar (24) |
| `RESUMEN_MODULO_0.md` | Decisiones y modelo de datos, para el siguiente módulo |
