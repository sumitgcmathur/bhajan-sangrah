/* Bhajan Sangrah PWA — build 20261218T19045 */
const BUILD = "20261218T19045";
const BASE = "/bhajan-sangrah/";
const CACHE_STATIC = 'static-' + BUILD;
const CACHE_RUNTIME = 'runtime-' + BUILD;
const OFFLINE_URLS = ["index.html","aarti.html","ambe.html","ambikacharitra.html","assets/banners/aarti.jpg","assets/banners/ambe.jpg","assets/banners/ambikacharitra.jpg","assets/banners/bhairav.jpg","assets/banners/ganpati.jpg","assets/banners/hanuman.jpg","assets/banners/home.jpg","assets/banners/horiya.jpg","assets/banners/krishna.jpg","assets/banners/mantra.jpg","assets/banners/misc.jpg","assets/banners/mooltatva.jpg","assets/banners/navratri.jpg","assets/banners/ram.jpg","assets/banners/shiv.jpg","assets/banners/swarachit.jpg","assets/css/site.css","assets/icons/aarti.jpg","assets/icons/Ambe.jpg","assets/icons/AmbikaCharitra.jpg","assets/icons/favicon.jpg","assets/icons/Ganpati.jpg","assets/icons/Hanuman.jpg","assets/icons/Horiya.jpg","assets/icons/KalBhairav.jpg","assets/icons/LandingPage.jpg","assets/icons/lord_shiva.jpg","assets/icons/mantra.jpg","assets/icons/mooltatva.jpg","assets/icons/MoolTatva.jpg","assets/icons/Navratri.jpg","assets/icons/pwa-192.png","assets/icons/pwa-512.png","assets/icons/ShriKrishna.jpg","assets/icons/ShriRam.jpg","assets/icons/Swarachit.jpg","assets/icons/toolbar-index.svg","assets/icons/veena.svg","assets/icons/Vividh.jpg","assets/js/nav.js","assets/js/pwa.js","assets/js/search.js","assets/js/share.js","assets/js/theme.js","assets/js/ui.js","assets/search-index.json","bhairav.html","ganpati.html","hanuman.html","horiya.html","krishna.html","manifest.webmanifest","mantra.html","misc.html","mooltatva.html","navratri.html","ram.html","shiv.html","swarachit.html"];
const OFFLINE_TOTAL_BYTES = 23616684;
const META_PATH = BASE + '__offline-meta__.json';
const NETWORK_FALLBACK_TIMEOUT_MS = 4000;
const PRECACHE_TIMEOUT_MS = 25000;
const PRECACHE_CONCURRENCY = 4;

let activeCachePromise = null;

function sameOrigin(url) {
  return url.origin === self.location.origin;
}

function underScope(url) {
  const p = url.pathname;
  const root = BASE.endsWith('/') ? BASE.slice(0, -1) : BASE;
  return p.startsWith(BASE) || (root && p === root);
}

function isRuntimePath(pathname) {
  const root = BASE.endsWith('/') ? BASE.slice(0, -1) : BASE;
  if (pathname === BASE || (root && pathname === root)) return true;
  if (pathname.endsWith('.html')) return true;
  if (pathname.endsWith('/assets/search-index.json')) return true;
  return false;
}

function isNetworkFirst(request, url) {
  if (!sameOrigin(url) || !underScope(url)) return false;
  if (request.mode === 'navigate') return true;
  if (request.destination === 'document') return true;
  return isRuntimePath(url.pathname);
}

function isStaticAsset(url) {
  if (!sameOrigin(url) || !underScope(url)) return false;
  const p = url.pathname;
  return (
    p.includes('/assets/css/') ||
    p.includes('/assets/js/') ||
    p.includes('/assets/icons/') ||
    p.includes('/assets/banners/') ||
    p.includes('/assets/menu/') ||
    p.endsWith('/manifest.webmanifest')
  );
}

function cacheKeyForRel(rel) {
  return BASE + rel;
}

function cacheBucketNameForPath(pathname) {
  return isRuntimePath(pathname) ? CACHE_RUNTIME : CACHE_STATIC;
}

async function fetchWithTimeout(request, timeoutMs, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, Object.assign({}, init, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function matchRuntime(cache, request) {
  const direct = await cache.match(request, { ignoreSearch: true });
  if (direct) return direct;
  const url = new URL(request.url);
  const root = BASE.endsWith('/') ? BASE.slice(0, -1) : BASE;
  if (url.pathname === BASE || (root && url.pathname === root)) {
    return cache.match(BASE + 'index.html', { ignoreSearch: true });
  }
  return null;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_RUNTIME);
  const cached = await matchRuntime(cache, request);
  try {
    const response = cached
      ? await fetchWithTimeout(request, NETWORK_FALLBACK_TIMEOUT_MS)
      : await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone());
      return response;
    }
    if (cached && (!response || response.status >= 500)) {
      return cached;
    }
    return response;
  } catch (err) {
    if (cached) return cached;
    throw err;
  }
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE_STATIC);
  const cached = await cache.match(request, { ignoreSearch: true });
  const fetchPromise = fetch(request)
    .then((response) => {
      if (response && response.ok) {
        cache.put(request, response.clone());
      }
      return response;
    })
    .catch(() => null);
  if (cached) {
    if (event && event.waitUntil) event.waitUntil(fetchPromise);
    return cached;
  }
  const fresh = await fetchPromise;
  if (fresh) return fresh;
  return Response.error();
}

