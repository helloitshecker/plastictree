// Run with node --test tests/mobile-connection.mjs (Node 22+).
import test from 'node:test';
import assert from 'node:assert/strict';
import {PlasticTree} from '../client/plastictree.js';

test('mobile wake and stalled connections', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout', 'setInterval']});
  const tick = ms => t.mock.timers.tick(ms);
  const sockets = [];
  class Socket {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 1;
    sent = [];
    constructor() { sockets.push(this); }
    send(data) { this.sent.push(JSON.parse(data)); }
    receive(type) { this.onmessage({data: JSON.stringify({type})}); }
    close() { this.readyState = 2; } // no closing handshake from a dead link
  }
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  globalThis.location = new URL('https://localhost/');
  t.mock.property(globalThis, 'WebSocket', Socket);
  const player = new PlasticTree('test');
  let disconnects = 0;
  player.addEventListener('disconnect', () => disconnects++);
  const connect = ws => {
    ws.receive('auth');
    assert.equal(ws.sent[0].value, 'test');
    ws.receive('state');
    assert.ok(player.ready);
  };
  const first = sockets[0];
  connect(first);
  document.hidden = true;
  for (let i = 0; i < 30; i++) {
    tick(20000);
    const {cmd, requestId} = first.sent.at(-1);
    assert.equal(cmd, 'state');
    first.onmessage({data: JSON.stringify({type: 'state', requestId})});
  }
  assert.equal(disconnects, 0);
  // No JS runs while frozen. On wake the socket still claims to be open.
  t.mock.timers.setTime(Date.now() + 600000);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  const lateMessage = first.onmessage;
  tick(4001);
  assert.equal(disconnects, 1);
  tick(751);
  assert.equal(sockets.length, 2);
  connect(sockets[1]);
  lateMessage({data: JSON.stringify({type: 'state', id: 'stale'})});
  assert.equal(player.snapshots.state.id, undefined);
  sockets[1].onclose();
  window.dispatchEvent(new Event('online'));
  assert.equal(sockets.length, 3);
  connect(sockets[2]);
  tick(2000);
  assert.equal(sockets.length, 3);
  player.useLocal(() => {});
  document.dispatchEvent(new Event('resume'));
  tick(600000);
  assert.equal(sockets.length, 3);
});
