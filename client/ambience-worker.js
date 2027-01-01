// Radius in texture pixels. With the player's 1.4x overscan this approximates
// an 80px blur on a screen with a 900px long side.
const size = 128, radius = 8, saturation = 1.6;
const diskLimit = 96;

async function render(bytes) {
  const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/jpeg'}));
  const tile = new OffscreenCanvas(size, size);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    tile.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
      side, side, 0, 0, size, size);
  } finally {
    bitmap.close();
  }

  // Mirror the edges out to four standard deviations before filtering.
  const pad = Math.ceil(radius * 4);
  const padded = new OffscreenCanvas(size + 2 * pad, size + 2 * pad);
  const ctx = padded.getContext('2d');
  for (const x of [-1, 0, 1]) {
    for (const y of [-1, 0, 1]) {
      ctx.setTransform(x ? -1 : 1, 0, 0, y ? -1 : 1,
        pad + (x > 0 ? 2 * size : 0), pad + (y > 0 ? 2 * size : 0));
      ctx.drawImage(tile, 0, 0);
    }
  }
  const out = tile.getContext('2d');
  if (!('filter' in out)) throw new Error('Canvas filters unavailable');
  out.filter = `blur(${radius}px) saturate(${saturation})`;
  out.drawImage(padded, -pad, -pad);
  return tile.convertToBlob({type: 'image/jpeg', quality: .94});
}

async function texture(jpeg) {
  const bytes = Uint8Array.from(atob(jpeg), c => c.charCodeAt(0));
  let cache, key;
  try {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
    key = `/ambience/v1/${size}-${radius}-${saturation}/${hash}`;
    cache = await caches.open('plastictree-ambience');
    const hit = await cache.match(key);
    if (hit) return hit.blob();
  } catch {} // Private browsing or insecure LAN origin.
  const blob = await render(bytes);
  if (cache) {
    try {
      await cache.put(key, new Response(blob));
      const entries = await cache.keys();
      for (const old of entries.slice(0, Math.max(0, entries.length - diskLimit))) await cache.delete(old);
    } catch {} // Storage pressure must not prevent display.
  }
  return blob;
}

self.onmessage = async ({data: {id, jpeg}}) => {
  const blob = await texture(jpeg).catch(() => null);
  self.postMessage({id, blob});
};
