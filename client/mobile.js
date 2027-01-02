import {artist, call, notify, on, run, state} from './ui.js';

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
  clearTimeout(press?.timer);
  press?.button.classList.remove('touch-pressed');
  press = undefined;
}
document.addEventListener('pointerdown', event => {
  releasePress();
  held = false;
  if (!event.isPrimary || event.pointerType !== 'touch') return;
  const button = event.target.closest('button:enabled');
  if (!button) return;
  press = {button, id: event.pointerId, x: event.clientX, y: event.clientY};
  button.classList.add('touch-pressed');
  const node = contextTarget(event);
  if (node) press.timer = setTimeout(() => {
    releasePress();
    if (!node.isConnected) return;
    held = true;
    navigator.vibrate?.(8);
    run(contexts.get(node));
  }, 450);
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
const measureDrags = new URLSearchParams(location.search).get('frames') === '1';

// Count touch-driven paints only. No sampling loop runs while idle.
function reportDrag(motion) {
  if (motion.count < 8) return;
  const samples = motion.intervals.subarray(0, Math.min(motion.count, motion.intervals.length));
  samples.sort();
  const p95 = samples[Math.ceil(samples.length * .95) - 1];
  const hz = Math.round(1000 * motion.count / (motion.last - motion.first));
  const layer = motion.horizontal ? (motion.gpu ? 'WebGL2' : 'DOM') : 'Dialog';
  setTimeout(() => notify(layer + ' · ' + hz + ' updates/s · p95 ' + p95.toFixed(1) + ' ms'), 400);
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

// Keep dimming outside the dialog. A custom property inherited by the
// whole player used to invalidate its descendants on every touch sample.
const dimmer = document.createElement('div');
dimmer.className = 'player-dimmer';

function cancelSpring(motion) {
  if (!motion.slide) return;
  motion.position = motion.at(motion.slide.currentTime || 0);
  motion.slide.onfinish = null;
  motion.slide.cancel();
  motion.dim?.cancel();
  motion.slide = motion.dim = null;
}

function paintDrag(motion, position) {
  const {node, horizontal, extent} = motion;
  motion.position = horizontal ? position : Math.max(0, position);
  if (horizontal) {
    const alpha = Math.max(0, 1 - Math.abs(position) / extent);
    if (motion.swipe?.(node, position, alpha)) {
      if (measureDrags) motion.gpu = true;
      return;
    }
    node.style.translate = position + 'px 0';
    node.style.opacity = alpha;
  } else if (motion.queue) {
    node.style.translate = '0 ' + motion.position + 'px';
  } else if (motion.drag) {
    motion.drag.currentTime = motion.shade.currentTime = motion.position;
  } else {
    node.style.translate = '0 ' + motion.position + 'px';
    dimmer.style.opacity = Math.max(0, 1 - motion.position / extent);
  }
}

function clearDrag(motion) {
  const {node} = motion;
  cancelAnimationFrame(motion.frame);
  motion.swipe?.(node, 0, 1);
  motions.delete(node);
  node.style.translate = node.style.opacity = node.style.willChange = '';
  if (!motion.horizontal) {
    motion.drag?.cancel();
    motion.shade?.cancel();
    cancelSpring(motion);
    if (!motion.queue) dimmer.remove();
  }
  node.classList.remove('dragging');
  if (!motion.horizontal && !motion.queue) node.dispatchEvent(new Event('slideend'));
}

// Critically damped spring evaluated in elapsed seconds, independent of
// refresh rate. The release velocity is in CSS pixels per millisecond.
function settle(motion, target, velocity, complete) {
  const offset = motion.position - target;
  // A committed skip waits for the outgoing cover, so give it a shorter exit.
  const speed = motion.horizontal ? (target ? 56 : 38) : 30;
  const slope = speed * offset + 1000 * velocity;
  // Sample the same spring once on release. The compositor can then run
  // the translation and opacity at presentation rate without JS callbacks.
  if (!motion.horizontal && !reducedMotion.matches && motion.node.animate) {
    const at = motion.at = ms => {
      const t = ms / 1000;
      return Math.max(0, target + (offset + slope * t) * Math.exp(-speed * t));
    };
    const translate = [], opacity = [];
    const interval = 1000 / 120;
    for (let i = 0; i < 40; i++) {
      const y = at(i * interval);
      if (i > 12 && Math.abs(y - target) < .5) break;
      translate.push('0 ' + y + 'px');
      opacity.push(Math.max(0, 1 - y / motion.extent));
    }
    const options = {duration: translate.length * interval, fill: 'both'};
    translate.push('0 ' + target + 'px');
    opacity.push(Math.max(0, 1 - target / motion.extent));
    motion.slide = motion.node.animate({translate}, options);
    if (!motion.queue) motion.dim = dimmer.animate({opacity}, options);
    motion.slide.onfinish = () => {
      if (motions.get(motion.node) !== motion) return;
      clearDrag(motion);
      complete?.();
    };
    return;
  }
  const started = performance.now();
  function step(now) {
    const t = Math.max(0, now - started) / 1000;
    const error = (offset + slope * t) * Math.exp(-speed * t);
    if (document.hidden || reducedMotion.matches || t * speed >= 10 || (t * speed > 3 && Math.abs(error) < .5)) {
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

// The queue uses the dialog spring without moving the underlying player or dimmer.
export function queueSlide(node, hide, velocity = 0) {
  const previous = motions.get(node);
  if (previous) {
    cancelAnimationFrame(previous.frame);
    cancelSpring(previous);
  }
  const extent = innerHeight;
  const motion = {queue: true, node, extent, position: previous?.position ?? (hide ? 0 : extent)};
  motions.set(node, motion);
  paintDrag(motion, motion.position);
  settle(motion, hide ? extent : 0, velocity, () => {
    if (hide) node.dispatchEvent(new Event('dismiss'));
  });
}

export function playerGestures(surface, direction, verticalAction, swipe, queue) {
  const opening = direction === 'up';
  const dismissing = direction === 'dismiss';
  const lifting = direction === 'lift';
  const dialog = document.querySelector('#now-playing');
  let start;
  let suppressClick = false;
  if (dismissing) surface.addEventListener('reset-slide', () => {
    start = undefined;
    const motion = motions.get(surface);
    if (motion) clearDrag(motion);
  });
  if (opening) dialog.addEventListener('close', () => {
    const motion = motions.get(dialog);
    if (motion && !dialog.open) clearDrag(motion);
  });

  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    suppressClick = false;
    if (event.pointerType !== 'touch' || event.target.closest('input, .motion-retry') || !state().id) return;
    if (lifting && (!queue.mobile() || event.target.closest('button, .timeline'))) return;
    if (dismissing && (!queue.mobile() || event.target.closest('.round') ||
        (event.target.closest('.queue-scroll') && queue.scroll.scrollTop > 0))) return;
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

  function paintSample(now) {
    const motion = start?.motion;
    if (!motion || motions.get(motion.node) !== motion) return;
    motion.frame = 0;
    if (measureDrags) {
      if (motion.last === undefined) motion.first = now;
      else motion.intervals[motion.count++ % motion.intervals.length] = now - motion.last;
      motion.last = now;
    }
    paintDrag(motion, start.position);
  }

  surface.addEventListener('pointermove', event => {
    if (start?.id !== event.pointerId) return;
    const firstMove = !start.motion;
    if (firstMove) {
      const dx = Math.abs(event.clientX - start.x);
      const dy = event.clientY - start.y;
      if (Math.max(dx, Math.abs(dy)) < dragThreshold) return;
      const horizontal = dx > Math.abs(dy) * 1.2;
      if ((horizontal && dismissing) || (lifting && (dy >= -dx * 1.2 || motions.has(dialog)))) {
        start = undefined;
        return;
      }
      const reveal = !opening && !dismissing && queue?.mobile() && dy < -dx * 1.2 && !motions.has(dialog);
      if (!reveal && !horizontal && (opening ? -dy : dy) < dx * 1.2 &&
          !(motions.has(dismissing ? surface : dialog) && Math.abs(dy) >= dx * 1.2)) return;
      if (reveal) queue.show(true);
      let node = dialog;
      if (reveal || dismissing) node = queue.node;
      else if (horizontal) node = opening ? surface.querySelector('.summary') : surface;
      const previous = motions.get(node);
      if (previous) {
        cancelAnimationFrame(previous.frame);
        previous.drag?.cancel();
        previous.shade?.cancel();
        cancelSpring(previous);
      }
      const extent = horizontal ? Math.max(1, node.clientWidth) : innerHeight;
      start.origin = previous?.position ?? (reveal ? extent : !horizontal && opening ? surface.getBoundingClientRect().top : 0);
      start.motion = {node, queue: reveal || dismissing, horizontal, extent, swipe: horizontal ? swipe : undefined, position: start.origin};
      if (measureDrags) {
        start.motion.intervals = new Float32Array(512);
        start.motion.count = 0;
      }
      motions.set(node, start.motion);
      surface.setPointerCapture(event.pointerId);
      suppressClick = true;
      node.style.willChange = horizontal ? 'translate, opacity' : 'translate';
      node.classList.add('dragging');
      if (start.motion.queue) {
        sample(event);
        paintDrag(start.motion, start.position);
        return;
      }
      if (!horizontal && !dimmer.isConnected) document.body.append(dimmer);
      if (!horizontal && opening) {
        verticalAction();
        dialog.querySelector('.expanded > .cover')?.classList.add('swiped');
      }
      if (!horizontal && node.animate) {
        const options = {duration: extent, fill: 'both'};
        const {motion} = start;
        motion.drag = node.animate({translate: ['0 0', '0 ' + extent + 'px']}, options);
        motion.shade = dimmer.animate({opacity: [1, 0]}, options);
        motion.drag.pause();
        motion.shade.pause();
      }
    }
    sample(event);
    const {motion} = start;
    // Position the dialog before its first paint, even on a slow opening frame.
    if (firstMove && !motion.horizontal && opening) return paintDrag(motion, start.position);
    if (!motion.frame) motion.frame = requestAnimationFrame(paintSample);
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
    if (measureDrags) reportDrag(motion);
    if (released) motion.position = horizontal ? position : Math.max(0, position);
    const distance = position - origin;
    const projected = distance + velocity * 100;
    if (motion.queue) {
      const commit = released && Math.abs(distance) >= 18 && projected * (dismissing ? 1 : -1) >= 55;
      queueSlide(node, dismissing === commit, released ? velocity : 0);
      return;
    }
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
      const arrival = {node: incoming, horizontal: true, extent, swipe};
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

// Share the Material press lifetime and movement threshold with touch menus.
const contexts = new WeakMap();
export function contextActions(node, open) {
  node.classList.add('contextual');
  contexts.set(node, open);
}
function contextTarget(event) {
  const node = event.target.closest('.contextual');
  return node && !event.target.closest('.round') ? node : null;
}
let held = false;
document.addEventListener('contextmenu', event => {
  const node = contextTarget(event);
  if (!node) return;
  event.preventDefault();
  if (held || press || event.pointerType === 'touch') return;
  run(contexts.get(node));
});
document.addEventListener('click', event => {
  if (!held || !event.detail) return;
  held = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
document.addEventListener('scroll', () => {
  if (press?.timer) releasePress();
}, passiveCapture);
document.addEventListener('visibilitychange', releasePress);
