import {artwork, state, on} from './ui.js';

const root = document.documentElement;
const worker = new Worker(new URL('./theme-worker.js', import.meta.url), {type: 'module'});
const cache = new Map();
let lastId;
let registered = false;

function apply({id, palette, hue}) {
  if (id !== state().id) return;
  if (!registered && CSS.registerProperty) {
    const style = getComputedStyle(root);
    const names = Object.keys(palette).map(key => `--${key}`);
    for (const name of names) {
      CSS.registerProperty({name, syntax: '<color>', inherits: true, initialValue: style.getPropertyValue(name).trim()});
    }
    root.style.transitionProperty = names.join(',');
    registered = true;
  }
  for (const [key, value] of Object.entries(palette)) root.style.setProperty(`--${key}`, value);
  root.style.setProperty('--sky-turn', `${hue - 300}deg`);
  document.querySelector('meta[name=theme-color]').content = palette.surface;
  document.dispatchEvent(new Event('themechange'));
}

worker.onmessage = ({data}) => {
  if (cache.size >= 80) cache.delete(cache.keys().next().value);
  cache.set(data.id, data);
  apply(data);
};

on('state', async ({id}) => {
  if (id === lastId) return;
  lastId = id;
  if (!id) return;
  if (cache.has(id)) return apply(cache.get(id));
  const {jpeg} = await artwork(id);
  if (id !== state().id) return;
  const hash = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) | 0, 0);
  const message = {id, hue: Math.abs(hash) % 360};
  if (jpeg) {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${jpeg}`;
    await image.decode().catch(() => {});
    if (id !== state().id) return;
    if (image.naturalWidth) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 48;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0, 48, 48);
      message.pixels = context.getImageData(0, 0, 48, 48).data;
    }
  }
  worker.postMessage(message);
});
