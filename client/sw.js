const version = 'v48';
const cacheName = 'plastictree-shell-' + version;
const updateNotice = '/.client-updated';
const shell = [
  '/', '/index.html', '/app.js', '/audio.js', '/ahead.js', '/style.css', '/app.webmanifest',
  '/icon.svg', '/icon-maskable.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/jokes.json',
  '/plastictree.js', '/ui.js', '/player.js', '/waveform.js', '/mobile.js', '/queue.js', '/GoogleSansFlex.ttf',
  '/icons/material.svg', '/icons/night.svg', '/lyrics.js', '/artwork.js',
  '/theme.js', '/theme-worker.js', '/material-color.js', '/integrations.js', '/settings.js',
  '/gpu.js', '/player-renderer.js', '/ambience.js', '/ambience-worker.js', '/downloads.js', '/offline.js'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell);
    if (self.registration.active) {
      await cache.put(updateNotice, new Response(version));
      // Serve the complete new shell on the next navigation even if another
      // player tab stays open. Never force a reload during playback.
      await self.skipWaiting();
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('plastictree-shell-') && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// Consume the notice once, when a visible page is running this shell.
self.addEventListener('message', event => {
  if (event.data !== 'check-client-update') return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    if (await cache.delete(updateNotice)) event.source.postMessage({type: 'client-updated', version});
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
