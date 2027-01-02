import {PlasticTree} from './plastictree.js';

export const player = new PlasticTree();
export const call = (cmd, value) => player.request(cmd, value);
export const $ = (selector) => document.querySelector(selector);
export const on = (type, fn) => player.addEventListener(type, ({detail}) => run(fn, detail));
export const state = () => player.snapshots.state || {};
export const catalog = new Map();
export const song = (id) => catalog.get(id) || {id, title: 'Unavailable track'};
export const artist = (item) => item.artist || item.albumartist || item.album_artist || 'Unknown artist';
export const time = (ms) => {
  const seconds = Math.floor((ms || 0) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

let timeout;
export function notify(text) {
  const toast = $('#toast');
  toast.replaceChildren(text);
  toast.showPopover();
  clearTimeout(timeout);
  timeout = setTimeout(() => toast.hidePopover(), 3000);
}

export async function run(fn, ...args) {
  try {
    await fn(...args);
  } catch (error) {
    notify(error.message);
  }
}

export function el(tag, className = '', ...children) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

// Keep a static shape in browsers without SVG path animation.
export function loadingShape() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('loading-shape');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', 'M20 2 Q38 2 38 20 Q38 38 20 38 Q2 38 2 20 Q2 2 20 2Z');
  svg.append(path);
  return svg;
}

export function loading(label) {
  const status = el('span', 'loading-status', loadingShape(), label);
  status.setAttribute('role', 'status');
  return status;
}

// Don't flash a loader for cache hits. Each request owns its indicator so a
// stale response cannot dismiss a newer request's progress.
export async function whileLoading(target, promise, label, current) {
  let indicator;
  const timer = setTimeout(() => {
    if (!target.isConnected || (current && !current())) return;
    indicator = label ? loading(label) : loadingShape();
    target.append(indicator);
  }, 180);
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    indicator?.remove();
  }
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', `icons/material.svg#${name}`);
  svg.append(use);
  return svg;
}

export function button(label, symbol, fn, style = '') {
  const b = el('button', style);
  b.type = 'button';
  if (symbol) b.append(icon(symbol));
  if (symbol === 'delete') b.classList.add('destructive');
  if (style.split(' ').includes('round')) {
    b.title = label;
    b.setAttribute('aria-label', label);
  } else b.append(label);
  b.onclick = () => run(fn);
  return b;
}
export const action = (label, symbol, fn) => button(label, symbol, fn, 'round');
export const row = (...children) => el('div', 'row', ...children);
export const info = (title, sub) => el('span', 'info', el('span', '', title), el('small', '', sub));

export function field(label, value = '', type = 'text') {
  const input = el('input');
  input.type = type;
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  input.value = value;
  return input;
}

let choiceId = 0;
export function choice(label, values, selected, change) {
  const entries = Object.entries(values);
  const trigger = button('', '', open, 'choice');
  const caption = el('span');
  trigger.append(caption, icon('expand_more'));
  trigger.setAttribute('aria-label', label);
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  function display(value) {
    trigger.value = value;
    caption.textContent = values[value] ?? value;
    trigger.title = `${label}: ${caption.textContent}`;
  }
  display(String(selected ?? ''));

  function open() {
    const existing = document.getElementById(trigger.getAttribute('aria-controls'));
    if (existing?.matches(':popover-open')) return existing.hidePopover();
    const menu = el('div', 'choice-menu');
    menu.id = `choices-${++choiceId}`;
    menu.popover = 'auto';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', label);
    const options = entries.map(([value, text]) => {
      const chosen = trigger.value === value;
      const option = button(text, chosen ? 'check' : '', async () => {
        dismiss();
        if (chosen) return;
        const previous = trigger.value;
        display(value);
        try {
          await change(value);
        } catch (error) {
          display(previous);
          throw error;
        }
      });
      option.tabIndex = -1;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', chosen);
      return option;
    });
    menu.append(...options);
    // Keep the popup inside the active dialog's focus scope, above its scroll clip.
    trigger.parentElement.append(menu);
    trigger.setAttribute('aria-controls', menu.id);
    trigger.setAttribute('aria-expanded', 'true');
    function dismiss() {
      menu.hidePopover();
      trigger.focus({preventScroll: true});
    }
    function position() {
      const rect = trigger.getBoundingClientRect();
      const below = innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      menu.style.minWidth = `${Math.max(168, rect.width)}px`;
      menu.style.maxHeight = `${Math.min(368, Math.max(above, below))}px`;
      const up = menu.offsetHeight > below && above > below;
      menu.style.top = `${up ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6}px`;
      menu.style.left = `${Math.max(8, Math.min(rect.right, innerWidth - 8) - menu.offsetWidth)}px`;
    }
    const parent = trigger.closest('.settings-scroll, dialog, main');
    const cleanup = new AbortController();
    const {signal} = cleanup;
    menu.addEventListener('beforetoggle', event => {
      if (event.newState !== 'closed') return;
      cleanup.abort();
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      queueMicrotask(() => menu.remove());
    });
    window.addEventListener('resize', position, {signal});
    parent.addEventListener('scroll', position, {signal});
    menu.onkeydown = event => {
      const index = options.indexOf(document.activeElement);
      const keys = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: options.length - 1};
      if (event.key === 'Tab') return dismiss();
      if (event.key === 'Escape') {
        event.preventDefault();
        return dismiss();
      }
      if (Object.hasOwn(keys, event.key)) {
        event.preventDefault();
        options[(keys[event.key] + options.length) % options.length].focus();
      }
    };
    menu.showPopover({source: trigger});
    position();
    (menu.querySelector('[aria-selected=true]') || options[0])?.focus();
  }
  trigger.onkeydown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
    }
  };
  return trigger;
}

