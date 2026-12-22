/* Service Worker v2.37 — Network-First + Safe Caching + Private Staff Page Bypass */
const CACHE_NAME = 'esraa-pharmacy-v2-37-0';
const STATIC_ASSETS = ['./', './index.html', './style.css', './app.js', './ai-chat.js', './manifest.json', './logo.png'];
const PRIVATE_PAGE_RE = /\/(dashboard|invoices|stocktake|order)\.html$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  // NEVER cache private staff/owner pages or any URL carrying secret query tokens (?k= / ?t=)
  if (PRIVATE_PAGE_RE.test(url.pathname) || url.searchParams.has('k') || url.searchParams.has('t')) {
    return;
  }

  // Always fetch fresh status.json and catalog.json first — cache ONLY when resp.ok!
  if (url.pathname.endsWith('status.json')) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./status.json', clone));
          }
          return resp;
        })
        .catch(() => caches.match('./status.json'))
    );
    return;
  }
  if (url.pathname.endsWith('catalog.json')) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./catalog.json', clone));
          }
          return resp;
        })
        .catch(() => caches.match('./catalog.json'))
    );
    return;
  }

  // Network-First with cache: 'no-cache' so GitHub Pages updates appear immediately
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((resp) => {
        if (resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
