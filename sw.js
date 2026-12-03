// Service Worker: App-Shell offline verfügbar machen und geteilte Dateien annehmen.
const VERSION = 'v1';
const CACHE = `comic-reader-${VERSION}`;
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/db.js',
  './js/archive-worker.js',
  './vendor/unrar/index.js',
  './vendor/unrar/Extractor.js',
  './vendor/unrar/ExtractorData.js',
  './vendor/unrar/ExtractorData.helper.js',
  './vendor/unrar/unrar.singleton.js',
  './vendor/unrar/unrar.js',
  './vendor/unrar/unrar.wasm',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('comic-reader-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;

  // Web Share Target (Android: Datei teilen → Comic Reader)
  if (event.request.method === 'POST' && url.pathname.endsWith('/share')) {
    event.respondWith(receiveShare(event.request));
    return;
  }
  if (event.request.method !== 'GET') return;

  // Cache zuerst, im Hintergrund aktualisieren
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(event.request, { ignoreSearch: event.request.mode === 'navigate' });
    const network = fetch(event.request).then((res) => {
      if (res.ok && res.type === 'basic') cache.put(event.request, res.clone());
      return res;
    }).catch(() => null);
    if (cached) { event.waitUntil(network); return cached; }
    return (await network) || (event.request.mode === 'navigate' ? cache.match('./index.html') : Response.error());
  })());
});

async function receiveShare(request) {
  try {
    const form = await request.formData();
    const inbox = await caches.open('share-inbox');
    let i = 0;
    for (const file of form.getAll('comics')) {
      if (!(file instanceof File)) continue;
      const key = new URL(`./__inbox/${Date.now()}-${i++}`, self.registration.scope).href;
      await inbox.put(key, new Response(file, {
        headers: { 'x-filename': encodeURIComponent(file.name), 'content-type': 'application/octet-stream' },
      }));
    }
  } catch (err) {
    console.warn('Share fehlgeschlagen', err);
  }
  return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
}
