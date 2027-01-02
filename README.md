# Plastic Tree

Plastic Tree is a music player for your own files. Run `plastictreed` on the computer that holds your music, then open the player in a browser. You can control the speakers on that computer or listen on your phone without losing your place in the queue.

The server is written in C++ and Qt. The web app ships with it, so there's no separate frontend build.

## Installation

[GitHub Releases](https://github.com/helloitshecker/plastictree/releases/latest) provides x64 packages and SHA-256 checksums. On Windows, extract the ZIP and run `plastictreed.exe`. On Debian 13, install the downloaded package with `sudo apt install ./plastictree_*_amd64.deb`, then run `systemctl --user daemon-reload` and `systemctl --user enable --now plastictreed.service` as your regular user. The Linux tarball includes the executable and web client and needs compatible system Qt 6, TagLib 2 and FFmpeg libraries.

To build from source, follow the platform instructions below.

### Linux

On Arch Linux, install the dependencies:

```sh
sudo pacman -S --needed git base-devel cmake ninja qt6-base qt6-multimedia-ffmpeg boost ffmpeg taglib
```

On other distributions, you'll need a C++23 compiler, CMake 3.22+, Qt 6.8+ (Core, Concurrent, Network, Multimedia and D-Bus), Boost 1.81+, TagLib 2 and FFmpeg. Install the development packages for the libraries and the FFmpeg backend for Qt Multimedia.

```sh
git clone https://github.com/helloitshecker/plastictree.git
cd plastictree
./packaging/install.sh
```

Run the installer as your regular user. It builds a release under `build/release`, installs it to `~/.local` and starts a systemd user service that runs at login.

Open [127.0.0.1:6967](http://127.0.0.1:6967/). Plastic Tree scans your Music folder on first launch.

To update, run `git pull` and then `./packaging/install.sh` again. If the page won't load, check the service log:

```sh
journalctl --user -u plastictreed -n 50
```

#### Without systemd

From the repository root, build and run the server in a terminal instead:

```sh
cmake -S . -B build/release -DCMAKE_BUILD_TYPE=Release
cmake --build build/release --parallel 2
./build/release/server/plastictreed
```

Leave the terminal open while listening. Press `Ctrl+C` to stop the server.

### Windows

The Windows build is experimental. You'll need Visual Studio 2022 with **Desktop development with C++**, a recent Windows SDK with C++/WinRT, Qt 6.8+ for MSVC x64 with Multimedia, Git, CMake, Ninja, vcpkg and FFmpeg.

Open Developer PowerShell. Set `VCPKG_ROOT` to your vcpkg directory and add the Qt and FFmpeg `bin` directories to `PATH`. Both `ffmpeg` and `ffprobe` should be available.

```powershell
git clone https://github.com/helloitshecker/plastictree.git
cd plastictree
vcpkg install boost-beast:x64-windows taglib:x64-windows
qt-cmake -S . -B build/release -G Ninja -DCMAKE_BUILD_TYPE=Release "-DCMAKE_TOOLCHAIN_FILE=$env:VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake"
cmake --build build/release
windeployqt --release build/release/server/plastictreed.exe
.\build\release\server\plastictreed.exe
```

Open [127.0.0.1:6967](http://127.0.0.1:6967/). To start Plastic Tree automatically at sign-in, stop the foreground server with `Ctrl+C` and run:

```powershell
.\packaging\startup.ps1 -Exe .\build\release\server\plastictreed.exe
```

The scheduled task runs the executable from that directory, so keep the build folder in place.

## Music folders

If your music lives outside the default Music folder, create `config.json` at one of these paths:

- Linux: `~/.config/plastictree/config.json`
- Windows: `%LOCALAPPDATA%\plastictree\config.json`

List the folders you want scanned using absolute paths. For example:

```json
{
  "music": ["/home/alex/Music", "/mnt/records"]
}
```

On Windows, use paths like `D:/Music`. Restart the server after editing the file. For the Linux service, run `systemctl --user restart plastictreed`.

See the [sample config](config.example.json) and [settings reference](docs/server.md#configuration-and-storage) for the other options.

## Listening on another device

By default, only the computer running Plastic Tree can connect. Follow the [remote access guide](docs/server.md#remote-control) to set up access from your phone. Use HTTPS to install the web app from your browser's menu or **Share → Add to Home Screen** in Safari.

Open **Play on** to see the current output and move playback to the server or another connected browser. Tap once in the receiving browser to enable audio. Use **Rename this device** to distinguish similar phones. Keep the receiving tab open. The previous output keeps playing while the new browser prepares the song.

The listening device automatically saves completed, browser-playable songs under **Library → Offline**. Visit the app over HTTPS or localhost once before going offline. You can reopen it and play saved songs without contacting the server. Downloads stay in that browser profile until removed or cleared by the browser. When storage fills, remove songs to make room. Anyone with access to the profile can play these copies.

During a connection loss, a fully loaded song can keep playing. The app retries automatically and resumes from the local position if the session is still available and no other device took over. Choosing **Play offline**, opening the disconnected queue or taking over a running sleep timer starts an independent local session until you choose **Reconnect**.

**Search** finds downloaded songs by title, artist or album. Use a song’s menu to add it to the local **Queue** or play it next. Queue edits and sleep timers apply to the current local session only. In **Now Playing → Playback tools** or **Settings → Tools**, set a duration or choose **End of track**. End of track takes priority over repeat and leaves the next song queued.

When the music server is unavailable but the device has internet access, opening lyrics can send the song title, artist, album and duration directly to Better Lyrics and Unison. The app saves retrieved lyrics alongside the download. Animated artwork uses the same metadata with artwork.boidu.dev and streams video from Apple. Change **Settings → Playback → Animated artwork** to turn it off. Without internet access, saved lyrics and static covers remain available.

## Discord and Last.fm

Open **Settings → Accounts**. Both integrations are optional and follow the server's playback, including when you listen in a browser.

**Discord:** Create an application in the [Discord developer portal](https://discord.com/developers/applications). Its name appears on your profile. Copy the **Application ID** from General Information, paste it into Plastic Tree and select **Enable Discord**. Run the Discord desktop app on the same computer as `plastictreed` and enable activity sharing. No bot or Discord token is needed.

**Last.fm:** On Linux, install [mpris-scrobbler](https://github.com/mariusor/mpris-scrobbler), `xdg-utils` and `xdg-dbus-proxy`, then restart Plastic Tree. From localhost or HTTPS, select **Sign in with Last.fm**, open the authorization link and approve **mpris-scrobbler**. Return to Plastic Tree and select **Finish sign-in**. You don't need a personal API key or Last.fm Pro. You can pause scrobbling or disconnect from the same screen.

See [integration settings](docs/server.md#discord-and-lastfm) for storage, scrobble timing and troubleshooting.

## More

- [Player controls, artwork and browser audio](docs/server.md#web-app)
- [Building, debugging and uninstalling](docs/server.md)
- [JavaScript API](docs/javascript.md)
- [Playback and queue commands](docs/playback.md)
- [Library, playlists and lyrics](docs/library.md)
- [MIT license](LICENSE)

Try searching for `69` in your library :)
