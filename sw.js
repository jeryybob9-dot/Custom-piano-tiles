// Offline support: the app and piano are stored on first visit, each built-in
// song the first time it is opened.
const VERSION = 'v3';
const SHELL = `shell-${VERSION}`;
const SONGS = 'songs-v2';
const FILES = [
  './', 'css/app.css', 'manifest.webmanifest', 'assets/font/gabarito.woff2', 'assets/icon-192.png',
  ...['main', 'audio', 'chart', 'game', 'library', 'modes', 'scan', 'scanner', 'store'].map((f) => `js/${f}.js`),
  ...Array.from({ length: 26 }, (_, i) => `assets/piano/${27 + i * 3}.mp3`),
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => /^(shell|songs)-/.test(k) && k !== SHELL && k !== SONGS).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const fixed = url.pathname.includes('/assets/');
  e.respondWith((async () => {
    const store = await caches.open(/\/assets\/(songs|pieces)\//.test(url.pathname) ? SONGS : SHELL);
    const saved = await store.match(e.request, { ignoreSearch: true });
    if (fixed && saved) return saved;
    // App code: newest when online, saved copy when not.
    try {
      const res = await fetch(e.request, fixed ? {} : { cache: 'no-cache' });
      if (res.status === 200) store.put(e.request, res.clone());
      return res;
    } catch (err) {
      if (saved) return saved;
      throw err;
    }
  })());
});
