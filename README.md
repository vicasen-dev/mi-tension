# Mi Tensión

Registro de tensión arterial. Todos los datos se quedan en el dispositivo (IndexedDB), sin cuentas ni servidor.

Se distribuye de dos formas a partir del mismo código (`www/`):

- **App Android** (Capacitor 8)
- **PWA** publicada en GitHub Pages

> Esta app solo sirve para registrar mediciones. No da diagnósticos. Consulta a tu médico sobre tus valores.

## Estructura

```
www/
  index.html, styles.css, app.js     app (JS vanilla, sin bundler)
  privacidad.html                    política de privacidad
  vendor/jspdf.umd.min.js            jsPDF (UMD): genera el informe
  vendor/pdfjs/                      pdf.js y sus fuentes: vista previa del informe
  version.js                         versión de la app (única fuente)
  manifest.webmanifest, sw.js        PWA (el service worker no se usa en la app nativa)
  icons/                             iconos PWA
android/                             proyecto nativo generado por Capacitor
play/                                ficha de Google Play: textos, capturas e icono
.github/workflows/pages.yml          despliegue de www/ en GitHub Pages
.github/workflows/android.yml        compilación del AAB/APK para Google Play
```

## Android

```powershell
npm install
npx cap sync android     # tras cada cambio en www/
npx cap open android     # Android Studio → Run o Build APK
```

Necesita JDK 21 (el JetBrains Runtime que trae Android Studio sirve).

Plugins: app, filesystem, share, local-notifications (recordatorios) y
@capacitor-community/speech-recognition (dictado). Los permisos (POST_NOTIFICATIONS,
SCHEDULE_EXACT_ALARM, RECEIVE_BOOT_COMPLETED, RECORD_AUDIO) los añaden los propios plugins
al AndroidManifest al compilar. Los de almacenamiento (guardar informes en Documentos, solo hasta
Android 10) están en el `AndroidManifest.xml` del proyecto. Icono de las notificaciones: `res/drawable/ic_stat_mitension.xml`.

### Versión para Google Play

1. Sube la versión en `www/version.js` (de ella sale también el `versionCode`) y haz push a `main`.
2. En GitHub: *Actions → Compilar app Android (Play) → Run workflow*. Necesita los secretos `ANDROID_*` descritos en `android.yml`.
3. Descarga el AAB de los artefactos y súbelo a Play Console.

El workflow también se ejecuta solo al cambiar `android/`, `package.json` o `capacitor.config.json` en `main`; sin los secretos, compila sin firmar como comprobación.

## Qué funciona en cada versión

| Función | App Android | Web / PWA |
|---|---|---|
| Perfiles, medicación, gráfica, PDF, copias | Sí | Sí |
| Guardar el PDF en el dispositivo | Sí (Documentos) | Sí (Descargas); en iPhone y iPad, desde *Compartir* |
| Dictado por voz | Sí (plugin) | Sí, si el navegador tiene reconocimiento de voz (Chrome, Safari) |
| Recordatorios con la app cerrada | Sí | No (un navegador no puede sin servidor de push) |

## PWA (GitHub Pages)

Cada push a `main` que toque `www/` publica la web automáticamente.

**Antes de publicar un cambio, sube la versión en `www/version.js`** (se muestra en Ajustes); si no, los móviles que ya la tienen instalada seguirán usando la versión en caché.

Los datos de la PWA y los de la app Android son independientes: para pasarlos de una a otra usa *Ajustes → Exportar / Importar JSON*.
