/* Digipincode service worker — phase 6.4 (11 Dec 2026)
 *
 * What this does
 *   - Pre-caches a tiny app shell (offline page, brand icons, manifest) so an
 *     installed app opens with something honest when the network is down.
 *   - Navigations are NETWORK-FIRST: an online visitor always gets the fresh
 *     HTML from the edge, so a deploy can never be masked by a stale cached
 *     page (the 6.2 stale-CSS class of bug).
 *   - Only hashed build assets (/_astro/…) and image/icon files are cache-first.
 *
 * What this deliberately does NOT do
 *   - No /api/*, /search, /saved, /admin, /status caching: those are live,
 *     per-visitor, and some write data.
 *   - No /data/*.json caching: the search index is ~47 MB; caching it would
 *     cost the visitor more than it saves.
 *   - No cross-origin caching: analytics (GA4, Ahrefs), the first-party beacon
 *     and any ad tag must always reach the network untouched.
 *   - Nothing user-identifying is ever stored.
 *
 * Bump CACHE_VERSION on any change to this file's strategy.
 */
const CACHE_VERSION = 'v1';
const SHELL_CACHE = `digipincode-shell-${CACHE_VERSION}`;
const ASSET_CACHE = `digipincode-assets-${CACHE_VERSION}`;
const PAGE_CACHE = `digipincode-pages-${CACHE_VERSION}`;
const PAGE_CACHE_LIMIT = 20;

const OFFLINE_URL = '/offline.html';
const SHELL_ASSETS = [
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
];

// Never intercepted — straight to the network, never cached.
const NETWORK_ONLY = /^\/(api\/|search|saved|admin|status|data\/|sitemap|robots\.txt)/i;
// Cache-first static assets: hashed Astro build output and images.
const STATIC_ASSET = /^\/_astro\/|\.(?:css|js|mjs|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Individually, so one missing file cannot fail the whole install.
      await Promise.all(
        SHELL_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
        )
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, ASSET_CACHE, PAGE_CACHE]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

async function trimCache(name, limit) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  if (keys.length <= limit) return;
  await Promise.all(keys.slice(0, keys.length - limit).map((k) => cache.delete(k)));
}

async function navigationStrategy(request) {
  try {
    const response = await fetch(request);
    // Only a real 200 HTML page is worth keeping. A 403 (geo guard), a 404 or a
    // redirect is never cached.
    if (response && response.status === 200 && response.type === 'basic') {
      const cache = await caches.open(PAGE_CACHE);
      cache.put(request, response.clone()).then(() => trimCache(PAGE_CACHE, PAGE_CACHE_LIMIT)).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    const offline = await caches.match(OFFLINE_URL);
    if (offline) return offline;
    return new Response('You are offline.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
}

async function assetStrategy(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      const cache = await caches.open(ASSET_CACHE);
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    // A missing image offline is not worth a fake response.
    return Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  if (url.origin !== self.location.origin) return; // analytics, beacon, ads: untouched
  if (url.pathname === '/sw.js') return;
  if (NETWORK_ONLY.test(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(navigationStrategy(request));
    return;
  }
  if (STATIC_ASSET.test(url.pathname)) {
    event.respondWith(assetStrategy(request));
  }
});
