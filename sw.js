/* Service Worker v2.20 — Network-First for catalog.json, status.json & ai-config.json */
const CACHE_NAME = 'esraa-pharmacy-v2-20-0';
const STATIC_ASSETS = ['./', './index.html', './style.css', './app.js', './ai-chat.js', './manifest.json', './logo.png'];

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

  // Always fetch fresh status.json and catalog.json first!
  if (url.pathname.endsWith('status.json')) {
    event.respondWith(fetch(event.request).catch(() => caches.match('./status.json')));
    return;
  }
  if (url.pathname.endsWith('catalog.json')) {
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

  // Network-First for HTML/CSS/JS so design updates appear immediately, Cache-Fallback when offline
  event.respondWith(
    fetch(event.request)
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
