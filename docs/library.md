# Library, playlists and analysis

Examples use `call` from [javascript.md](javascript.md). All IDs are strings. Track IDs are stable for an absolute music path. Renaming or moving a file changes its ID. IDs, rather than arbitrary filesystem paths, are accepted by the playback and analysis APIs.

## Browse and search

`await call('library')` returns `{type:"library",tracks:[{id,title}]}` in playback order. This lightweight list uses filenames without extensions. `scan` reports `{running,count}`; `rescan` starts a background scan unless one is running. Watch `scan` and `library` events. TagLib indexes tags and audio properties and caches them by ID, modification time and file size.

```js
const albums = await call('groups', {by:'album', sort:'count', desc:true, limit:25});
const page = await call('search', {
  text:'piano', minRating:3, sort:'lastPlayed', desc:true, offset:0, limit:50
});
for (const song of page.items) console.log(song.id, song.title, song.artist);
```

`search` and `groups` both return `items`, `total` (before pagination), `offset` and total matched `duration` in ms. Options are combined:

| Key | Meaning |
| --- | --- |
| `text` | All whitespace-separated terms must occur somewhere across title, filename or the fields below. Case insensitive. |
| `artist`, `album`, `albumartist`, `genre`, `date`, `composer`, `folder`, `extension` | Exact case-insensitive string filters; `folder` is the immediate parent name and `extension` has no dot. |
| `minRating`, `favorite`, `unplayed` | Integer 0–5, boolean, boolean. Omit a filter to allow all values. |
| `minDuration`, `maxDuration` | Inclusive bounds in ms. |
| `sort`, `desc` | Field name and boolean. Default: library order, or group name for groups. Track/disc numbers sort numerically. |
| `offset`, `limit` | Zero-based start and page size (default 100, maximum 2000). |
| `by` | For `groups`: any exact-filter field above, default `artist`. |

Track rows have `id`, `title`, `filename`, `folder`, `extension`, `size` (bytes), `modified` (Unix ms) and, when known, `duration` (ms), `bitrate` (kbps), `sampleRate` (Hz), `channels`, the tag fields above, `discnumber`, `tracknumber`, `bpm`, `replaygain_track_gain`, `replaygain_album_gain`, `rating`, `favorite`, `plays`, `listenedMs`, `lastPlayed`. Missing preferences mean false/zero. Groups have `name`, `count`, `duration` and a representative track `id` for artwork. An empty group name means missing tags. Filter by artist as well when different artists share an album name.

## Artwork, metadata, lyrics and waveform

`track` is the current snapshot. It starts with `id`, `title`, `art` and gains FFprobe `format`, `audio` stream objects, `chapters`, and available `artist`, `album`, `album_artist`, `genre`, `date`, `track`. The server broadcasts changes as inspection completes. `art: true` means current artwork is ready. Call `art` **without** a value for that cached JPEG.

For other tracks these calls run independently of playback. Pass a track ID or `{id,...}`. An omitted ID uses the current track. Match the response ID to the intended view; rapid changes can reorder replies. Limit concurrent analysis requests to eight across the daemon, including other clients. Busy requests return an error.

```js
const id = player.snapshots.state.id;
const {format, audio, chapters} = await call('inspect', id);
const {jpeg} = await call('art', {id, size:256});
if (jpeg) document.querySelector('img').src = 'data:image/jpeg;base64,' + jpeg;
const {peaks} = await call('waveform', {id, bins:800});
const {text, lines} = await call('lyrics', id);
player.addEventListener('state', ({detail:s}) => {
  if (s.id !== id) return;
  const active = lines.findLast(line => line.position <= s.position);
  document.querySelector('#lyrics').textContent = lines.length ? active?.text ?? '' : text;
});
```

