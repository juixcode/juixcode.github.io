// Service Worker for Co-op Calendar PWA (Offline-First, instant launch on iOS)
const APP_VERSION = 'v7.1';
const CACHE_PREFIX = 'co-op-cal-';
const CACHE_NAME = `${CACHE_PREFIX}${APP_VERSION}`;
const CDN_CACHE_NAME = `${CACHE_PREFIX}cdn-v1`;

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

function fetchWithTimeout(request, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        PRECACHE_ASSETS.map((url) => cache.add(url).catch((err) => {
          console.warn('[SW] Pre-caching non-fatal issue:', url, err);
        }))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames
          // IMPORTANT: ne supprimer QUE les anciens caches de Co-op Calendar (jamais ceux des autres apps sur le même domaine)
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME && name !== CDN_CACHE_NAME)
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Ne JAMAIS intercepter les endpoints proxy/API ni les téléchargements d'emplois du temps (.ics)
  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('.ics')) {
    return;
  }

  // 1. App Shell local (same-origin) : Cache-First + Stale-While-Revalidate en tâche de fond
  if (url.origin === location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cachedResponse = await cache.match(request, { ignoreSearch: true })
          || (request.mode === 'navigate' ? await cache.match('./index.html') : null);

        const revalidatePromise = fetchWithTimeout(request, 6000)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
              // Normaliser la clé sans query string (?v=...) pour éviter les doublons/cache-miss
              const cleanUrl = new URL(request.url);
              cleanUrl.search = '';
              cache.put(cleanUrl.toString(), networkResponse.clone()).catch(() => {});
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cachedResponse) {
          // Garder le SW vivant sur iOS WebKit pendant la revalidation silencieuse
          event.waitUntil(revalidatePromise);
          return cachedResponse;
        }

        const networkResponse = await revalidatePromise;
        if (networkResponse) return networkResponse;
        if (request.mode === 'navigate') {
          const fallback = await cache.match('./index.html');
          if (fallback) return fallback;
        }
        return new Response('Hors ligne', { status: 503, statusText: 'Offline' });
      })
    );
    return;
  }

  // 2. Ressources statiques CDN (Phosphor Icons, JSZip, Google Fonts) : Cache-First strict
  if (
    url.hostname === 'unpkg.com' ||
    url.hostname === 'cdnjs.cloudflare.com' ||
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  ) {
    event.respondWith(
      caches.open(CDN_CACHE_NAME).then(async (cache) => {
        const cachedResponse = await cache.match(request);
        if (cachedResponse) return cachedResponse;

        try {
          const networkResponse = await fetchWithTimeout(request, 6000);
          if (networkResponse && networkResponse.status === 200) {
            cache.put(request, networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        } catch (_) {
          return new Response('', { status: 204 });
        }
      })
    );
  }
});