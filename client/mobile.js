import {artist, call, on, run, state} from './ui.js';

const standalone = matchMedia('(display-mode: standalone)');
const viewport = document.querySelector('meta[name=viewport]');
const normalViewport = viewport.content;
function updateViewport() {
  const installed = standalone.matches || navigator.standalone === true;
  document.documentElement.classList.toggle('installed', installed);
  viewport.content = normalViewport + (installed ? ',maximum-scale=1,user-scalable=no' : '');
}
updateViewport();
standalone.addEventListener('change', updateViewport);
// WebKit can ignore the viewport scale limit for multi-touch gestures.
for (const type of ['gesturestart', 'gesturechange', 'touchmove']) {
  document.addEventListener(type, event => {
    if (document.documentElement.classList.contains('installed') && (!event.touches || event.touches.length > 1))
      event.preventDefault();
  }, {passive: false});
}

// Mobile browsers can require a playing media element before exposing system
// controls. Use local silence for audio focus, never the server's music stream.
function remoteSession() {
  const element = new Audio();
  element.loop = true;
  let requested = false;
  let blocked = false;

  function play() {
    if (!element.src) {
      // 10 seconds of unsigned 8-bit mono PCM at 8 kHz.
      const samples = 80000;
      const data = new Uint8Array(44 + samples);
      const header = new DataView(data.buffer);
      data.set(new TextEncoder().encode('RIFF    WAVEfmt '));
      header.setUint32(4, 36 + samples, true);
      header.setUint32(16, 16, true);
      header.setUint16(20, 1, true);
      header.setUint16(22, 1, true);
      header.setUint32(24, 8000, true);
      header.setUint32(28, 8000, true);
      header.setUint16(32, 1, true);
      header.setUint16(34, 8, true);
      data.set(new TextEncoder().encode('data'), 36);
      header.setUint32(40, samples, true);
      data.fill(128, 44);
      element.src = URL.createObjectURL(new Blob([data], {type: 'audio/wav'}));
    }
    blocked = false;
    element.play().catch((error) => {
      if (requested && error.name === 'NotAllowedError') blocked = true;
    });
  }

  document.addEventListener('click', () => {
    if (requested && blocked) play();
  });
  return (playing) => {
    if (requested === playing) return;
    requested = playing;
    if (playing) play();
    else element.pause();
  };
}

export function mediaControls(audio, current) {
  const session = navigator.mediaSession;
  if (!session) return;
  const remote = navigator.maxTouchPoints > 0 ? remoteSession() : null;
  let server = false;
  let listening = false;
  let active = false;
  let lastTrack;
  let artwork = [];

  function transport(command, value) {
    if (!active) return;
    if (listening) audio.preview(command, value);
    run(call, command, value);
  }

  function seek(seconds) {
    const {seekable, duration} = state();
    if (!seekable || !duration || !Number.isFinite(seconds)) return;
    transport('seek', Math.max(0, Math.min(duration, Math.round(seconds * 1000))));
  }

  const handlers = {
    play: () => transport('play'),
    pause: () => transport('pause'),
    stop: () => transport('stop'),
    nexttrack: () => transport('next'),
    previoustrack: () => transport('previous'),
    seekto: ({seekTime}) => seek(seekTime),
    seekbackward: ({seekOffset = 10}) => seek((audio.position ?? state().position) / 1000 - seekOffset),
    seekforward: ({seekOffset = 10}) => seek((audio.position ?? state().position) / 1000 + seekOffset)
  };

  function metadata() {
    if (!active || !window.MediaMetadata) return;
    const item = current();
    if (item.id !== state().id) return;
    const previous = lastTrack;
    lastTrack = item;
    if (previous?.id !== item.id) artwork = [];
    const publish = () => {
      session.metadata = new MediaMetadata({
        title: item.title || 'Plastic Tree',
        artist: artist(item),
        album: item.album || '',
        artwork
      });
    };
    publish();
    if (!item.art || (previous?.id === item.id && previous.art && artwork.length)) return;
    call('art').then(({id, jpeg}) => {
      if (!active || lastTrack !== item || id !== item.id || !jpeg) return;
      artwork = [{src: `data:image/jpeg;base64,${jpeg}`, type: 'image/jpeg'}];
      publish();
    }).catch(() => {}); // Metadata remains useful even without a cover.
  }

  function sync() {
    const s = state();
    const enabled = (listening || server) && !!s.id;
    remote?.(server && enabled && s.playing);
    if (enabled !== active) {
      active = enabled;
      for (const [name, handler] of Object.entries(handlers)) {
        try {
          session.setActionHandler(name, active ? handler : null);
        } catch {
          // Each browser supports a different subset of transport actions.
        }
      }
      if (!active) {
        lastTrack = undefined;
        artwork = [];
        session.metadata = null;
        session.playbackState = 'none';
        session.setPositionState?.();
      }
    }
    if (!active) return;
    if (lastTrack?.id !== s.id) metadata();
    session.playbackState = s.playing ? 'playing' : 'paused';
    if (!s.seekable || !(s.duration > 0)) {
      session.setPositionState?.();
      return;
    }
    session.setPositionState?.({
      duration: s.duration / 1000,
      position: Math.max(0, Math.min(s.duration, audio.position ?? s.position)) / 1000,
      playbackRate: s.rate || 1
    });
  }

  on('output', ({here, target}) => {
    listening = here;
    server = target === 'server' && !!remote;
    sync();
  });
  on('disconnect', () => {
    listening = false;
    server = false;
    sync();
  });
  on('state', sync);
  on('track', metadata);
}

