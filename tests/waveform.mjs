import test from 'node:test';
import assert from 'node:assert/strict';
import {waveLayout, seekFraction} from '../client/waveform.js';

test('desktop dot follows playback and stays inside the track', () => {
  for (const fraction of [0, 0.25, 1]) {
    const layout = waveLayout(412, fraction, true);
    assert.equal(layout.left, 6);
    assert.equal(layout.cursor, 6 + 400 * fraction);
    assert.equal(seekFraction(layout, layout.cursor), fraction);
  }
});

test('mobile playback moves peaks left under a fixed center cursor', () => {
  const start = waveLayout(300, 0, false);
  const half = waveLayout(300, 0.5, false);
  assert.equal(start.left, 150);
  assert.equal(half.left, -150);
  assert.equal(half.cursor, start.cursor);
  assert.equal(seekFraction(half, 150), 0.5);
  assert.equal(seekFraction(half, 210), 0.6);
  assert.equal(seekFraction(half, 90, 150), 0.6);
  assert.equal(seekFraction(half, 210, 150), 0.4);
});
