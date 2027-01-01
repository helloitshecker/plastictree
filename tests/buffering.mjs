import test from 'node:test';
import assert from 'node:assert/strict';
import {ReadAhead} from '../client/ahead.js';
import {BrowserAudio} from '../client/audio.js';

test('read-ahead only counts scheduled segments and clears on seek', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const context = {
    state: 'running', currentTime: 0,
    createGain: () => ({gain: {}, connect() {}}),
    createBufferSource: () => ({playbackRate: {}, connect() {}, start() {}, stop() {}}),
    decodeAudioData: async () => ({duration: 10})
  };
  const response = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', () => response.promise);
  const ahead = new ReadAhead(context, {}, 'test', () => {}, () => {}, () => {});
  const state = {id: 'a', duration: 90000, position: 15000, rate: 1};
  ahead.update(state);
  t.mock.timers.tick(1000);
  assert.equal(ahead.bufferedUntil, 0);
  response.resolve(new Response('segment'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ahead.bufferedUntil, 25000);
  ahead.update({...state, position: 51000});
  assert.equal(ahead.bufferedUntil, 0);
  ahead.reset();
});

test('live PCM buffer follows playback rate and clears on flush', async () => {
  globalThis.AudioContext = class {
    currentTime = 0;
    state = 'running';
    createGain() { return {gain: {}, connect() {}}; }
    resume() {}
    createBuffer() { return {duration: .1, getChannelData: () => new Float32Array(4800)}; }
    createBufferSource() { return {connect() {}, start() {}, stop() {}, playbackRate: {}}; }
  };
  const audio = new BrowserAudio();
  await audio.unlock();
  audio.update({playing: true, rate: 2});
  const packet = new ArrayBuffer(8 + 4800 * 4);
  const view = new DataView(packet);
  view.setUint8(1, 2);
  view.setUint32(4, 48000, true);
  audio.enqueue(packet);
  assert.equal(audio.bufferedUntil(1000), 1340);
  audio.flush();
  assert.equal(audio.bufferedUntil(1000), 0);
});