export function playerGestures(surface, direction, verticalAction) {
  const opening = direction === 'up';
  const dialog = document.querySelector('#now-playing');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let start;
  let suppressClick = false;
  let settling = false;
  surface.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary) return;
    suppressClick = false;
    if (settling) return;
    start = undefined;
    if (event.pointerType !== 'touch' || event.target.closest('input') || !state().id) return;
    start = {id: event.pointerId, x: event.clientX, y: event.clientY, track: state().id};
  });
  surface.addEventListener('pointermove', event => {
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.node) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
      start.horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
      if (!start.horizontal && (opening ? -dy : dy) < Math.abs(dx) * 1.2) return;
      surface.setPointerCapture(event.pointerId);
      suppressClick = true;
      start.node = start.horizontal ? (opening ? surface.querySelector('.summary') : surface) : dialog;
      if (!start.horizontal) {
        dialog.classList.add('dragging');
        if (opening) verticalAction();
      }
    }
    const {node, horizontal} = start;
    if (horizontal) {
      node.style.translate = `${dx}px 0`;
      node.style.opacity = Math.max(.3, 1 - Math.abs(dx) / node.clientWidth);
    } else {
      const y = Math.max(0, (opening ? surface.getBoundingClientRect().top : 0) + dy);
      node.style.translate = `0 ${y}px`;
      node.style.setProperty('--dim', Math.max(0, 1 - y / innerHeight));
    }
  });
  async function finish(event) {
    if (event.type === 'lostpointercapture' && event.target !== surface) return;
    if (start?.id !== event.pointerId) return;
    const {node, horizontal, track, x, y} = start;
    start = undefined;
    if (!node) return;
    settling = true;
    const distance = horizontal ? event.clientX - x : (event.clientY - y) * (opening ? -1 : 1);
    const commit = event.type === 'pointerup' && track === state().id &&
      (horizontal ? Math.abs(distance) : distance) >= 55;
    const hide = !horizontal && opening !== commit;
    const sign = Math.sign(distance);
    const translate = horizontal && commit ? `${sign * node.clientWidth}px 0` : hide ? '0 100%' : '0 0';
    const duration = reduced.matches ? 0 : horizontal && commit ? 130 : 260;
    const easing = 'cubic-bezier(.2,0,0,1)';
    if (!horizontal) node.style.setProperty('--dim', hide ? 0 : 1);
    const animation = node.animate([
      {translate: node.style.translate, opacity: node.style.opacity || 1},
      {translate, opacity: horizontal && commit ? 0 : 1}
    ], {duration, easing, fill: 'forwards'});
    await animation.finished.catch(() => {});
    node.style.translate = node.style.opacity = '';
    if (horizontal && commit && track === state().id) {
      await run(call, sign < 0 ? 'next' : 'previous');
      const incoming = opening ? node : dialog.querySelector('.expanded > .cover');
      incoming?.animate([{translate: `${-sign * 35}% 0`, opacity: 0}, {translate: '0 0', opacity: 1}],
        {duration: reduced.matches ? 0 : 280, easing});
    } else if (!horizontal) {
      if (hide) dialog.close();
      dialog.classList.remove('dragging');
      dialog.style.removeProperty('--dim');
    }
    animation.cancel();
    settling = false;
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) surface.addEventListener(type, finish);
  // A swipe starting on a transport button can also produce a synthetic tap.
  surface.addEventListener('click', (event) => {
    if (!suppressClick || !event.detail) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClick = false;
  }, true);
}