export const sheet = $('#sheet');
export const close = () => sheet.close();
export function actionPanel(title, ...children) {
  const body = panel(title, ...children);
  body.classList.add('tiles');
  return body;
}
export function panel(title, ...children) {
  const body = el('div', 'panel', ...children);
  sheet.replaceChildren(row(el('h2', '', title), action('Close', 'close', close)), body);
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
  return body;
}
sheet.onclick = (event) => {
  if (event.target === sheet) {
    const r = sheet.getBoundingClientRect();
    if (
      event.clientX < r.left ||
      event.clientX > r.right ||
      event.clientY < r.top ||
      event.clientY > r.bottom
    )
      close();
  }
};
export function confirmAction(label, fn) {
  panel(
    label + '?',
    row(
      button('Cancel', '', close),
      button(
        label,
        '',
        async () => {
          await fn();
          close();
        },
        'primary'
      )
    )
  );
}

// Only request visible covers. Share in-flight requests and leave analysis slots for lyrics etc.
const covers = new Map();
export function artwork(id, size = 256) {
  const key = `${size}:${id}`;
  if (!covers.has(key)) {
    if (covers.size >= 128) covers.delete(covers.keys().next().value);
    covers.set(key, call('art', {id, size}).catch(() => {
      covers.delete(key);
      return {};
    }));
  }
  return covers.get(key);
}
const waiting = new Map();
let active = 0;
const observer = new IntersectionObserver(
  (entries) => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting) waiting.set(target, target.dataset.id);
      else waiting.delete(target);
    }
    pump();
  },
  {rootMargin: '180px'}
);

async function coverSource(target, id, size) {
  const name = target.dataset.artist;
  if (name) {
    const {image} = await call('online', {kind: 'portrait', name}).catch(() => ({}));
    if (image) return image;
    if (!target.isConnected) return;
  }
  const {jpeg} = await artwork(id, size);
  if (jpeg) return 'data:image/jpeg;base64,' + jpeg;
}

function pump() {
  while (waiting.size && active < 4) {
    const [target, id] = waiting.entries().next().value;
    waiting.delete(target);
    observer.unobserve(target);
    if (!target.isConnected) continue;
    const size = Number(target.dataset.size);
    active++;
    whileLoading(target, coverSource(target, id, size))
      .then(src => {
        if (src && target.isConnected) {
          const img = el('img');
          img.alt = '';
          img.src = src;
          target.querySelector('svg')?.replaceWith(img);
        }
      })
      .finally(() => {
        active--;
        pump();
      });
  }
}

export function cover(id, size = 256) {
  const node = el('span', 'cover', icon('music_note'));
  if (id) {
    const hash = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) | 0, 0);
    node.style.setProperty('--h', Math.abs(hash) % 360);
    node.dataset.id = id;
    node.dataset.size = size;
    observer.observe(node);
  }
  return node;
}