- `inspect`: `format` including tags, excluding absolute filename, `audio`, `chapters`. FFprobe native strings and units are preserved, e.g. `Number(format.duration)` is seconds. `audio` includes codec and channel information. Use `chapter` to seek.
- `art`: `jpeg` is base64 or `""` for missing artwork. `size`: bounding box 64–1600 px, default `coverSize`. Embedded art takes priority over adjacent `cover.jpg`, `cover.jpeg`, `folder.jpg`, `cover.png`, `folder.png`.
- `waveform`: `peaks` is a linear 0–1 amplitude overview of the first audio stream downmixed to mono at 2 kHz. `bins`: 32–4096, default 512. Requires known duration ≤4 hours. The decoder has a 30-second time budget. Use `state.position / state.duration` as the playhead.
- `lyrics`: reads UTF-8 `Song.ttml`, `Song.lrc`, then `Song.txt` beside `Song.ext`, then embedded lyrics. `text` is the original text; `lines` is an ordered array of `{position,text}` supporting LRC multiple timestamps and offset. TTML is returned in `text` for client-side parsing. Empty `text` means unavailable.

The web app checks local TTML and enhanced LRC word timestamps when you open **Lyrics**. The WebSocket `lyrics` command itself stays local. If word timing is missing, the app tries [Better Lyrics](https://docs.betterlyrics.org/) TTML, then QQ word timing, then [Unison](https://unison.betterlyrics.org/). Unison submissions are checked in rank order for timed words, so a line-only result doesn't hide a more detailed version. Local lyrics remain available during lookup and on failure.

For the current track only, `call('online', {id, kind})` supports `lyrics` (TTML), `qq` (QRC), `unison` (TTML or LRC) and `artwork` (Apple Music motion cover). The daemon sends title, artist, album and duration to the provider and shares a bounded in-memory cache across devices. The client can fall back to a direct provider request. For artwork, use the returned `key` in the `Authorization: Bearer` header of `GET /motion/<id>` to fetch the MP4 from the daemon. Keep it out of URLs and persistent storage. The daemon accepts no client-supplied upstream URLs.

## Favorites, ratings, bookmarks and statistics

```js
const id = player.snapshots.state.id;
await call('favorite', {id, value:true});
await call('rating', {id, value:5});
const profile = await call('profile', id);
const marks = profile.bookmarks ?? [];
marks.push({name:'Solo', position:player.snapshots.state.position});
await call('bookmarks', {id, value:marks});
await call('seek', marks[0].position); // while that track is selected
```

`profile` returns the ID and any saved `favorite`, `rating`, `bookmarks`, `plays`, `listenedMs`, `lastPlayed`. Omit ID for current. `favorite` takes a boolean. `rating` takes integer 0–5 (0 unrated). `bookmarks` replaces the array, up to 128 named positions (nonnegative ms, names up to 128 characters). Send `[]` to clear.

`stats` returns totals `tracks`, `favorites`, `playlists`, `plays`, `listenedMs`. `history` returns `items` of `{id,at}` newest first (up to 1000). A play counts once after 30 seconds or half the track duration, whichever is earlier, using elapsed playback time rather than seek position. `clearHistory` clears the recent list, retaining aggregate stats. `search` with `sort:'plays',desc:true` builds a most-played view.

## Saved and smart playlists

```js
const {ids} = await call('queue');
const saved = await call('savePlaylist', {name:'Tonight', ids});
const list = await call('playlist', saved.id);
await call('savePlaylist', {id:list.id, name:'Tomorrow', ids:list.ids.reverse()});
const smart = await call('savePlaylist', {
  name:'Top picks', query:{favorite:true, minRating:4, sort:'plays', desc:true}
});
const picks = await call('playlist', smart.id);
if (picks.ids.length) await call('playPlaylist', smart.id);
```

- `playlists` returns `items` with `id`, `name`, `count`, and `query` for smart lists. Smart counts are not precomputed; use `playlist` to evaluate them.
- `savePlaylist` creates or replaces a list. Supply `name` (1–128 characters) and either `ids` (up to 2000, ordered, duplicates allowed) or a search `query`. Include `id` to replace. Returns `{type:"playlistSaved",id}`.
- `playlist` takes a playlist ID. Returns `{type:"playlist",id,name,ids,query?}`. Smart queries run on each read/play, defaulting to 2000 results. Static lists retain IDs even if files disappear.
- `playPlaylist` takes an ID, skips missing files and invokes [playList](playback.md) on the result. Empty results return an error. `deletePlaylist` takes the playlist ID.
- Changes are shared and persisted in `collection.json`, independently of `remember`. Listen for `collectionChanged` to refresh other clients. Updates replace a whole playlist or bookmarks array; fetch the latest before editing.
