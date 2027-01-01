# Operating plastictreed

## Dependencies and build

Use CMake 3.22+, a C++23 compiler, Qt 6.8+ (Core, Concurrent, Network, Multimedia with FFmpeg backend, DBus on Linux), Boost 1.81+ headers (Asio and Beast), TagLib 2 with its CMake package, and `ffmpeg` and `ffprobe` on PATH. Qt 6.10+ exposes pitch compensation.

```sh
cmake -S . -B build/release -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build/release
./build/release/server/plastictreed
```

Open **http://127.0.0.1:6967/**. `plastictreed [path/to/config.json]` runs in the foreground; Ctrl+C and SIGTERM checkpoint the session and exit. `--help` prints the default config path. Without a path, a missing default config is fine. `cmake --build build/release --target run` also starts the daemon.

## Linux systemd installation

From the repository root, `./packaging/install.sh` builds Release, installs under `~/.local`, reloads the user manager, enables `plastictreed.service` at login and starts or restarts it. Run without sudo in the account that owns the music library and desktop audio session. `BUILD_DIR` and `JOBS` override the build directory and parallelism. If upgrading from the earlier manual `plastictree.service`, disable that unit first to avoid conflicting instances.

Manual registration for an existing build:

```sh
cmake --install build/release --prefix "$HOME/.local"
systemctl --user daemon-reload
systemctl --user enable --now plastictreed.service
systemctl --user status plastictreed
journalctl --user -u plastictreed -f
```

The executable is `~/.local/bin/plastictreed`. The client, sample config, docs and generated unit are under `~/.local/share/{plastictree,doc/plastictree,systemd/user}`. The unit points to the installation prefix used by CMake. For a custom prefix outside systemd's search path, use `systemctl --user link /absolute/prefix/share/systemd/user/plastictreed.service` before reloading. To keep the user manager running across logout use `loginctl enable-linger "$USER"`; playback still needs access to the user audio device.

Run `systemctl --user restart plastictreed` after config changes. Re-run `./packaging/install.sh` after source changes. To uninstall the default installation while leaving your data and settings intact:

```sh
systemctl --user disable --now plastictreed
rm -f ~/.local/bin/plastictreed ~/.local/share/systemd/user/plastictreed.service
rm -r ~/.local/share/plastictree/client ~/.local/share/doc/plastictree/docs
rm -f ~/.local/share/plastictree/config.example.json
systemctl --user daemon-reload
```

## Windows

Use Visual Studio 2022 Desktop C++, a recent Windows SDK with C++/WinRT, Qt MSVC x64 and vcpkg (`vcpkg install boost-beast:x64-windows taglib:x64-windows`). In a Developer PowerShell with Qt's bin directory on PATH:

```powershell
qt-cmake -S . -B build/release -G Ninja -DCMAKE_BUILD_TYPE=Release "-DCMAKE_TOOLCHAIN_FILE=$env:VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake"
cmake --build build/release
windeployqt --release build/release/server/plastictreed.exe
.\build\release\server\plastictreed.exe
```

Keep the TagLib runtime, Qt multimedia plugin and its matching FFmpeg DLLs available. The separate FFmpeg and FFprobe executables are needed for artwork and analysis. After testing, stop the foreground instance. `.\packaging\startup.ps1 -Exe .\build\release\server\plastictreed.exe` registers and starts a hidden per-user scheduled task at sign-in. Use `Stop-ScheduledTask -TaskName PlasticTree` and `Unregister-ScheduledTask -TaskName PlasticTree` to remove it.

## Debug hot reload

```sh
cmake -S . -B build/debug -G Ninja -DCMAKE_BUILD_TYPE=Debug
cmake --build build/debug
./build/debug/server/plastictreed --debug dev.json
```

For multi-config generators use `cmake --build build --config Debug`. `dev.json` is optional, for example `{"port":6968,"dataDir":"/tmp/pt-dev","desktop":false}`. `--debug` defaults to the source `client/` tree, with an explicit `clientDir` taking precedence. It injects a same-origin reload module into served HTML, disables browser caching and checks nested files for changes, creation and deletion. No UI code is required. The browser performs a full page refresh after a stable change; the server, audio and queue continue running. Browser-only state resets, including any in-memory login token. Without the flag there is no injection. Release and RelWithDebInfo omit the flag, watcher and reload endpoints entirely.

The server serves `/` as `index.html` and supports nested HTML, JS, MJS, CSS, JSON, SVG, raster images, fonts, web manifests and WASM. Files must be inside the web root, non-hidden and at most 32 MiB. Assets are public; put only client files there. The default CSP permits same-origin assets and data-URL images. Use external scripts and styles.

## Configuration and storage

