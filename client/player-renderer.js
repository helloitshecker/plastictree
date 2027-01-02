import {surface} from './gpu.js';

// CSS ease-in-out, sampled without allocating a DOM animation per blend.
function ease(x) {
  let t = x;
  for (let i = 0; i < 4; i++) {
    t -= (t * (1.26 + t * (-.78 + .52 * t)) - x) / (1.26 + t * (-1.56 + 1.56 * t));
  }
  return t * t * (3 - 2 * t);
}

export function backdrop(stack) {
  let frame, finish, latest;
  function stop() {
    cancelAnimationFrame(frame);
    if (finish) {
      stack.replaceChildren(latest);
      finish();
      finish = undefined;
    }
  }
  // The decoded DOM image survives context loss and is uploaded lazily.
  const gpu = surface(128, stop, () => {});
  if (!gpu) return;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
  });

  return function blend(image, duration) {
    const last = stack.lastElementChild;
    const previous = last && gpu.upload(last, last);
    const current = gpu.upload(image, image, previous);
    if (!current || (last && !previous)) return;
    latest = image;
    stack.replaceChildren(gpu.canvas);
    return new Promise(resolve => {
      finish = resolve;
      const start = performance.now();
      function step(now) {
        if (!stack.closest('dialog[open]') || document.hidden) return stop();
        const t = Math.min(1, Math.max(0, (now - start) / duration));
        if (t >= 1) return stop();
        const amount = ease(t);
        gpu.draw(current, previous || current, amount, previous ? 1 : amount);
        frame = requestAnimationFrame(step);
      }
      frame = requestAnimationFrame(step);
    });
  };
}

// Keep the original image available for video overlays, failed decodes and
// context loss. Only the active player owns a surface, across track changes.
export function coverRenderer() {
  if (!window.ResizeObserver || !window.CanvasRenderingContext2D?.prototype.roundRect) return;
  let target, texture, source, mask, side, x = 0, alpha = 1;
  let maskSide, maskWidth, maskRadius, active = false;
  function show(visible) {
    if (active === visible) return;
    active = visible;
    target.classList.toggle('gpu-cover', visible);
  }
  function reset() {
    show(false);
    gpu.canvas.remove();
    texture = undefined;
  }
  const gpu = surface(1, reset, () => {
    mask = undefined;
    refresh();
  }, true);
  if (!gpu) return;
  gpu.canvas.setAttribute('aria-hidden', 'true');

  function resize() {
    if (!side || document.hidden) return;
    const radius = parseFloat(getComputedStyle(target).borderTopLeftRadius);
    const width = Math.min(side * 3 + 224, Math.max(innerWidth * 2, side + 224));
    if (mask && maskSide === side && maskWidth === width && radius === maskRadius) return;
    maskSide = side;
    maskWidth = width;
    maskRadius = radius;
    mask = gpu.resize(width, side + 224, side, radius);
    if (active && texture && mask) gpu.draw(texture, mask, x, alpha);
  }
  const bounds = new ResizeObserver(entries => {
    const box = entries[0];
    if (box.target !== target) return;
    side = box.contentRect.width;
    if (side && texture) resize();
    else refresh();
  });
  const observer = new MutationObserver(refresh);
  async function refresh() {
    if (!target?.isConnected || document.hidden || !side) return;
    // Keep video playback and its controls on their native compositor layer.
    if (target.querySelector('video, .motion-retry')) {
      if (texture) reset();
      return;
    }
    const img = target.querySelector('img');
    if (!img || texture) return;
    const node = target, key = source;
    try {
      await img.decode();
      await Promise.allSettled(img.getAnimations().map(animation => animation.finished));
      if (node !== target || !node.isConnected || document.hidden || texture ||
          !side || x || node.querySelector('video, .motion-retry')) return;
      resize();
      if (!mask) return;
      texture = gpu.upload(key, img);
      if (!texture) return;
      node.prepend(gpu.canvas);
    } catch {
      if (node === target) reset();
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (active && texture) gpu.draw(texture, mask, x, alpha);
    else refresh();
  });
  function attach(node, id, size) {
    observer.disconnect();
    bounds.disconnect();
    reset();
    target = node;
    source = size + ':' + id;
    side = x = 0;
    alpha = 1;
    observer.observe(node, {childList: true});
    bounds.observe(node);
  }
  async function warm(key, src) {
    if (document.hidden || gpu.has(key)) return;
    const image = new Image();
    image.src = src;
    await image.decode();
    if (!document.hidden) gpu.upload(key, image, texture);
  }
  function swipe(node, position, value) {
    if (node !== target) return false;
    if (x === position && alpha === value) return !!texture;
    x = position;
    alpha = value;
    if (!texture) {
      if (!x) refresh();
      return false;
    }
    if (!mask || document.hidden) return false;
    show(x !== 0);
    if (active) gpu.draw(texture, mask, x, alpha);
    return true;
  }
  return {attach, warm, swipe};
}
