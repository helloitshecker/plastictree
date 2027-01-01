# Playback, audio and queue

Use `call` from [javascript.md](javascript.md). All clients and desktop controls operate on **one** daemon. Track IDs come from [the catalog](library.md).

## Transport

| Command | Value and effect |
| --- | --- |
| `state` | No value. Read current snapshot. |
| `select` | String track ID. Play from the beginning. Keeps the upcoming queue. |
| `play`, `pause`, `toggle`, `stop` | No value. Stop resets position and cancels A–B. |
| `previous`, `next` | No value. Next consumes queued tracks first. Previous can undo queued advances, placing the current track back at the front. Manual library navigation wraps. |
| `seek`, `seekBy` | Absolute or relative integer milliseconds, clamped to the track. Check `seekable`. |
| `chapter` | Zero-based index in `track.chapters`; wait for FFprobe metadata. |
| `loop` | `{start,end}` in ms; seeks to start, repeats a range at least 250 ms long. Pass `null` to clear. Selection and stop clear the range. |
| `sleep` | Integer **seconds** 1–86400 until pause, `"end"` to stop at natural track end, or `0` to cancel. A new timer replaces the old one. |
| `repeat` | `"off"`, `"one"`, `"all"` (wrap library). Manual skips bypass repeat-one. |
| `shuffle` | Boolean. Uses a shuffled bag of library IDs and a recent back stack. Explicit queue entries play first. |

```js
await call('seekBy', -10000);
await call('loop', {start: 12000, end: 22500});
await call('loop', null);
await call('sleep', 30 * 60);
```

The `state` event includes `id`, `index` (-1 for empty), `playing`, `status` (`Playing`, `Paused`, `Stopped`), `position`, `duration`, `seekable`, `shuffle`, `repeat`, `stopAfterQueue`, `autoQueue`, `loopStart`/`loopEnd` (-1 when disabled), `sleepAtEnd`, `sleepDeadline` (Unix ms or 0) and the audio fields below. It is broadcast on changes and at `progressMs` intervals while playing. Progress can temporarily be zero during loading.

```js
const slider = document.querySelector('input[type=range]');
let dragging = false;
player.addEventListener('state', ({detail: s}) => {
  if (dragging) return;
  slider.disabled = !s.seekable || !s.duration;
  slider.max = s.duration || 1;
  slider.value = s.position;
});
slider.oninput = () => { dragging = true; };
slider.onpointercancel = () => { dragging = false; };
slider.onchange = async () => {
  try { await call('seek', slider.valueAsNumber); }
  finally { dragging = false; }
};
```

## Audio

| Command | Value and effect |
| --- | --- |
| `output` | `"server"` or `"browser"` moves audio to the server or calling WebSocket. Omit the value to query. `state.output` is the shared destination. See [browser streaming](javascript.md#browser-audio). |
| `volume` | Number 0–1; `state.volume` is the chosen gain. `effectiveVolume` includes ReplayGain and fade level before mute. |
| `mute` | Boolean, reflected in `state.muted`. |
| `devices` | Returns `{type:"devices",names:[...]}`. |
| `device` | Exact server output name or `""` for system default. Server playback follows changes to the system default. A named output overrides this until it disappears or playback returns from a browser. Browser audio uses the browser's audio device. |
| `rate` | Playback speed multiplier 0.5–2. |
| `pitchCompensation` | Boolean. Only available with Qt 6.10+; check `capabilities.pitchCompensation` and the resulting state. |
| `audioTrack` | Zero-based audio stream selection. `state.audioTracks` is the count, `state.audioTrack` is the selected index. |
| `normalization` | `"off"`, `"track"` or `"album"`. Reads existing ReplayGain dB tags, falls back from album to track to unity and caps output at 1. |
| `crossfade` | Integer 0–12000 ms. Zero disables. Overlaps two decoders on automatic transitions. `state.fading` is true during overlap; the incoming track owns the controls. |
| `meters` | Boolean subscription on this socket only. Re-enable after reconnecting. |

Crossfade uses media time. It skips short tracks (duration ≤ twice the fade), repeat-one, A–B loops, end-of-track sleep and tracks with no successor. Manual skips are immediate. Pause, seek and stop end an active overlap. `state` uses the command names for `device`, `rate`, `pitchCompensation`, `normalization`, and `crossfade`.

```js
const {names} = await call('devices');
await call('device', names[0] ?? '');
await call('normalization', 'album');
await call('crossfade', 3500);
player.addEventListener('meters', ({detail: {peaks, rms, samples}}) => {
  // Linear per-channel peak and RMS values, plus up to 128 first-channel samples.
  document.querySelector('meter').value = peaks[0] ?? 0;
});
await call('meters', true);
```

Meter frames are decoded audio before device volume, up to about 20 updates/sec. They are intended for reactive visualizations. For the full timeline see `waveform` in [library.md](library.md).

## Upcoming queue

`queue` returns `{type:"queue",ids:[...],autoQueue:false,autoIds:[]}` and is broadcast on every edit. IDs may repeat. Indices are zero-based in the latest `ids` snapshot, excluding the current track. Capacity: 2000 tracks. Invalid batches fail before modifying the queue.

| Command | Value |
| --- | --- |
| `enqueue`, `playNext` | ID or array of IDs. Append or prepend, retaining input order. |
| `queueReplace` | Array replacing pending tracks without changing the current track. |
| `queueMove` | `{from,to}`; `to` is the final index. |
| `remove`, `jump` | Queue index. Remove one, or consume through the index and play it. |
| `clear`, `queueShuffle` | No value. Empty or randomly permute pending entries. |
| `playList` | Nonempty ID array. Start first, replace queue with the rest, enable `stopAfterQueue` unless Auto Queue is active. For saved playlists use `playPlaylist`. |
| `autoQueue` | Boolean. Continue after manual entries with a personalized mix. Turning this on disables `stopAfterQueue`. |
| `stopAfterQueue` | Boolean. When true, turn off Auto Queue and stop instead of continuing into the library when the queue runs out. This setting persists; set it back to false to resume library playback. |

```js
const {items} = await call('search', {album: 'Example', sort: 'tracknumber'});
if (items.length) await call('playList', items.map(track => track.id));
const {ids} = await call('queue');
if (ids.length > 1) await call('queueMove', {from: ids.length - 1, to: 0});
```

Enable **Auto Queue** on the Queue page to keep up to five suggestions in `autoIds`. These follow your manual queue and stay separate from edits, saved playlists and the 2,000-track limit. The server alternates two discovery picks with one frequent listen using play counts, avoids recent repeats, and favors changes of artist. With no listening history it starts from random picks. The preference follows session persistence. Suggestions are regenerated on restart.

At natural end the server checks end-of-track sleep, A–B, repeat-one, queued tracks, Auto Queue, stop-after-queue, then shuffle or library order. `repeat: "all"` wraps library order, not a consumed queue. See [playlists](library.md) to retain a reusable list.

## Desktop

Linux uses `org.mpris.MediaPlayer2.plastictree` at `/org/mpris/MediaPlayer2`. Desktop clients can read metadata, transport status, rate, position and volume, change loop/shuffle, play, pause, stop, skip, seek, set position or open a local URI already in the library. MPRIS times are microseconds. Windows uses System Media Transport Controls for transport, timeline, seek, shuffle, repeat, rate and now-playing metadata. Both use the same player as JavaScript.
