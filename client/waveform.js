// A mobile swipe across the viewport moves through half the track.
export function waveLayout(width, fraction, wide) {
  const span = wide ? width - 12 : width * 2;
  const cursor = wide ? 6 + span * fraction : width / 2;
  return {span, cursor, left: cursor - span * fraction};
}

export function seekFraction(layout, x, dragStart) {
  if (dragStart === undefined) return (x - layout.left) / layout.span;
  return (layout.cursor - layout.left + dragStart - x) / layout.span;
}

export function waveform(canvas, input, wide, preview, commit, position) {
  const ctx = canvas.getContext('2d');
  let peaks, drag, frame, colors, bufferedEnd = 0;
  function palette() {
    const style = getComputedStyle(canvas);
    colors = ['--primary', '--secondary', '--outline', '--surface'].map(key => style.getPropertyValue(key).trim());
  }
  function draw(fraction) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = devicePixelRatio;
    const w = Math.round(width * scale), h = Math.round(height * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!colors) palette();
    const {left, span, cursor} = waveLayout(width, fraction, wide.matches);
    const count = Math.max(1, Math.floor(span / 4));
    const step = span / count;
    const end = left + span * bufferedEnd / 100;
    for (let i = Math.max(0, Math.floor(-left / step)); i < count; i++) {
      const x = left + i * step;
      if (x >= width) break;
      let peak = 0;
      if (peaks) {
        const stride = peaks.length / count;
        for (let j = Math.floor(i * stride); j < Math.ceil((i + 1) * stride); j++)
          peak = Math.max(peak, peaks[j] || 0);
      }
      const size = 4 + peak * (height - 10);
      ctx.fillStyle = colors[x < cursor ? 0 : x < end ? 1 : 2];
      ctx.fillRect(x, (height - size) / 2, step - 1.5, size);
    }
    ctx.fillStyle = colors[0];
    if (wide.matches) {
      ctx.beginPath();
      ctx.arc(cursor, height / 2, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = colors[3];
      ctx.stroke();
    } else ctx.fillRect(cursor - 1.5, 0, 3, height);
  }
  function refresh() {
    draw(input.valueAsNumber / input.max);
  }
  function animate() {
    frame = 0;
    if (document.hidden || !canvas.closest('dialog[open]')) return;
    draw(Math.min(1, position() / input.max));
    frame = requestAnimationFrame(animate);
  }
  new ResizeObserver(refresh).observe(canvas);
  document.addEventListener('themechange', () => {
    colors = undefined;
    refresh();
  });
  // Suppress native touch seeking, which would overwrite the relative drag.
  input.addEventListener('touchstart', event => event.preventDefault(), {passive: false});
  input.onpointerdown = event => {
    if (input.disabled || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    input.focus({preventScroll: true});
    input.setPointerCapture(event.pointerId);
    const rect = input.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      x: event.clientX - rect.left,
      left: rect.left,
      wide: wide.matches,
      layout: waveLayout(rect.width, input.valueAsNumber / input.max, wide.matches)
    };
    if (drag.wide) move(event);
  };
  function move(event) {
    if (drag?.id !== event.pointerId) return;
    const delta = event.clientX - drag.left - drag.x;
    if (!drag.wide && !drag.moved && Math.abs(delta) < 3) return;
    drag.moved = true;
    input.value = seekFraction(drag.layout, event.clientX - drag.left, drag.wide ? undefined : drag.x) * input.max;
    preview();
  }
  input.onpointermove = move;
  input.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    if (!drag.moved) {
      input.value = seekFraction(drag.layout, event.clientX - drag.left) * input.max;
      preview();
    }
    drag = undefined;
    commit();
  };
  input.onlostpointercapture = () => {
    if (drag) input.onpointercancel();
    drag = undefined;
  };
  return {
    load(request) {
      if (drag) input.onpointercancel();
      drag = undefined;
      peaks = undefined;
      this.request = request;
      request?.then(result => {
        if (this.request !== request) return;
        peaks = result.peaks;
        refresh();
      }).catch(() => {}); // Keep the flat seek track when analysis is unavailable.
    },
    update(playing, buffered) {
      cancelAnimationFrame(frame);
      if (buffered) bufferedEnd = parseFloat(buffered);
      refresh();
      if (playing) frame = requestAnimationFrame(animate);
    }
  };
}
