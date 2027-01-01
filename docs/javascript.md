# Browser API

Use the included [ES module](../client/plastictree.js) or a raw WebSocket. No bundler or package installation is required. Serve your HTML and scripts from `client/` or `clientDir`. Use an external module, e.g. `<script type="module" src="/main.js"></script>`; the server's content security policy blocks inline scripts. Keep `plastictree.js` in your web root if you use the helper.

## Connect

```js
import { PlasticTree } from '/plastictree.js';
const player = new PlasticTree();
const call = (cmd, value) => player.request(cmd, value);

player.addEventListener('auth', () => {
  const token = prompt('Server token');
  if (token) player.login(token);
});
player.addEventListener('ready', async ({ detail: { library, state } }) => {
  console.log('Connected:', library.tracks.length, state.status);
  console.log(await call('capabilities'));
  // Subscribe again on every reconnect.
  await call('meters', true);
});
player.addEventListener('disconnect', () => console.log('Reconnecting'));
player.addEventListener('error', e => console.error(e.detail.message));
```

The constructor also accepts a token from your login flow. Tokens stay in memory. The helper reconnects and rejects outstanding requests on disconnect. `player.close()` stops reconnecting. Don't resend mutations automatically: the daemon may already have applied them. `ready` means the initial snapshots arrived; background indexing may still be running.

After `ready`, `await call(cmd, value)` resolves with the direct reply, or rejects on a command error, disconnect or 65-second timeout. The examples in [playback](playback.md) and [library](library.md) use this `call` function. Mutations generally resolve to `{type:"ok",requestId}`. Playback loading and FFmpeg errors can still arrive later as events.

## WebSocket protocol

