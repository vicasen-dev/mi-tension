# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Mi Tensión: registro de tensión arterial, 100 % local (IndexedDB, sin cuentas ni servidor). El mismo código de `www/` se distribuye como **PWA** (GitHub Pages) y como **app Android** (Capacitor 8). Interfaz, código (identificadores), comentarios y commits están en español.

## Comandos

```powershell
npm install
npm run servir     # sirve www/ en http://localhost:8080 sin caché HTTP
npm run sync       # cap sync android: copia www/ al proyecto nativo; tras cada cambio en www/
npm run abrir      # abre Android Studio

# Compilar desde android/ (JDK 21), después de sync
.\gradlew.bat assembleDebug
```

No hay paso de compilación web, linter ni tests (`npm test` falla a propósito; los tests de `android/` son los de la plantilla de Capacitor). Los cambios se comprueban en el navegador.

En local el service worker también se registra (localhost) y responde primero desde su caché: si un cambio no aparece, sube la versión o elimina el service worker en DevTools.

## Versión y publicación

- `www/version.js` es la única fuente de la versión. De ella salen el nombre de la caché del service worker, el texto de Ajustes y `versionName`/`versionCode` de Android (`mayor*10000 + menor*100 + parche`; `build.gradle` la lee con una expresión regular, así que conserva el formato `APP_VERSION = 'x.y.z'`).
- **Todo cambio en `www/` exige subir la versión**; si no, los móviles con la PWA instalada siguen con los archivos antiguos.
- Un push a `main` que toque `www/` **publica la PWA automáticamente** (`pages.yml`).
- `android.yml` lanzado a mano genera el AAB/APK firmado para Play y falla si falta algún secreto `ANDROID_*`. En push a `main` que toque `android/`, `package.json` o `capacitor.config.json` se ejecuta también, y compila sin firmar si faltan los secretos. Un cambio solo en `www/` no lo dispara: para llevarlo a Play hay que lanzarlo a mano.
- En la web, `avisarVersionNueva()` ofrece recargar cuando un service worker nuevo toma el control; no recargues la página sin que el usuario lo pida.
- Un archivo nuevo que la app necesite sin conexión debe añadirse a `ARCHIVOS` en `www/sw.js`.

## Arquitectura

Toda la lógica está en `www/app.js` (script clásico, sin módulos ni imports), dividido en secciones con cabeceras de comentario. `index.html` solo contiene las cuatro pestañas; ajustes, detalle, edición, serie y modales se crean desde JS.

**Nativo frente a web.** Los plugins se usan mediante `window.Capacitor.Plugins`, nunca con `import`. `ES_NATIVO` decide la rama: archivos (Filesystem + Share / Web Share o descarga), voz (plugin / Web Speech API) y botón atrás (`backButton` / entrada guardia en `history`). Las notificaciones solo existen en Android: `LN()` devuelve `null` en la web.

**Datos.** IndexedDB `mitension`, con los almacenes `mediciones`, `ajustes` (clave/valor), `perfiles`, `medicamentos` y `tomas`. Mediciones, medicamentos y tomas llevan `perfilId`.
- `db` (mediciones) filtra por el perfil activo por defecto; `todasSinFiltro()` no filtra. El resto usa `tabla()`.
- `cfg` y `perfiles` son copias en memoria: escribe los ajustes con `ajustes.set()` y llama a `cargarPerfiles()` después de modificar perfiles.
- La guía de clasificación (ESH/AHA) pertenece al perfil, no a los ajustes globales. Los umbrales están en `GUIAS`.
- Un cambio de esquema implica subir `DB_VERSION` y añadir un bloque `if (vieja < N)` en `abrirDB()`, con la migración dentro de la misma transacción: los usuarios solo tienen sus datos en el dispositivo.
- Un campo nuevo en un registro debe añadirse también a su función `normalizar*()`, o se perderá al importar una copia JSON. La importación fusiona mediciones, medicamentos y tomas por `id` y gana el `actualizado` más reciente, así que actualiza ese campo en cada edición; los perfiles que ya existen no se tocan. Debe seguir aceptando copias v1 y v2.
- Un ajuste nuevo va en `AJUSTES_DEF` y, para que se restaure desde una copia, también en `validos` de `restaurarAjustes()` (solo se aplica en una instalación sin estrenar).
- Un almacén nuevo debe añadirse además a `db.clear()`, `exportarJSON()` e `importarJSON()`.

**Medicación.** No compares tomas y dosis por hora o fecha a mano:
- `diaToma()` da el día al que pertenece una toma (`dia`), que puede no coincidir con el de `ts` si se marcó pasada la medianoche.
- `horasDelDia()` da las horas vigentes en un día: `med.horarios` guarda las anteriores a cada cambio, para que la adherencia pasada no varíe.
- `emparejarTomas()` asocia las dosis de un día con sus tomas, aunque la hora haya cambiado después.

**Interfaz.** Cada pestaña se repinta entera desde la base de datos con su `pintar*()` (despachadas por `pintarTab()`); no hay estado reactivo. `alVolver()` refresca al volver a la app, que puede ser otro día.
- Los guardados que crean registros se envuelven en `unaVez()` para que un doble toque no los duplique.
- Usa `modal()`, `confirmar()`, `crearVista()` y `toast()`, no `alert`/`confirm`. Modales y vistas se registran en `pila`, de la que depende el botón atrás en ambas plataformas. En `modal()`, un botón cuya función `valor` devuelve `undefined` deja el modal abierto. Las que tengan cambios sin guardar llevan `edicion: true`: `cerrarCapas()` cierra las demás al tocar una notificación.
- El HTML se monta con plantillas e `innerHTML`: pasa por `esc()` cualquier texto del usuario.
- Los colores son variables CSS con variante oscura mediante `prefers-color-scheme`.

**Recordatorios.** No se editan notificaciones sueltas: tras cambiar perfiles, horas o medicamentos se llama a `reprogramarTodo()`, que cancela y regenera todas desde los datos (salvo las pospuestas), con ids estables calculados por `idNotif()`. Programar con el id de un aviso visible lo quita de la pantalla; por eso existe `idLibre()`.

**Informe PDF.** `svgGrafica()` dibuja tanto la gráfica de pantalla como la del PDF, con paletas distintas; la del PDF necesita colores literales porque el SVG se convierte en imagen, donde las variables CSS no se resuelven. Todo texto enviado a jsPDF pasa por `pdfTxt()` (las fuentes estándar solo cubren WinAnsi). La vista previa usa pdf.js, cargado bajo demanda.

**Dependencias en `www/vendor/`.** Son copias manuales: actualizar `package.json` no las cambia. jsPDF viene de `node_modules/jspdf/dist/jspdf.umd.min.js` y pdf.js de `node_modules/pdfjs-dist/legacy/build/*.min.mjs`, renombrados a `.js`; sus fuentes, de `node_modules/pdfjs-dist/standard_fonts/`.

## Límite del producto

La app registra mediciones y no da diagnósticos. Conserva el aviso legal (`TEXTO_LEGAL`) y no añadas textos que interpreten los valores como consejo médico. Si cambia el tratamiento de datos o los permisos, revisa `www/privacidad.html` y los textos de la ficha de Play (`play/ficha-play.md`).
