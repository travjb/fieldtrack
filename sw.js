// Bump VERSION whenever you change any app file so phones pick up the update.
const VERSION = 'v14';
const APP_CACHE = `fieldtrack-app-${VERSION}`;
const TILE_CACHE = 'fieldtrack-tiles';
const MAX_TILES = 2000;
const OFFLINE_CACHE = 'fieldtrack-offline-tiles'; // filled by app.js, never trimmed

const APP_FILES = [
  './',
  'index.html',
  'style.css',
  'config.js',
  'db.js',
  'sync.js',
  'app.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'vendor/leaflet/leaflet.js',
  'vendor/leaflet/leaflet.css',
  'vendor/leaflet/images/marker-icon.png',
  'vendor/leaflet/images/marker-icon-2x.png',
  'vendor/leaflet/images/marker-shadow.png',
  'vendor/leaflet/images/layers.png',
  'vendor/leaflet/images/layers-2x.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache (GitHub Pages lets it keep
  // files for 10 minutes), so an update never stores stale copies of old files.
  event.waitUntil(caches.open(APP_CACHE).then((c) =>
    c.addAll(APP_FILES.map((f) => new Request(f, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k.startsWith('fieldtrack-app-') && k !== APP_CACHE).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Map tiles: cache-first, saving every tile viewed so those areas work offline.
  // Only the map's own image requests; the app's "save this area" downloads
  // (plain fetch(), destination '') store themselves in the offline cache.
  const isTile = url.hostname.endsWith('tile.openstreetmap.org') ||
    url.hostname === 'server.arcgisonline.com';
  if (isTile && req.destination === 'image') {
    event.respondWith(tileFetch(req));
    return;
  }

  // App shell: cache-first, falling back to network.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((hit) =>
        hit || fetch(req).catch(() =>
          req.mode === 'navigate' ? caches.match('index.html') : Response.error()))
    );
  }
});

async function tileFetch(req) {
  // Areas saved for offline use first, then tiles cached from browsing.
  const saved = await caches.open(OFFLINE_CACHE);
  const savedHit = await saved.match(req.url, { ignoreVary: true });
  if (savedHit) return savedHit;
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      await cache.put(req, res.clone());
      trimTiles(cache);
    }
    return res;
  } catch {
    return new Response('', { status: 504 });
  }
}

async function trimTiles(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
}
