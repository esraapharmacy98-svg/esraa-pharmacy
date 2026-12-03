/* Service Worker for صيدلية د. إسراء سعيد السيد — Network-First for catalog.json, Cache-Fallback for offline resilience */
const CACHE_NAME = 'esraa-pharmacy-v1';
const STATIC_ASSETS = ['./', './index.html', './style.css', './app.js', './manifest.json', './logo.png'];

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

  // Network-First for catalog.json so prices & stock are ALWAYS up-to-date when online
  if (url.pathname.endsWith('/catalog.json') || url.pathname.endsWith('catalog.json')) {
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('./catalog.json', clone));
          return resp;
        })
        .catch(() => caches.match('./catalog.json'))
    );
    return;
  }

  // Stale-While-Revalidate for UI assets
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const net = fetch(event.request)
        .then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return resp;
        })
        .catch(() => cached);
      return cached || net;
    })
  );
});
