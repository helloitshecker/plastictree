import test from 'node:test';
import assert from 'node:assert/strict';
import {surface} from '../client/gpu.js';

test('unsupported WebGL2 leaves the native path available', () => {
  globalThis.document = {createElement: () => ({getContext: () => null})};
  assert.equal(surface(128), undefined);
});

test('persistent textures, bounded eviction, hidden frames and context recovery', () => {
  let uploads = 0, draws = 0, programs = 0, lost = 0, restored = 0;
  const deleted = [];
  const gl = new Proxy({
    createProgram() { programs++; return {}; },
    getProgramParameter: () => true,
    createTexture: () => ({}),
    texImage2D() { uploads++; },
    deleteTexture(texture) { deleted.push(texture); },
    drawArrays() { draws++; }
  }, {get: (obj, key) => obj[key] ?? (() => {})});
  const canvas = new EventTarget();
  canvas.getContext = type => type === 'webgl2' && gl;
  globalThis.document = {createElement: () => canvas};
  const gpu = surface(128, () => lost++, () => restored++);
  const image = {width: 128, height: 128};
  const current = gpu.upload('a', image);
  assert.equal(gpu.upload('a', image), current);
  const next = gpu.upload('b', image);
  for (let i = 0; i < 120; i++) gpu.draw(next, current, i / 120);
  assert.equal(uploads, 2);
  assert.equal(programs, 1);
  assert.equal(draws, 120);
  gpu.upload('c', image);
  gpu.upload('d', image, current);
  assert.deepEqual(deleted, [next.texture]);
  assert.ok(gpu.has('a'));
  document.hidden = true;
  assert.equal(gpu.draw(current), false);
  assert.equal(draws, 120);
  document.hidden = false;
  assert.equal(canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true})), false);
  assert.equal(lost, 1);
  assert.equal(gpu.has('a'), false);
  assert.equal(gpu.draw(current), false);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(restored, 1);
  assert.equal(programs, 2);
  assert.ok(gpu.draw(gpu.upload('a', image)));
  assert.equal(uploads, 5);
});
