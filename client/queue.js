import {action, artist, button, call, el, info, on, player, row, run, song} from './ui.js';
import {playerGestures, queueSlide} from './mobile.js';

let pending;
async function move(snapshot, from, to) {
  if (pending || from === to) return;
  if (snapshot !== player.snapshots.queue) throw new Error('Queue changed. Try again.');
  pending = {from, to};
  try {
    await call('queueMove', {from, to, expected: snapshot.ids});
  } finally {
    pending = undefined;
  }
}

export function grip(snapshot, index) {
  const handle = action('Reorder ' + song(snapshot.ids[index]).title + ' with arrow keys', 'drag_handle', () => {});
  handle.classList.add('queue-grip');
  handle.onkeydown = event => {
    const to = index + (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0);
    if (to === index) return;
    event.preventDefault();
    if (to >= 0 && to < snapshot.ids.length) run(move, snapshot, index, to);
  };
  handle.onpointerdown = event => {
    if (pending || drag || !event.isPrimary || event.button || snapshot !== player.snapshots.queue) return;
    const item = handle.parentElement;
    const rows = item.parentElement.children;
    const scroller = item.closest('.queue-scroll, main');
    const {top, bottom} = scroller.getBoundingClientRect();
    const pitch = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : item.offsetHeight;
    drag = {handle, item, rows, scroller, top, bottom, pitch, snapshot, index, to: index,
      pointer: event.pointerId, start: event.clientY, y: event.clientY, offset: scroller.scrollTop, scroll: scroller.scrollTop,
      limit: scroller.scrollHeight - scroller.clientHeight};
    handle.setPointerCapture(event.pointerId);
    item.classList.add('lifted');
  };
  handle.onpointermove = event => {
    if (drag?.pointer !== event.pointerId) return;
    drag.y = event.clientY;
    if (!drag.frame) drag.frame = requestAnimationFrame(position);
  };
  handle.onpointerup = event => {
    if (drag?.pointer !== event.pointerId) return;
    drag.y = event.clientY;
    cancelAnimationFrame(drag.frame);
    position(event.timeStamp);
    finish(true);
  };
  handle.onlostpointercapture = handle.onpointercancel = event => {
    if (drag?.pointer === event.pointerId) finish(false);
  };
  return handle;
}

// Only crossed rows change transforms. Continue sampling a stationary pointer
// at an edge until the scroll range is exhausted.
let drag;
function position(now) {
  const d = drag;
  d.frame = 0;
  if (!d.item.isConnected || document.hidden) return finish(false);
  const speed = Math.max(-1, Math.min(1,
    Math.min(0, (d.y - d.top - 56) / 56) || Math.max(0, (d.y - d.bottom + 56) / 56)));
  const before = d.scroll;
  const next = Math.min(d.limit, Math.max(0, before + speed * Math.min(32, now - (d.last ?? now - 16))));
  d.last = now;
  if (next !== before) {
    d.scroll = next;
    d.scroller.scrollTo({top: next, behavior: 'instant'});
    d.frame = requestAnimationFrame(position);
  }
  const delta = d.y - d.start + next - d.offset;
  d.item.style.translate = '0 ' + delta + 'px';
  const target = Math.max(0, Math.min(d.rows.length - 1, d.index + Math.round(delta / d.pitch)));
  if (target === d.to) return;
  for (let i = Math.min(target, d.to); i <= Math.max(target, d.to); i++) {
    if (i === d.index) continue;
    const shift = i < d.index && i >= target ? 1 : i > d.index && i <= target ? -1 : 0;
    d.rows[i].style.translate = shift ? '0 ' + shift * d.pitch + 'px' : '';
  }
  d.to = target;
}
function finish(commit) {
  if (!drag) return;
  const d = drag;
  drag = undefined;
  cancelAnimationFrame(d.frame);
  if (d.handle.hasPointerCapture(d.pointer)) d.handle.releasePointerCapture(d.pointer);
  d.item.classList.remove('lifted');
  for (let i = Math.min(d.index, d.to); i <= Math.max(d.index, d.to); i++)
    d.rows[i]?.style.removeProperty('translate');
  if (commit) run(move, d.snapshot, d.index, d.to);
}
for (const type of ['blur', 'resize', 'pagehide']) window.addEventListener(type, () => finish(false));
document.addEventListener('visibilitychange', () => finish(false));
document.addEventListener('keydown', event => {
  if (drag && event.key === 'Escape') {
    event.preventDefault();
    finish(false);
  }
});
// Capture loss is retargeted to the document if a refresh removes a handle.
document.addEventListener('lostpointercapture', event => {
  if (drag?.pointer === event.pointerId && !drag.item.isConnected) finish(false);
});
on('queue', () => finish(false));

