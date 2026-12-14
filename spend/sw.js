// Service Worker — Spend (100 % hors-ligne, ouverture instantanée)
const APP_VERSION = 'v1.2';
const CACHE_PREFIX = 'spend-';
const CACHE_NAME = `${CACHE_PREFIX}${APP_VERSION}`;
const FONT_CACHE_NAME = `${CACHE_PREFIX}fonts-v1`;

const ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

function fetchWithTimeout(request, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(ASSETS.map((url) => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME && k !== FONT_CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// Cache-First + Stale-While-Revalidate en tâche de fond (ouverture instantanée même en Lie-Fi)
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1. Fichiers locaux de l'app : servir instantanément depuis le cache, puis revalider en fond
  if (url.origin === location.origin) {
    e.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req, { ignoreSearch: true })
          || (req.mode === 'navigate' ? await cache.match('./index.html') : null);

        const revalidate = fetchWithTimeout(req, 6000)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          // Indispensable sur iOS WebKit : garder le SW vivant pendant la revalidation silencieuse
          e.waitUntil(revalidate);
          return cached;
        }

        const networkRes = await revalidate;
        if (networkRes) return networkRes;
        if (req.mode === 'navigate') {
          const fallback = await cache.match('./index.html');
          if (fallback) return fallback;
        }
        return new Response('Hors ligne', { status: 503, statusText: 'Offline' });
      })
    );
    return;
  }

  // 2. Google Fonts : Cache-First strict (évite tout blocage en mauvais réseau)
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(
      caches.open(FONT_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetchWithTimeout(req, 5000);
          if (res && res.status === 200) {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        } catch (_) {
          return new Response('', { status: 204 });
        }
      })
    );
  }
});
