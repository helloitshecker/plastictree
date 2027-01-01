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
for (const type of ['gesturestart', 'gesturechange']) {
  document.addEventListener(type, event => {
    if (document.documentElement.classList.contains('installed'))
      event.preventDefault();
  }, {passive: false});
}

// Keep one-finger scrolling free of blocking touchmove handlers.
function preventPinch(event) {
  if (event.touches.length > 1 && event.cancelable) event.preventDefault();
}
document.addEventListener('touchstart', event => {
  if (event.touches.length > 1 && document.documentElement.classList.contains('installed'))
    document.addEventListener('touchmove', preventPinch, {passive: false});
}, {passive: true});
for (const type of ['touchend', 'touchcancel']) {
  document.addEventListener(type, event => {
    if (event.touches.length < 2) document.removeEventListener('touchmove', preventPinch);
  }, {passive: true});
}

// Show contact immediately. Leave activation to the native click so scrolling,
// cancelled touches and keyboard input retain the browser's normal behavior.
const dragThreshold = 8;
const passiveCapture = {capture: true, passive: true};
let press;
function releasePress() {
  press?.button.classList.remove('touch-pressed');
  press = undefined;
}
document.addEventListener('pointerdown', event => {
  releasePress();
  if (!event.isPrimary || event.pointerType !== 'touch') return;
  const button = event.target.closest('button:enabled');
  if (!button) return;
  press = {button, id: event.pointerId, x: event.clientX, y: event.clientY};
  button.classList.add('touch-pressed');
}, passiveCapture);
document.addEventListener('pointermove', event => {
  if (press?.id !== event.pointerId) return;
  if (Math.max(Math.abs(event.clientX - press.x), Math.abs(event.clientY - press.y)) >= dragThreshold)
    releasePress();
}, passiveCapture);
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  document.addEventListener(type, event => {
    if (press?.id === event.pointerId) releasePress();
  }, passiveCapture);
}
window.addEventListener('blur', releasePress);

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

// Both the footer and the cover can move the same dialog. Keep its current
// position available for a new touch without measuring a moving element.
const motions = new WeakMap();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function paintDrag(motion, position) {
  const {node, horizontal, extent} = motion;
  motion.position = horizontal ? position : Math.max(0, position);
  if (horizontal) {
    node.style.translate = position + 'px 0';
    node.style.opacity = Math.max(0, 1 - Math.abs(position) / extent);
  } else {
    node.style.translate = '0 ' + motion.position + 'px';
    node.style.setProperty('--dim', Math.max(0, 1 - motion.position / extent));
  }
}

function clearDrag(motion) {
  const {node} = motion;
  cancelAnimationFrame(motion.frame);
  motions.delete(node);
  node.style.translate = node.style.opacity = node.style.willChange = '';
  node.style.removeProperty('--dim');
  node.classList.remove('dragging');
}

// Critically damped spring evaluated in elapsed seconds, independent of
// refresh rate. The release velocity is in CSS pixels per millisecond.
function settle(motion, target, velocity, complete) {
  const offset = motion.position - target;
  // A committed skip waits for the outgoing cover, so give it a shorter exit.
  const speed = motion.horizontal ? (target ? 56 : 38) : 30;
  const slope = speed * offset + 1000 * velocity;
  const started = performance.now();
  function step(now) {
    const t = Math.max(0, now - started) / 1000;
    const error = (offset + slope * t) * Math.exp(-speed * t);
    if (reducedMotion.matches || t * speed >= 10 || (t * speed > 3 && Math.abs(error) < .5)) {
      if (motion.horizontal && target !== 0) {
        // Keep the outgoing artwork offscreen until the new track arrives.
        paintDrag(motion, target);
      } else clearDrag(motion);
      complete?.();
      return;
    }
    paintDrag(motion, target + error);
    motion.frame = requestAnimationFrame(step);
  }
  motion.frame = requestAnimationFrame(step);
}

