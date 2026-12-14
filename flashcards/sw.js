// Service Worker for Flash Cards PWA (Offline-First App Shell + Background Cloud Sync)
const APP_VERSION = 'v2.2';
const CACHE_PREFIX = 'flashcards-';
const CACHE_NAME = `${CACHE_PREFIX}${APP_VERSION}`;
const CDN_CACHE_NAME = `${CACHE_PREFIX}cdn-v1`;

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './firebase-config.js',
  './default-decks.json',
  './manifest.webmanifest',
  './icons/favicon.ico',
  './icons/favicon-16x16.png',
  './icons/favicon-32x32.png',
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

// Install: Pre-cache static assets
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

// Activate: Clean up ONLY old Flashcards caches (jamais les caches des autres apps sur le même domaine)
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME && name !== CDN_CACHE_NAME)
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

// Fetch: Cache-First + Stale-While-Revalidate for instant launch on iOS even in Lie-Fi
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 1. Handle local App Shell requests (same-origin) : Cache-First + Background Revalidate
  if (url.origin === location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cachedResponse = await cache.match(request, { ignoreSearch: true })
          || (request.mode === 'navigate' ? await cache.match('./index.html') : null);

        const revalidatePromise = fetchWithTimeout(request, 6000)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
              const cleanUrl = new URL(request.url);
              cleanUrl.search = '';
              cache.put(cleanUrl.toString(), networkResponse.clone()).catch(() => {});
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cachedResponse) {
          // Indispensable sur iOS WebKit : maintenir le SW actif pendant la revalidation silencieuse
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

  // 2. Handle static CDN assets (Google Fonts, KaTeX, Lucide, Firebase JS SDK) with strict Cache-First
  // IMPORTANT : vérifier fonts.googleapis.com AVANT d'exclure les APIs Firebase/Google !
  const isStaticCdn = (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com' ||
    url.hostname === 'unpkg.com' ||
    url.hostname === 'cdn.jsdelivr.net' ||
    (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'))
  );

  if (isStaticCdn) {
    event.respondWith(
      caches.open(CDN_CACHE_NAME).then(async (cache) => {
        const cachedResponse = await cache.match(request);
        if (cachedResponse) return cachedResponse;

        try {
          const networkResponse = await fetchWithTimeout(request, 7000);
          if (networkResponse && networkResponse.status === 200) {
            cache.put(request, networkResponse.clone()).catch(() => {});
          }
          return networkResponse;
        } catch (_) {
          return new Response('', { status: 504, statusText: 'CDN Unavailable Offline' });
        }
      })
    );
    return;
  }

  // 3. All other external requests (Firestore API, Identity Toolkit, Google Auth, etc.) bypass the SW
});
