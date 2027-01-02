import {action, call, choice, el, row, state, player} from './ui.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const cache = new Map();
const network = {credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'};

function appleUrl(value, extension, base) {
  if (!value) return;
  const url = new URL(value, base);
  if (url.origin === 'https://mvod.itunes.apple.com' && url.pathname.endsWith(extension)) return url.href;
}

// The highest-resolution MP4 can be several times larger than the visible cover.
// Use the Apple playlist to locate a screen-sized, single-file H.264 rendition.
async function rendition(master, size, signal) {
  const response = await fetch(master, {...network, signal});
  if (!response.ok) return;
  const lines = (await response.text()).split(/\r?\n/);
  const variants = [];
  for (const [i, line] of lines.entries()) {
    if (!line.startsWith('#EXT-X-STREAM-INF:') || !line.includes('avc1.')) continue;
    const [, width, height] = line.match(/RESOLUTION=(\d+)x(\d+)/) || [];
    const url = appleUrl(lines[i + 1], '.m3u8', master);
    if (url && width && width === height) variants.push({width: Number(width), url});
  }
  variants.sort((a, b) => a.width - b.width);
  const variant = variants.find(v => v.width >= size) || variants.at(-1);
  if (!variant) return;
  const playlist = await fetch(variant.url, {...network, signal});
  if (!playlist.ok) return;
  const files = new Set((await playlist.text()).split(/\r?\n/).filter(line => line && !line.startsWith('#')));
  if (files.size === 1) return appleUrl([...files][0], '.mp4', variant.url);
}

async function lookup(item, artist, size, signal) {
  const key = JSON.stringify([artist, item.album || item.title, size]);
  if (cache.has(key)) return cache.get(key);
  const params = new URLSearchParams({s: item.title, a: artist});
  if (item.album) params.set('al', item.album);
  const duration = state().duration || item.duration;
  if (duration) params.set('d', Math.round(duration / 1000));
  const response = await fetch(`https://artwork.boidu.dev/?${params}`, {...network, signal});
  if (!response.ok) return;
  const {animated, videoUrl} = await response.json();
  const master = appleUrl(animated, '.m3u8');
  const stream = master && await rendition(master, size, signal).catch(() => null);
  const url = stream || appleUrl(videoUrl, '.mp4');
  if (!signal.aborted) {
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(key, url);
  }
  return url;
}

async function source(item, artist, size, signal) {
  if (!player.ready) return lookup(item, artist, size, signal);
  const result = await call('online', {kind: 'artwork', id: item.id}).catch(() => null);
  if (signal.aborted) return;
  if (!result) return lookup(item, artist, size, signal);
  const direct = appleUrl(result.videoUrl, '.mp4');
  if (!direct || !result.key) return direct;
  // A private, same-origin download works on mobile networks that block the
  // artwork provider/CDN. Keep the capability out of URLs and browser caches.
  try {
    const response = await fetch(`/motion/${encodeURIComponent(item.id)}`, {
      ...network, signal, headers: {Authorization: `Bearer ${result.key}`}, cache: 'no-store'
    });
    if (response.ok && response.headers.get('content-type') === 'video/mp4') return await response.blob();
  } catch {
    // Older servers and exceptionally large covers can still use the direct URL.
  }
  return direct;
}

export function motionArtwork(dialog, current) {
  let mode = 'auto';
  try {
    mode = localStorage.getItem('motion-artwork') || mode;
  } catch {
    // Storage can be disabled in private browsing.
  }
  let target, request, video, localUrl, retry;

  function reset() {
    request?.abort();
    request = undefined;
    retry?.remove();
    retry = undefined;
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
      video = undefined;
    }
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = undefined;
  }

  function prompt(label, activate) {
    retry?.remove();
    retry = action(label, 'play_arrow', activate);
    retry.classList.add('motion-retry');
    target.append(retry);
  }

  function play(clip) {
    clip.play().catch(error => {
      if (video !== clip || error.name === 'AbortError') return;
      clip.dataset.blocked = 'true';
      clip.classList.remove('visible');
      if (error.name === 'NotAllowedError') {
        prompt('Play animated artwork', () => play(clip));
      }
    });
  }

  function sync() {
    if (!dialog.open || !target) return;
    const enabled = mode === 'on' || (mode === 'auto' && !reduceMotion.matches && !navigator.connection?.saveData);
    if (!enabled) return reset();
    if (!state().playing || document.hidden || target.inert || !target.getClientRects().length) {
      video?.pause();
      return;
    }
    if (video) {
      if (video.paused && !video.error && !video.dataset.blocked) play(video);
      return;
    }
    if (!player.ready && navigator.onLine === false) return;
    const item = current();
    const artist = item.artist || item.albumartist || item.album_artist;
    if (request || !artist || !item.title || item.id !== target.dataset.id) return;
    const controller = (request = new AbortController());
    const {signal} = controller;
    const size = Math.min(960, target.clientWidth * devicePixelRatio);
    const timeout = setTimeout(() => controller.abort(), 40000);
    source(item, artist, size, signal).then(clip => {
      if (signal.aborted || !clip || !dialog.open) return;
      video = el('video', 'motion-art');
      video.defaultMuted = video.muted = true;
      video.loop = video.playsInline = video.disablePictureInPicture = true;
      video.setAttribute('webkit-playsinline', '');
      video.setAttribute('aria-hidden', 'true');
      video.preload = 'auto';
      video.onplaying = event => {
        if (video !== event.target) return;
        retry?.remove();
        delete video.dataset.blocked;
        video.classList.add('visible');
      };
      video.onerror = event => event.target.classList.remove('visible');
      if (clip instanceof Blob) localUrl = URL.createObjectURL(clip);
      video.src = localUrl || clip;
      target.append(video);
      sync();
    }).catch(() => {
      // The local cover stays visible if the provider or CDN is unavailable.
    }).finally(() => clearTimeout(timeout));
  }

  window.addEventListener('online', () => {
    if (!player.ready && (!video || video.error)) reset();
    sync();
  });
  document.addEventListener('visibilitychange', sync);
  reduceMotion.addEventListener('change', sync);
  dialog.addEventListener('close', reset);
  return {
    attach(cover) {
      reset();
      target = cover;
    },
    sync,
    setting() {
      return row(el('span', '', 'Animated artwork'),
        choice('Animated artwork', {auto: 'Auto', on: 'On', off: 'Off'}, mode, value => {
          mode = value;
          sync();
          try {
            localStorage.setItem('motion-artwork', value);
          } catch {
            // Keep the choice for this tab.
          }
        }));
    }
  };
}
