const duration = 1200, memoryLimit = 12;

export function ambience(artwork) {
  const node = document.createElement('div');
  node.className = 'ambience';
  node.setAttribute('aria-hidden', 'true');
  const stack = document.createElement('div');
  stack.className = 'textures';
  node.append(stack);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const supported = window.Worker && window.OffscreenCanvas;
  const pending = new Map(), memory = new Map();
  let worker, serial = 0, revision = 0, idle;
  let selected, visible, fade;

  // Exact JPEG equality also shares in-flight work across song IDs.
  function generate(jpeg) {
    if (memory.has(jpeg)) return memory.get(jpeg);
    if (!worker) {
      worker = new Worker(new URL('./ambience-worker.js', import.meta.url));
      worker.onmessage = ({data: {id, blob}}) => {
        pending.get(id)?.(blob);
        pending.delete(id);
      };
      worker.onerror = () => {
        worker.terminate();
        worker = null;
        for (const resolve of pending.values()) resolve(null);
        pending.clear();
      };
    }
    const result = new Promise(resolve => {
      pending.set(++serial, resolve);
      worker.postMessage({id: serial, jpeg});
    });
    if (memory.size >= memoryLimit) memory.delete(memory.keys().next().value);
    memory.set(jpeg, result);
    return result;
  }

  async function update(id) {
    const request = ++revision;
    selected = id;
    if (!id || !supported) return;
    const {jpeg} = await artwork(id);
    if (!jpeg || visible === jpeg || request !== revision) return;
    const blob = await generate(jpeg);
    if (!blob || request !== revision) return;

    const image = new Image();
    image.alt = '';
    const url = URL.createObjectURL(blob);
    try {
      image.src = url;
      await image.decode();
    } catch {
      return;
    } finally {
      URL.revokeObjectURL(url);
    }
    // Finish an already visible blend before reusing its bottom layer.
    // Only the most recent request can start another blend.
    if (fade) await fade.finished;
    if (request !== revision || visible === jpeg) return;
    visible = jpeg;
    stack.append(image);
    if (node.isConnected && !reduced.matches && image.animate) {
      fade = image.animate([{opacity: 0}, {opacity: 1}], {duration, easing: 'ease-in-out'});
      await fade.finished;
      fade = null;
    }
    while (stack.firstChild !== image) stack.firstChild.remove();
  }

  function prefetch(id) {
    if (!window.requestIdleCallback || !supported) return;
    if (idle !== undefined) cancelIdleCallback(idle);
    idle = undefined;
    if (!id || id === selected || navigator.connection?.saveData) return;
    idle = requestIdleCallback(async () => {
      const token = idle;
      const {jpeg} = await artwork(id).catch(() => ({}));
      if (token === idle && jpeg) {
        try { await generate(jpeg); } catch {}
      }
    });
  }
  return {node, update, prefetch};
}
