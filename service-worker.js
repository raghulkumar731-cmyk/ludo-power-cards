/* Ludo: Power Cards — offline support.
   Bump VERSION whenever index.html changes so old caches are replaced. */
const VERSION = 'ludo-pc-v2';
const CORE = ['./', './index.html', './offline-backend.js', './manifest.json', './icon-192.png', './icon-512.png'];

/* Libraries and fonts the game loads from CDNs. Cached on first online visit. */
const CDN_HOSTS = [
  'www.gstatic.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'unpkg.com'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      .then(cache => cache.addAll(CORE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function store(request, response) {
  if (response && (response.ok || response.type === 'opaque')) {
    const copy = response.clone();
    caches.open(VERSION).then(cache => cache.put(request, copy)).catch(() => {});
  }
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const isCdn = CDN_HOSTS.includes(url.hostname);

  /* Firebase, WebRTC/TURN, and other live services are never cached.
     They simply fail when offline, and the game handles that. */
  if (!sameOrigin && !isCdn) return;

  /* Page loads: network first so updates arrive, cached copy when offline. */
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => { store('./index.html', res.clone()); return res; })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  /* Scripts, styles, images, fonts: cached copy first, refresh in background. */
  event.respondWith(
    caches.match(req).then(cached => {
      const network = fetch(req)
        .then(res => { store(req, res.clone()); return res; })
        .catch(() => cached);
      return cached || network;
    })
  );
});
