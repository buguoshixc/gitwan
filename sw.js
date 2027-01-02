/* GitWan Web Edition — Offline-First PWA Service Worker (v4) */
const SHELL_CACHE = 'gitwan-shell-v4';
const DATA_CACHE = 'gitwan-data-v4';
const ACTIVE_CACHES = [SHELL_CACHE, DATA_CACHE];
const MAX_SHELL_ENTRIES = 60;
const MAX_DATA_ENTRIES = 50;
const NETWORK_TIMEOUT_MS = 3500;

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

function isHashedAsset(url) {
  return url.pathname.toLowerCase().includes('/assets/');
}

function isRevalidatableShellMeta(url) {
  const path = url.pathname.toLowerCase();
  return (
    path.endsWith('/favicon.svg') ||
    path.endsWith('/manifest.webmanifest') ||
    path.endsWith('/icon-192.png') ||
    path.endsWith('/icon-512.png') ||
    path.endsWith('/apple-touch-icon.png')
  );
}

function isStaticDataRequest(url) {
  const path = url.pathname.toLowerCase();
  return (
    path.endsWith('/manifest.json') ||
    path.endsWith('/feed.xml') ||
    path.endsWith('/feed.json') ||
    path.endsWith('/feeds.opml') ||
    path.includes('/daily/') ||
    path.includes('/channels/') ||
    path.includes('/feed/')
  );
}

function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

// Serialize cache pruning per cache name so concurrent puts never race index reads/deletes
const trimChains = new Map();

function trimCache(cache, cacheName, maxEntries) {
  const previous = trimChains.get(cacheName) || Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      try {
        const keys = await cache.keys();
        if (keys.length <= maxEntries) return;
        const overflow = keys.length - maxEntries;
        await Promise.all(keys.slice(0, overflow).map((k) => cache.delete(k)));
      } catch {
        // Best-effort cache pruning
      }
    })
    .catch(() => undefined);
  trimChains.set(cacheName, next);
  return next;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.allSettled(STATIC_SHELL_URLS.map((url) => cache.add(url))))
      .catch(() => undefined)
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

  // Same-origin immutable hashed Vite assets: Cache-First with bounded pruning
  if (url.origin === self.location.origin && isHashedAsset(url)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh && fresh.ok && fresh.type === 'basic') {
          cache
            .put(req, fresh.clone())
            .then(() => trimCache(cache, SHELL_CACHE, MAX_SHELL_ENTRIES))
            .catch(() => undefined);
        }
        return fresh;
      }),
    );
    return;
  }

  // Unhashed manifest/icons: Stale-While-Revalidate so branding/PWA updates propagate cleanly
  if (url.origin === self.location.origin && isRevalidatableShellMeta(url)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetchWithTimeout(req, NETWORK_TIMEOUT_MS)
          .then((fresh) => {
            if (fresh && fresh.ok && fresh.type === 'basic') {
              cache.put(req, fresh.clone()).catch(() => undefined);
            }
            return fresh;
          })
          .catch(() => undefined);
        return cached || (await networkPromise) || Response.error();
      }),
    );
    return;
  }

  // App shell HTML navigations: Network-First with 3.5s timeout and cached shell fallback
  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        try {
          const fresh = await fetchWithTimeout(req, NETWORK_TIMEOUT_MS);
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

  // Static JSON / RSS feed data (same-origin Pages or jsDelivr): Network-First with 3.5s timeout + cache fallback
  if (
    isStaticDataRequest(url) &&
    (url.origin === self.location.origin || url.hostname.toLowerCase() === 'cdn.jsdelivr.net')
  ) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        try {
          const fresh = await fetchWithTimeout(req, NETWORK_TIMEOUT_MS);
          if (fresh && fresh.ok) {
            cache
              .put(req, fresh.clone())
              .then(() => trimCache(cache, DATA_CACHE, MAX_DATA_ENTRIES))
              .catch(() => undefined);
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