Connect to `/ws` using `ws:` or `wss:` matching the page. The server checks browser Origin against Host. For a loopback reverse proxy, see [Tailscale Serve](server.md#tailscale-serve). Send one UTF-8 JSON text object per frame/message, up to 256 KiB. Player times are integer milliseconds; timestamps are Unix milliseconds unless noted.

```js
const url = new URL('/ws', location.href);
url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
const socket = new WebSocket(url);
socket.onmessage = ({data}) => {
  if (typeof data !== 'string') return; // Binary PCM only when this socket is the output.
  const event = JSON.parse(data);
  if (event.type === 'auth') {
    socket.send(JSON.stringify({cmd:'auth', value:prompt('Token')}));
  } else if (event.type === 'state' && event.requestId === undefined) {
    console.log(event.position);
  }
};
// After the initial state:
// socket.send(JSON.stringify({cmd:'search', value:{text:'piano'}, requestId:1}));
```

- When authentication is required, `{"type":"auth"}` comes first. Answer within 30 seconds; a wrong token closes the socket.
- Requests use `{cmd, value?, requestId?}`. Use a different string or number ID for each concurrent request. Direct replies, including `{type:"error",message,requestId}`, echo that ID only to the sender. Asynchronous jobs can finish out of order. Without IDs, mutations return no acknowledgement and queries still return data.
- A broadcast has no `requestId`, even when a command triggered it. It can arrive **before** the acknowledgement. The helper delivers broadcasts via `addEventListener(type, e => e.detail)` and direct replies via promises.
- `capabilities` returns `version` (2), `maxQueue`, `maxMessage` in bytes, and flags `pitchCompensation`, `meters`, `browserAudio`, `wholeTrack`, `remember`. All connected controllers share playback and collection data.

## Broadcasts

| Type | Behavior |
| --- | --- |
| `library`, `queue`, `track`, `state`, `output` | Initial snapshots in this order, then updates. The helper keeps the latest of each in `player.snapshots`. Request any by name to read it directly. `output` arrives just after `ready`. |
| `flush` | Discard scheduled audio after a seek or track change. Only sent to the listening socket. |
| `scan` | `running`, `count`. An unchanged rescan ends without another `library` event. |
| `devices` | Updated `names` when the OS reports an output-device change. |
| `collectionChanged` | `section`: `profile`, `playlists` or `history`; `id` when applicable. Requery affected views. |
| `meters` | Only on sockets that opted in. See [playback](playback.md). |
| `error` | Server-side playback error with `message`. Render server text with `textContent`. |

Example: associate async artwork with the correct track even during rapid skips:

```js
player.addEventListener('track', async ({detail: track}) => {
  const img = document.querySelector('#cover');
  img.hidden = true;
  if (!track.art) return;
  const art = await call('art');
  if (player.snapshots.track.id === art.id && art.jpeg) {
    img.src = `data:image/jpeg;base64,${art.jpeg}`;
    img.hidden = false;
  }
});
```

## Browser audio

`await call('output')` returns `{type:'output', target:'server'|'browser', here:boolean}`. `here` is true only for the socket receiving audio. Changing output broadcasts a personalized `output` event to each controller. Selecting `browser` transfers playback to that connection and silences the server hardware. Selecting `server` sends playback back without a pause. Disconnecting the listening socket pauses the player and returns to server mode.

For your own client, copy [audio.js](../client/audio.js) alongside `plastictree.js`. Unlock Web Audio from a click before requesting the stream. Pass a command sender to enable whole-track buffering; `new BrowserAudio()` alone retains live PCM playback.

```js
import { BrowserAudio } from '/audio.js';
const audio = new BrowserAudio(
  (cmd, value) => call(cmd, value).catch(console.error),
  status => console.log(status) // Loading…, Local or Live
);
player.addEventListener('state', ({detail}) => audio.update(detail));
player.addEventListener('output', ({detail}) => {
  if (detail.here) audio.listen(detail.fileKey);
  else audio.close();
});
player.addEventListener('pcm', ({detail}) => audio.enqueue(detail));
player.addEventListener('flush', () => audio.flush());
player.addEventListener('disconnect', () => audio.close());
document.querySelector('#browser').onclick = async () => {
  await audio.unlock();
  await call('output', 'browser');
};
document.querySelector('#server').onclick = () => call('output', 'server');
// Apply a local seek immediately; the daemon still synchronizes every controller.
function seek(ms) {
  audio.preview('seek', ms);
  return call('seek', ms);
}
```

### Whole-track handoff

The app registers each browser with `identify` carrying `{name,enabled}`. The `output.devices` array lists connected browsers with session IDs, names and `active`, `here` and `enabled` flags. Send `handoff` with a device ID to ask that browser to prepare playback. Only the selected socket receives `prepare` with the current track ID and a temporary bearer ticket for that file. It replies with `prepared` carrying `{ticket,ready}`. Cancellation, a superseding transfer or a 15-second timeout invalidates the ticket. The built-in client switches to the streaming fallback after eight seconds of preparation.

On reconnect, `resumeOutput` accepts `{key,id,position,playing}` from the former listener and returns `accepted`. The previous key cannot reclaim an output after a different route takes over.

The listening socket alone receives `output.fileKey`. Keep it in memory. While live PCM starts, the helper fetches `GET /audio/<current-track-id>` with `Authorization: Bearer <fileKey>`. The response is the entire original file, transferred as fast as the connection allows. Only the current ID is authorized. Switching output revokes the key. Never include it in a URL or logs.

After the native audio element starts playing the downloaded Blob, `buffered` with the track ID stops PCM for that track. `buffered` with `null` resumes PCM. Track changes, alternate audio streams and output changes reset the handoff. The helper revokes the Blob URL on track or output change. `state` and `flush` events continue to drive playback, seeking, rate, gain and remote controls. A complete, playable file can continue through a control connection outage.

### Rolling buffer

Copy `ahead.js` alongside `audio.js`. With `capabilities.readAhead`, the listener can use the same bearer key for `GET /audio/<id>/<audioTrack>/<start-ms>/opus` (Ogg Opus) or `/pcm` (48 kHz stereo signed 16-bit little-endian). Each response covers up to ten seconds of the selected stream. Starts must be inside the track and at most 70 seconds ahead. The helper schedules about a minute on the Web Audio clock and uses `buffered` to switch real-time PCM off and back on.

### Live fallback

The `pcm` event is an `ArrayBuffer` from a binary WebSocket message. With raw WebSockets set `socket.binaryType = 'arraybuffer'`. JSON messages remain text. Each audio message starts with an 8-byte little-endian header: byte 0 is the crossfade lane (0 or 1), byte 1 the channel count, bytes 2–3 the unsigned gain divided by 65535, and bytes 4–7 the unsigned sample rate in Hz. The payload is signed 16-bit little-endian interleaved PCM, normally 48 kHz stereo. Schedule lanes independently, multiply by the supplied gain, and apply `state.muted` and `state.rate`. The gain already accounts for volume, ReplayGain and crossfade. Web Audio playback rate changes also affect pitch.
