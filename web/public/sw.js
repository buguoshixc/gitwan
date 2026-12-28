/* GitWan Web Edition — Offline-First PWA Service Worker */
const SHELL_CACHE = 'gitwan-shell-v1';
const DATA_CACHE = 'gitwan-data-v1';
const ACTIVE_CACHES = [SHELL_CACHE, DATA_CACHE];

const STATIC_SHELL_URLS = ['./', './index.html', './favicon.svg', './manifest.webmanifest'];

function isBypassHost(url) {
  const host = url.hostname.toLowerCase();
  if (
    host === 'api.github.com' ||
    host === 'github.com' ||
    host.endsWith('.workers.dev') ||
    host.includes('openai.com') ||
    host.includes('deepseek.com') ||
    host.includes('openrouter.ai') ||
    host.includes('siliconflow.cn')
  ) {
    return true;
  }
  const path = url.pathname.toLowerCase();
  return path.includes('/chat/completions') || path.includes('/api/github/');
}

function isImmutableAsset(url) {
  const path = url.pathname.toLowerCase();
  return (
    path.includes('/assets/') ||
    path.endsWith('/favicon.svg') ||
    path.endsWith('/manifest.webmanifest')
  );
}

function isStaticDataRequest(url) {
  const path = url.pathname.toLowerCase();
  return (
    path.endsWith('/manifest.json') ||
    path.endsWith('/feed.xml') ||
    path.includes('/daily/') ||
    path.includes('/channels/') ||
    path.includes('/feed/')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(STATIC_SHELL_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !ACTIVE_CACHES.includes(k)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  if (isBypassHost(url)) return;

  // Same-origin immutable hashed Vite assets: Cache-First
  if (url.origin === self.location.origin && isImmutableAsset(url)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh && fresh.ok && fresh.type === 'basic') {
          cache.put(req, fresh.clone()).catch(() => undefined);
        }
        return fresh;
      }),
    );
    return;
  }

  // App shell HTML navigations: Network-First with cached shell fallback
  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            cache.put('./index.html', fresh.clone()).catch(() => undefined);
          }
          return fresh;
        } catch {
          return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
        }
      }),
    );
    return;
  }

  // Static JSON / RSS feed data (same-origin Pages or jsDelivr): Network-First with cache fallback
  if (
    isStaticDataRequest(url) &&
    (url.origin === self.location.origin || url.hostname.toLowerCase() === 'cdn.jsdelivr.net')
  ) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            cache.put(req, fresh.clone()).catch(() => undefined);
          }
          return fresh;
        } catch {
          const cached = await cache.match(req);
          if (cached) return cached;
          throw new Error('Offline and no cached feed snapshot');
        }
      }),
    );
  }
});