export function playbackQueue(dialog, current, hydrate) {
  const wide = matchMedia('(min-width: 960px)');
  const mobile = () => !wide.matches;
  const dismiss = () => mobile() ? queueSlide(node, true) : hide();
  const back = action('Close queue', 'keyboard_arrow_down', dismiss);
  const playing = el('div', 'queue-current');
  const scroll = el('div', 'queue-scroll');
  const node = el('section', 'queue-panel', row(el('h2', '', 'Queue'), back), playing, scroll);
  node.setAttribute('aria-label', 'Playback queue');
  node.hidden = true;
  let previous, active, depth = 80;
  const api = {node, scroll, mobile, show, hide, layout};
  function layout() {
    const expanded = dialog.querySelector('.expanded');
    const blocked = !node.hidden && mobile();
    dialog.firstElementChild.inert = blocked;
    for (const child of expanded.children) if (child !== node) child.inert = blocked;
  }
  playerGestures(node, 'dismiss', null, null, api);
  function show(dragging = false) {
    if (!node.hidden) return;
    previous = document.activeElement;
    node.hidden = false;
    layout();
    // Keep initial contact cheap. Only the heading is exposed at the leading edge.
    if (dragging) {
      heading();
      requestAnimationFrame(() => { if (!node.hidden && !scroll.childElementCount) render(); });
    } else render();
    if (!dragging && mobile()) queueSlide(node, false);
    back.focus({preventScroll: true});
    node.dispatchEvent(new Event('viewchange'));
  }
  function hide() {
    if (node.hidden) return;
    finish(false);
    node.hidden = true;
    node.dispatchEvent(new Event('reset-slide'));
    layout();
    node.dispatchEvent(new Event('viewchange'));
    scroll.replaceChildren();
    scroll.classList.remove('scrolled');
    depth = 80;
    if (dialog.open) previous?.focus({preventScroll: true});
    previous = undefined;
  }
  function heading() {
    const item = current();
    active = item.id;
    playing.replaceChildren(el('small', '', 'Now playing'), info(item.title || 'Unknown track', artist(item)));
  }
  function render() {
    if (node.hidden) return;
    heading();
    const snapshot = player.snapshots.queue || {ids: []};
    const {ids, autoIds = []} = snapshot;
    const offset = scroll.childElementCount ? scroll.scrollTop : 0;
    const focused = scroll.contains(document.activeElement);
    const list = el('div', 'queue-list');
    const more = button('Load more', 'expand_more', () => { depth += 80; render(); });
    more.hidden = ids.length <= depth;
    const visible = ids.slice(0, depth);
    function entry(id, index) {
      const item = song(id);
      const auto = index === undefined;
      const track = button(info(item.title, artist(item)), '', () => auto ? call('select', id) : call('jump', index));
      const line = row(track);
      line.dataset.id = id;
      if (!auto) {
        if (index) line.append(action('Move up', 'keyboard_arrow_up', () => run(move, snapshot, index, index - 1)));
        if (index + 1 < ids.length)
          line.append(action('Move down', 'keyboard_arrow_down', () => run(move, snapshot, index, index + 1)));
        line.append(grip(snapshot, index));
      }
      return line;
    }
    visible.forEach((id, i) => list.append(entry(id, i)));
    scroll.replaceChildren(el('h3', '', ids.length ? 'Up next' : 'The queue is empty'), list, more);
    if (autoIds.length) scroll.append(el('h3', '', 'Auto Queue'), ...autoIds.map(id => entry(id)));
    if (offset) scroll.scrollTop = offset;
    if (focused) {
      const target = pending && list.children[pending.to]?.querySelector('.queue-grip');
      (target || back).focus({preventScroll: true});
      target?.scrollIntoView({block: 'nearest', behavior: 'instant'});
    }
    run(hydrate, [...visible, ...autoIds], undefined, scroll, snapshot);
  }
  scroll.onscroll = () => scroll.classList.toggle('scrolled', scroll.scrollTop > 0);
  dialog.addEventListener('cancel', event => {
    if (node.hidden) return;
    event.preventDefault();
    dismiss();
  });
  node.addEventListener('dismiss', hide);
  dialog.addEventListener('close', hide);
  on('queue', render);
  on('state', ({id}) => { if (!node.hidden && id !== active) heading(); });
  on('track', () => { if (!node.hidden) heading(); });
  return api;
}
