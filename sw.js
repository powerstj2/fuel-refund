// Offline support: keeps the app's own files on the phone. Never touches your receipts.
const CACHE = 'mofuel-v10';
const ASSETS = [
  './', 'index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'reminders.ics',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'ocr/tesseract.min.js', 'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.wasm.js',
  'ocr/tesseract-core-lstm.wasm.js', 'ocr/eng.traineddata.gz',
  'pdf/pdf-lib.min.js', 'pdf/4923-H.pdf',
];
self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's own short-term cache, so an update always stores the newest files
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const isBig = req.url.includes('/ocr/') || req.url.includes('/pdf/');
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }))
      .then((res) => { if (res.ok && (!isBig || !hit)) c.put(req, res.clone()); return res; }).catch(() => null);
    if (hit) { if (!isBig) e.waitUntil(net); return hit; }
    return (await net) || new Response('Offline', { status: 503 });
  }));
});