async function notifyClients(payload) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const client of clients) {
    client.postMessage(payload);
  }
}

async function getOfflineStatus() {
  const runtimeCache = await caches.open(CACHE_RUNTIME);
  const staticCache = await caches.open(CACHE_STATIC);

  let cachedAt = null;
  try {
    const metaRes = await runtimeCache.match(META_PATH);
    if (metaRes && metaRes.ok) {
      const meta = await metaRes.json();
      if (meta && meta.build === BUILD && typeof meta.cachedAt === 'number') {
        cachedAt = meta.cachedAt;
      }
    }
  } catch (err) {
    /* ignore corrupt metadata */
  }

  const checks = await Promise.all(
    OFFLINE_URLS.map(async (rel) => {
      const urlPath = cacheKeyForRel(rel);
      const cache = cacheBucketNameForPath(urlPath) === CACHE_RUNTIME ? runtimeCache : staticCache;
      const match = await cache.match(urlPath, { ignoreSearch: true });
      return Boolean(match);
    }),
  );

  let cachedCount = 0;
  for (const hit of checks) {
    if (hit) cachedCount += 1;
  }

  return {
    type: 'OFFLINE_STATUS',
    build: BUILD,
    total: OFFLINE_URLS.length,
    cachedCount,
    totalBytes: OFFLINE_TOTAL_BYTES,
    cached: OFFLINE_URLS.length > 0 && cachedCount === OFFLINE_URLS.length,
    cachedAt,
    inProgress: Boolean(activeCachePromise),
  };
}

async function fetchForPrecache(urlPath, force) {
  const mode = force ? 'reload' : 'no-cache';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchWithTimeout(urlPath, PRECACHE_TIMEOUT_MS, { cache: mode });
      if (response && response.ok) return response;
    } catch (err) {
      /* retry once */
    }
  }
  return null;
}

async function runCacheAll(force) {
  const runtimeCache = await caches.open(CACHE_RUNTIME);
  const staticCache = await caches.open(CACHE_STATIC);
  const total = OFFLINE_URLS.length;
  let completed = 0;
  let failed = 0;
  let nextIndex = 0;

  await notifyClients({
    type: 'OFFLINE_CACHE_PROGRESS',
    build: BUILD,
    completed: 0,
    total,
    failed: 0,
  });

  async function worker() {
    while (nextIndex < total) {
      const idx = nextIndex;
      nextIndex += 1;
      const rel = OFFLINE_URLS[idx];
      const urlPath = cacheKeyForRel(rel);
      const targetCache =
        cacheBucketNameForPath(urlPath) === CACHE_RUNTIME ? runtimeCache : staticCache;

      const existing = await targetCache.match(urlPath, { ignoreSearch: true });
      if (!force && existing) {
        completed += 1;
      } else {
        const response = await fetchForPrecache(urlPath, force);
        if (response) {
          await targetCache.put(urlPath, response);
          completed += 1;
        } else {
          failed += 1;
        }
      }

      await notifyClients({
        type: 'OFFLINE_CACHE_PROGRESS',
        build: BUILD,
        completed,
        total,
        failed,
      });
    }
  }

  const workers = [];
  const count = Math.min(PRECACHE_CONCURRENCY, total);
  for (let i = 0; i < count; i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);

  const statusAfter = await getOfflineStatus();
  let cachedAt = statusAfter.cachedAt;
  if (statusAfter.cached) {
    cachedAt = Date.now();
    await runtimeCache.put(
      META_PATH,
      new Response(
        JSON.stringify({ build: BUILD, cachedAt, total }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
  }

  const result = {
    type: 'OFFLINE_CACHE_DONE',
    ok: statusAfter.cached && failed === 0,
    build: BUILD,
    completed,
    cachedCount: statusAfter.cachedCount,
    total,
    failed,
    totalBytes: OFFLINE_TOTAL_BYTES,
    cached: statusAfter.cached,
    cachedAt,
  };
  await notifyClients(result);
  return result;
}

function cacheAllOffline(force) {
  if (!activeCachePromise) {
    activeCachePromise = runCacheAll(force).finally(() => {
      activeCachePromise = null;
    });
  }
  return activeCachePromise;
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_STATIC && key !== CACHE_RUNTIME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || !data.type) return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'GET_OFFLINE_STATUS') {
    const p = getOfflineStatus().then((status) => {
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage(status);
      } else if (event.source) {
        event.source.postMessage(status);
      }
    });
    if (event.waitUntil) event.waitUntil(p);
    return;
  }

  if (data.type === 'CACHE_ALL') {
    const p = cacheAllOffline(Boolean(data.force)).then((result) => {
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage(result);
      }
    });
    if (event.waitUntil) event.waitUntil(p);
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!sameOrigin(url)) return;

  if (isNetworkFirst(request, url)) {
    event.respondWith(networkFirst(request));
    return;
  }
  if (isStaticAsset(url)) {
    event.respondWith(staleWhileRevalidate(request, event));
  }
});
