/* ============================================================
   CazaAPP — Service Worker v3.9
   HTML + Assets → Network-first (siempre la versión más reciente)
   Offline fallback desde caché
   Actualización: espera al SKIP_WAITING del cliente → recarga automática
   ============================================================ */

const CACHE_NAME = 'cazaapp-v3.15';
const CACHE_URLS = [
  '/index.html',
  '/login.html',
  '/manifest.json',
  '/css/styles.css?v=45',
  '/js/config.js?v=45',
  '/js/auth.js?v=45',
  '/js/db.js?v=45',
  '/js/maps.js?v=45',
  '/js/app.js?v=45',
  '/icons/icon.svg'
];

/* ── Install: precaché completa, NO skipWaiting aquí ──────────
   Así el nuevo SW queda en "waiting" y la página puede detectarlo
   y recargar en el momento oportuno.                           */
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(CACHE_URLS))
  );
  // NO llamamos skipWaiting() aquí a propósito
});

/* ── Message: el cliente manda SKIP_WAITING cuando está listo ─ */
self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

/* ── Activate: limpiar caches viejas + tomar control ─────────── */
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

/* ── Fetch: Network-first para TODO, fallback caché offline ─── */
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // No interceptar recursos externos
  const externalHosts = [
    'www.gstatic.com', 'firebaseio.com', 'googleapis.com',
    'identitytoolkit.googleapis.com', 'securetoken.googleapis.com',
    'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com',
    'server.arcgisonline.com', 'tile.opentopomap.org', 'tile.openstreetmap.org',
    'firebasestorage.googleapis.com'
  ];
  if (externalHosts.some(h => url.hostname.includes(h))) return;

  // Network-first para todo lo de la app
  event.respondWith(
    fetch(request).then(response => {
      if (response && response.status === 200 && response.type === 'basic') {
        const cloned = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, cloned));
      }
      return response;
    }).catch(() => caches.match(request))
  );
});