Default paths: `~/.config/plastictree/config.json` (Linux, respecting XDG) or `%LOCALAPPDATA%\plastictree\config.json` (Windows). All fields are optional; use absolute paths. Example:

```json
{
  "music": ["/home/alex/Music", "/mnt/records"],
  "port": 6967,
  "volume": 0.45,
  "rescanSeconds": 120,
  "crossfade": 2500,
  "normalization": "album"
}
```

| Setting | Behavior |
| --- | --- |
| `music`, `extensions` | Recursive roots (default OS Music folder), lowercase extensions without dots. See [sample](../config.example.json) for defaults. Symlinks skipped. Use `C:/Users/Alex/Music` on Windows. |
| `rescanSeconds` | Default 300; 0 disables automatic scans, otherwise clamped to 10–86400. |
| `clientDir` | Custom web root. Normal builds copy `client/` beside the executable; installed builds fall back to `../share/plastictree/client`. |
| `dataDir` | Defaults to Qt local app data, usually `~/.local/share/plastictree` or `%LOCALAPPDATA%\plastictree`. A lock prevents concurrent instances using the same directory. |
| `bind`, `port`, `token`, `maxClients` | Default `127.0.0.1`, 6967, empty token, 64 simultaneous HTTP/WS connections (1–1024). |
| `progressMs` | Playback broadcast interval (100–5000 ms, default 400). |
| `ffprobe`, `ffmpeg`, `coverSize` | Executable paths or names and default JPEG bound (128–1600 px, default 800). |
| `device`, `volume`, `rate` | Output description or `""` for default, volume 0–1, rate 0.5–2. |
| `shuffle`, `repeat`, `normalization`, `crossfade` | Boolean, `off/one/all`, `off/track/album`, 0–12000 ms. See [playback](playback.md). |
| `autoplay`, `desktop` | Start playback on launch (default false), enable OS media controls (default true). |
| `remember` | Default true. Restore session settings instead of initial playback defaults. False skips session reads and writes. |

`session.json` stores playback selection, position, queue, mode, volume, mute, rate, pitch option, normalization, crossfade and device. Timers and A–B loops do not resume. `collection.json` holds playlists, ratings, favorites, bookmarks and listening history regardless of `remember`. Explicit collection edits are committed immediately; listening counters and session changes checkpoint every 15 seconds and at graceful shutdown. Back up these files with the daemon stopped. `catalog.json` can be rebuilt by removing it while stopped. The daemon does not rewrite music files.

## Web app

Swipe up on the mini-player to open Now Playing, down on the cover to close it, or sideways to change tracks. On phones, tap the player once if system media controls don't appear. A silent audio loop keeps the controls active during server playback.

The app uses Google's Material Color Utilities to pick a dark palette from the cover locally. Tracks without a usable cover color get a consistent accent based on their ID. The installed app disables zoom; regular browser tabs retain it.

**Settings → Playback → Animated artwork** defaults to **Auto**, which respects reduced motion and data saver. During playback the server can send the song title, artist, album and duration to `artwork.boidu.dev` and fetch the matching video from Apple's CDN. The browser can also fetch it directly. Tap the play icon on the cover if autoplay is blocked. Choose **Off** to keep artwork local.

Open **Play on** to see the active output and switch to the server or any connected browser. Tap the receiving device once to enable sound. Use **Rename this device** to give it a recognizable name. The track, position, volume and queue stay shared. If the listener disconnects, the daemon pauses to avoid starting unattended speakers. A fully loaded song can continue locally and the browser automatically tries to rejoin at its current position unless another device took over.

Install from a secure origin (`https://`, `http://localhost` or `http://127.0.0.1`). Use the **Install** button if offered, the browser's install menu, or **Share → Add to Home Screen** in iOS Safari. For installation on a phone over the LAN, use HTTPS. The service worker caches only the app interface. Streaming and controls require a connection to `plastictreed`. No tracks, tokens or library data are stored in its cache.

During handoff, the receiving browser checks for a saved copy and prepares the current song before taking over. After eight seconds it can fall back to streaming. **Local** means the browser has the whole playable file. **Saved offline** means you can play it from **Library → Offline** after closing the tab. The app uses IndexedDB and keeps completed songs until you remove them or the browser clears storage. If storage fills, remove downloads to make room. Offline playback uses the local library until you reconnect. Skipping early can still use the full track’s worth of data.

**60s ahead** shows how much audio is queued on the device. While the original is loading, or if the browser cannot play it, the player aims to keep about a minute of the current track ready in ten-second chunks. Seeking refills from the new position.

**Live** means playback uses real-time server audio, including during crossfades or if buffering fails. Live PCM uses roughly 1.54 Mbit/s at normal speed, temporarily doubling during crossfade. No extra ports are needed. Reverse proxies must forward `/audio/` and its `Authorization` header as well as `/ws`. Browser/OS policies may suspend background tabs.