export function playerGestures(surface, direction, verticalAction) {
  const opening = direction === 'up';
  const dialog = document.querySelector('#now-playing');
  let start;
  let suppressClick = false;
  if (opening) dialog.addEventListener('close', () => {
    const motion = motions.get(dialog);
    if (motion && !dialog.open) clearDrag(motion);
  });

  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    suppressClick = false;
    if (event.pointerType !== 'touch' || event.target.closest('input') || !state().id) return;
    start = {id: event.pointerId, x: event.clientX, y: event.clientY, track: state().id,
      time: event.timeStamp, distance: 0, velocity: 0};
  }, {passive: true});

  function sample(event) {
    const distance = start.motion.horizontal ? event.clientX - start.x : event.clientY - start.y;
    const dt = event.timeStamp - start.time;
    if (dt > 0) {
      const speed = Math.max(-3, Math.min(3, (distance - start.distance) / dt));
      // Time-based smoothing gives the same fling on 60 and 120 Hz panels.
      start.velocity = dt > 90 ? 0 : speed + (start.velocity - speed) * Math.exp(-dt / 28);
      start.time = event.timeStamp;
      start.distance = distance;
    }
    start.position = start.origin + distance;
  }

  surface.addEventListener('pointermove', event => {
    if (start?.id !== event.pointerId) return;
    const firstMove = !start.motion;
    if (firstMove) {
      const dx = Math.abs(event.clientX - start.x);
      const dy = event.clientY - start.y;
      if (Math.max(dx, Math.abs(dy)) < dragThreshold) return;
      const horizontal = dx > Math.abs(dy) * 1.2;
      if (!horizontal && (opening ? -dy : dy) < dx * 1.2 &&
          !(motions.has(dialog) && Math.abs(dy) >= dx * 1.2)) return;
      const node = horizontal ? (opening ? surface.querySelector('.summary') : surface) : dialog;
      const previous = motions.get(node);
      if (previous) cancelAnimationFrame(previous.frame);
      const extent = horizontal ? Math.max(1, node.clientWidth) : innerHeight;
      start.origin = previous?.position ?? (!horizontal && opening ? surface.getBoundingClientRect().top : 0);
      start.motion = {node, horizontal, extent, position: start.origin};
      motions.set(node, start.motion);
      surface.setPointerCapture(event.pointerId);
      suppressClick = true;
      node.style.willChange = horizontal ? 'translate, opacity' : 'translate';
      node.classList.add('dragging');
      if (!horizontal && opening) {
        verticalAction();
        dialog.querySelector('.expanded > .cover')?.classList.add('swiped');
      }
    }
    sample(event);
    const {motion} = start;
    // Position the dialog before its first paint, even on a slow opening frame.
    if (firstMove) return paintDrag(motion, start.position);
    if (!motion.frame) motion.frame = requestAnimationFrame(() => {
      motion.frame = 0;
      if (start?.motion === motion && motions.get(motion.node) === motion)
        paintDrag(motion, start.position);
    });
  }, {passive: true});

  function finish(event) {
    if (event.type === 'lostpointercapture' && event.target !== surface) return;
    if (start?.id !== event.pointerId) return;
    const {motion, track, origin} = start;
    const released = event.type === 'pointerup' && track === state().id;
    if (motion && released) sample(event);
    const {position, velocity} = start;
    start = undefined;
    if (!motion || motions.get(motion.node) !== motion) return;
    cancelAnimationFrame(motion.frame);
    const {node, horizontal, extent} = motion;
    // Include any movement queued since the last animation frame.
    if (released) paintDrag(motion, position);
    const distance = position - origin;
    const projected = distance + velocity * 100;
    const commit = released && Math.abs(distance) >= 18 &&
      (horizontal ? Math.abs(projected) : projected * (opening ? -1 : 1)) >= 55;
    if (!horizontal) {
      const hide = opening !== commit;
      settle(motion, hide ? extent : 0, released ? velocity : 0, () => {
        if (hide) dialog.close();
      });
      return;
    }
    const sign = Math.sign(projected);
    settle(motion, commit ? sign * extent : 0, released ? velocity : 0, async () => {
      if (!commit) return;
      if (track !== state().id) return clearDrag(motion);
      // A slow controller response must not leave the player invisible.
      const restore = setTimeout(() => {
        if (motions.get(node) === motion) clearDrag(motion);
      }, 450);
      await run(call, sign < 0 ? 'next' : 'previous');
      clearTimeout(restore);
      if (motions.get(node) !== motion) return;
      clearDrag(motion);
      const incoming = opening ? node : dialog.querySelector('.expanded > .cover');
      if (!incoming?.isConnected || motions.has(incoming) || reducedMotion.matches) return;
      const arrival = {node: incoming, horizontal: true, extent};
      motions.set(incoming, arrival);
      if (!opening) incoming.classList.add('swiped');
      incoming.style.willChange = 'translate, opacity';
      paintDrag(arrival, -sign * extent * .35);
      settle(arrival, 0, 0);
    });
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) surface.addEventListener(type, finish);
  // A swipe starting on a transport button can also produce a synthetic tap.
  surface.addEventListener('click', event => {
    if (!suppressClick || !event.detail) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClick = false;
  }, true);
}
