const cacheName = 'plastictree-shell-v23';
const shell = [
  '/', '/index.html', '/app.js', '/audio.js', '/ahead.js', '/style.css', '/app.webmanifest',
  '/icon.svg', '/icon-192.png', '/icon-512.png', '/jokes.json',
  '/plastictree.js', '/ui.js', '/player.js', '/mobile.js', '/GoogleSansFlex.ttf',
  '/icons/material.svg', '/icons/night.svg', '/lyrics.js', '/artwork.js',
  '/theme.js', '/theme-worker.js', '/material-color.js', '/integrations.js', '/settings.js',
  '/downloads.js', '/offline.js'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('plastictree-shell-') && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// Only cache the public shell here. Completed tracks live separately in IndexedDB.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
      !shell.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(url.pathname);
    return cached || fetch(event.request);
  })());
});