Open **Library → Artists**, tap the artist in the expanded player, or choose **View artist** from a song’s menu. Opening an artist page sends the artist name to Last.fm for a biography and photos. Missing information can come from English Wikipedia and Wikimedia. The page links to the article and photo credits. If online lookups fail, local artwork and playback controls remain available.

## Discord and Last.fm

Set up either service in **Settings → Accounts**. All controllers share the same settings and Last.fm account. Anyone with controller access can change them. Keep `integrations.json` and the `lastfm/` folder in the server's data directory private.

**Discord** uses local IPC. The desktop client must run under the same user as `plastictreed`. The player tries the standard Discord sockets, including the Linux Flatpak and Snap directories, and reconnects if Discord starts later. Use **Refresh status** to check the connection. If it says Connected but nothing appears on your profile, check Discord's activity privacy settings. Pausing or stopping playback clears the activity.

**Last.fm on Linux:** Install [mpris-scrobbler](https://github.com/mariusor/mpris-scrobbler) (available in the AUR), `xdg-utils` and `xdg-dbus-proxy`. Leave `desktop` enabled. Restart Plastic Tree and sign in from localhost or HTTPS. Approve **mpris-scrobbler** on Last.fm, then select **Finish sign-in** in Plastic Tree. No personal developer account is needed.

Plastic Tree runs its own copy of the helper with a D-Bus filter that exposes only `org.mpris.MediaPlayer2.plastictree`. Don't enable the standalone scrobbler service for this player as well, or it can submit duplicate listens. The helper stores its session under `lastfm/mpris-scrobbler/credentials`. Disconnecting removes that file. Plastic Tree looks for the helper binaries in `<install prefix>/lib/plastictree` or on `PATH`.

For mpris-scrobbler revision `b5a0d4e`, apply [the compatibility patch](../packaging/mpris-scrobbler.patch) in the helper source tree with `patch -p1 < /path/to/plastictree/packaging/mpris-scrobbler.patch` before building it. Install the rebuilt `mpris-scrobbler` alongside the matching sign-on tool under `<install prefix>/lib/plastictree`. This fixes invalid timestamps on tracks loaded before playback starts and allows songs without album tags. Pause and resume scrobbling in Settings to reload the helper. Refresh Settings to see reported submission failures. HTTP success alone does not confirm that Last.fm counted a play.

**Direct Last.fm support:** Servers with an existing Last.fm application registration, including Windows servers, can set `PLASTICTREE_LASTFM_KEY` and `PLASTICTREE_LASTFM_SECRET` in the daemon's environment. The built-in client also honors credentials saved by older releases. Listeners sign in through Last.fm in either case. The built-in client submits one scrobble per play after half the duration or four minutes, whichever comes first, for tracks longer than 30 seconds.

## Remote control

### Tailscale Serve

Keep `bind` at `127.0.0.1`. Run `tailscale serve --bg 6967` and check `tailscale serve status`. For a **tailnet-only** HTTPS proxy, copy the exact hostname into `~/.config/plastictree/config.json`, without `https://`, a port or a trailing slash:

```json
{"trustedProxyHost":"music.example-tailnet.ts.net"}
```

Restart `plastictreed` and open the HTTPS URL on the phone. The setting allows the matching browser WebSocket origin through the loopback proxy. Without a token, any tailnet user allowed to reach this Serve endpoint can control playback. Set a token for additional authentication. For public proxies (including Funnel), always configure a token.

### SSH and LAN

With the default configuration, run on another device:

```sh
ssh -N -L 6967:127.0.0.1:6967 user@player-host
```

Open `http://127.0.0.1:6967/` on that device. For LAN use, set `"bind":"0.0.0.0"` or a specific interface IP, set a random token of at least 16 characters via `PLASTICTREE_TOKEN` or `"token"` and visit `http://SERVER-IP:6967/`. The environment variable takes precedence. Non-loopback binding requires a token. The UI and static files are public; authentication protects the player WebSocket.

The listener is HTTP/WS. For public port forwarding expose HTTPS through a TLS proxy, preserving `Host` (including port), `Origin` and WebSocket upgrades. Configure a token even for a loopback upstream. Example Caddyfile:

```caddyfile
music.example.org {
    reverse_proxy 127.0.0.1:6967
}
```

## Integration test

With Python's `websocket-client` installed and a working audio session, run `python tests/smoke.py build/release/server/plastictreed`. This uses a private port, temporary data, a generated test tone and multiple clients to exercise authentication, queries, analysis, playlists, queue operations, playback, sleep, loop, meters, crossfade and browser streaming.
