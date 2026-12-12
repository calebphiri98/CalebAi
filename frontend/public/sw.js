/* Only public, versioned frontend assets are cached. Auth, chats, uploads and API traffic are never intercepted. */
const CACHE = 'caleb-ai-public-v1';
const STATIC = [
  '/offline.html',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable.png',
  '/manifest.webmanifest',
];
self.addEventListener('install', (event) =>
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(STATIC)))
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('caleb-ai-public-') && k !== CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  )
);
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (
    req.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api') ||
    req.headers.has('authorization') ||
    url.search
  )
    return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }
  if (
    !STATIC.includes(url.pathname) &&
    !/^\/assets\/[\w.-]+\.(js|css|woff2?|png|svg)$/.test(url.pathname)
  )
    return;
  event.respondWith(
    caches.match(req).then(
      (cached) =>
        cached ||
        fetch(req).then(async (response) => {
          if (response.ok && response.type === 'basic') {
            const cache = await caches.open(CACHE);
            await cache.put(req, response.clone());
          }
          return response;
        })
    )
  );
});
