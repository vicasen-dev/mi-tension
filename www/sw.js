/* Service worker de Mi Tensión (solo versión web/PWA; en la app Android no se registra).
   Estrategia: precarga de todos los archivos y "primero caché" => funciona sin conexión.
   Al cambiar cualquier archivo de www/, sube la versión en www/version.js
   para que los móviles se actualicen. */
importScripts('./version.js');
const VERSION = 'mitension-v' + self.APP_VERSION;
const ARCHIVOS = [
  './',
  './index.html',
  './version.js',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './vendor/jspdf.umd.min.js',
  './vendor/pdfjs/pdf.min.js',
  './vendor/pdfjs/pdf.worker.min.js',
  './vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', e => {
  // cache: 'reload' => descargar de la red, sin usar la caché HTTP del navegador
  // (GitHub Pages permite guardar archivos 10 min y se colaría la versión anterior)
  e.waitUntil(
    caches.open(VERSION)
      .then(c => c.addAll(ARCHIVOS.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(claves => Promise.all(claves.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // Navegaciones: la página pedida si está en caché (la app), si no la red
  // (p. ej. privacidad.html) y, sin conexión, la página principal
  if (req.mode === 'navigate') {
    e.respondWith(
      caches.match(req, { ignoreSearch: true })
        .then(r => r || fetch(req))
        .catch(() => caches.match('./index.html'))
    );
    return;
  }
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(r => r || fetch(req).then(resp => {
      if (resp.ok) {
        const copia = resp.clone();
        caches.open(VERSION).then(c => c.put(req, copia));
      }
      return resp;
    }))
  );
});
