// Run with node --test tests/ambience.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {ambience} from '../client/ambience.js';

test('ambience commits only decoded, current artwork and serializes fades', async () => {
  const jobs = [], fades = [], layers = [];
  const motion = {matches: false};
  globalThis.matchMedia = () => motion;
  globalThis.document = {createElement: () => ({
    isConnected: true,
    closest: () => ({}),
    setAttribute() {},
    append(child) { if (child instanceof Image) layers.push(child); },
    get firstChild() { return layers[0]; }
  })};
  globalThis.Image = class {
    decoded = Promise.withResolvers();
    decode() { return this.decoded.promise; }
    remove() { layers.splice(layers.indexOf(this), 1); }
    animate(frames, options) {
      assert.deepEqual(frames, [{opacity: 0}, {opacity: 1}]);
      assert.equal(options.duration, 1200);
      const fade = Promise.withResolvers();
      fades.push(fade);
      return {finished: fade.promise};
    }
    constructor() { images.push(this); }
  };
  const images = [];
  globalThis.Worker = class {
    postMessage({id, jpeg}) {
      jobs.push({jpeg, finish: () => this.onmessage({data: {id, blob: new Blob([jpeg])}})});
    }
  };
  globalThis.window = {Worker, OffscreenCanvas: class {}};
  const bg = ambience(async id => ({jpeg: id === 'missing' ? undefined : id[0]}));
  const first = bg.update('A1');
  await settle();
  jobs[0].finish();
  await settle();
  assert.equal(layers.length, 0);
  images[0].decoded.resolve();
  await settle();
  fades[0].resolve();
  await first;
  await bg.update('A2');
  await bg.update('missing');
  assert.equal(jobs.length, 1);

  const slow = bg.update('B');
  await settle();
  const next = bg.update('C');
  await settle();
  assert.deepEqual(layers, [images[0]]);
  jobs[2].finish();
  jobs[1].finish();
  await slow;
  await settle();
  assert.equal(images.length, 2);
  images[1].decoded.resolve();
  await settle();
  assert.deepEqual(layers, images);

  const back = bg.update('A3');
  await settle();
  images[2].decoded.resolve();
  await settle();
  assert.equal(layers.length, 2);
  fades[1].resolve();
  await next;
  await settle();
  assert.deepEqual(layers, images.slice(1));
  fades[2].resolve();
  await back;
  assert.deepEqual(layers, [images[2]]);

  motion.matches = true;
  const cached = bg.update('B');
  await settle();
  images[3].decoded.resolve();
  await cached;
  assert.equal(jobs.length, 3);
  assert.equal(fades.length, 3);
  assert.deepEqual(layers, [images[3]]);
});
