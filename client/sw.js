const cacheName = 'plastictree-shell-v14';
const shell = [
  '/', '/index.html', '/app.js', '/audio.js', '/ahead.js', '/style.css', '/app.webmanifest',
  '/icon.svg', '/icon-192.png', '/icon-512.png', '/jokes.json',
  '/plastictree.js', '/ui.js', '/player.js', '/mobile.js', '/GoogleSansFlex.ttf',
  '/icons/material.svg', '/icons/night.svg', '/lyrics.js', '/artwork.js',
  '/theme.js', '/theme-worker.js', '/material-color.js', '/integrations.js'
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

// Keep the interface available during a disconnect. Never cache playback data.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
      !shell.includes(url.pathname) || url.search) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    try {
      const response = await fetch(event.request);
      if (response.ok && !response.headers.get('cache-control')?.includes('no-store')) {
        await cache.put(event.request, response.clone()).catch(() => {});
      }
      return response;
    } catch (error) {
      return (await cache.match(event.request)) ?? Response.error();
    }
  })());
});
