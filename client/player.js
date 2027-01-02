import {playbackQueue} from './queue.js';
import {BrowserAudio} from './audio.js';
import {downloads} from './downloads.js';
import {setupOffline, reconnect, useSavedControls} from './offline.js';
import {ambience} from './ambience.js';
import {motionArtwork} from './artwork.js';
import {openSettings} from './settings.js';
import {mediaControls, playerGestures} from './mobile.js';
import {onlineLyrics, localLyrics, renderLyrics, wordTimed} from './lyrics.js';
import {
  $,
  el,
  loading,
  loadingShape,
  row,
  field,
  button,
  action,
  icon,
  info,
  cover,
  artwork,
  artist,
  song,
  time,
  call,
  on,
  state,
  player,
  run,
  notify,
  panel,
  actionPanel,
  close
} from './ui.js';

export function setupPlayer({navigate, menu, favorite, viewArtist, hydrate}) {
  const nowPlaying = $('#now-playing');
  const footer = $('footer');
  // State and inspected metadata can arrive in either order during a skip.
  const track = () => player.snapshots.track?.id === state().id ? player.snapshots.track : {};
  const current = () => ({...song(state().id), ...track()});
  const background = ambience(artwork);
  function prefetch() {
    const upNext = player.snapshots.queue;
    background.prefetch(player.offline ? undefined : upNext?.ids[0] ?? upNext?.autoIds?.[0]);
  }
  on('queue', prefetch);
  const motion = motionArtwork(nowPlaying, current);
  let output = {},
    status = '',
    received = 0;
  let lyricCopy;
  const audio = new BrowserAudio(
    (...args) => run(call, ...args),
    (text) => {
      status = text;
      showOutput();
    },
    async (id, version, blob, duration) => {
      const item = state().id === id ? current() : song(id);
      const {jpeg} = await artwork(id).catch(() => ({}));
      const {title, artist, album, albumartist, album_artist, genre} = item;
      try {
        return await downloads.save({id, version, duration, title, artist, album, albumartist, album_artist, genre},
          blob, jpeg, lyricCopy?.id === id ? lyricCopy.data : undefined);
      } catch (error) {
        notify(error.name === 'QuotaExceededError' ? 'Not enough space to save this song.' : 'Could not save music on this device.');
        throw error;
      }
    }
  );
  setupOffline(audio);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && output.here) audio.resumeContext();
  });
  on('pcm', (data) => audio.enqueue(data));
  on('flush', () => audio.flush());
  let deviceName = /Android|iPhone|iPad|Macintosh|Windows|Linux/.exec(navigator.userAgent)?.[0] || 'Browser';
  try { deviceName = localStorage.getItem('device-name') || deviceName; } catch {}
  const identify = () => call('identify', {name: deviceName, enabled: audio.enabled});
  let recovery, picker;
  async function enable() {
    if (player.offline || audio.enabled) return;
    await audio.unlock();
    if (player.ready) await identify();
  }
  document.addEventListener('click', () => run(enable), {capture: true});
  on('prepare', async ({ticket, id}) => {
    const ready = await audio.prepare(ticket, id);
    if (player.ready) await call('prepared', {ticket, ready});
  });
  on('disconnect', () => {
    if (output.here && output.fileKey && !recovery)
      recovery = {key: output.fileKey, id: state().id, playing: state().playing};
    if (recovery && audio.playable === recovery.id && recovery.id) {
      if (state().sleepDeadline || state().sleepAtEnd) run(useSavedControls);
      status = 'Reconnecting…';
      showOutput();
      return;
    }
    audio.detach();
    footer.hidden = true;
    nowPlaying.close();
  });
  on('ready', async () => {
    run(identify);
    if (!recovery) return;
    const attempt = recovery;
    const result = await call('resumeOutput', {...attempt, position: audio.position});
    if (attempt !== recovery) return;
    recovery = null;
    if (!result.accepted) audio.detach();
    else status = audio.playable ? 'Local' : 'Buffering…';
    audio.update(state());
    applyOutput(player.snapshots.output);
  });
  on('output', value => {
    if (value.offline) recovery = null;
    if (!recovery) applyOutput(value);
  });
  function applyOutput(value) {
    const previous = output;
    output = value;
    if (output.offline) status = 'Offline';
    else if (output.here) {
      if (!previous.here) status = 'Buffering…';
      audio.listen(output.fileKey);
    } else if (previous.here || !output.devices?.some(d => d.here && d.id === output.pending)) {
      audio.detach();
    }
    showOutput();
    if (previous.pending && !output.pending && !output.devices?.some(d => d.id === previous.pending && d.active)
        && previous.target === output.target && !output.offline) notify('Transfer cancelled. Check the receiving device.');
    if (picker?.isConnected && picker.closest('dialog')?.open)
      outputs(picker.classList.contains('device-list') ? picker : undefined);
  }
  const outputName = () => output.offline ? 'Offline' : output.here ? 'This device'
    : output.devices?.find(d => d.active)?.name || (output.target === 'browser' ? 'Other browser' : 'Server');
  function showOutput() {
    const pending = output.devices?.find(d => d.id === output.pending);
    const name = pending ? 'Preparing ' + pending.name : outputName() + (output.here && status ? ' · ' + status : '');
    const busy = pending || (output.here && ['Loading…', 'Buffering…', 'Reconnecting…'].includes(status));
    for (const control of [destination, expandedOutput]) {
      const symbol = control.firstElementChild;
      if (Boolean(busy) !== symbol.classList.contains('loading-shape'))
        symbol.replaceWith(busy ? loadingShape() : icon('devices'));
    }
    destination.title = 'Play on · ' + name;
    destination.setAttribute('aria-label', destination.title);
    destinationLabel.textContent = name;
    expandedLabel.textContent = pending ? 'Preparing…' : outputName();
    expandedLabel.title = name;
    compactLabel.textContent = outputName() + ' · ';
  }
  function outputs(container) {
    if (player.offline) {
      actionPanel('Play on', el('small', '', 'Playing saved music on this device.'),
        button('Reconnect to server', 'refresh', reconnect));
      return;
    }
    const devices = [...(output.devices || [])].sort((a,b) => Number(b.here) - Number(a.here));
    const controls = [
      el('small', '', 'Current output · ' + outputName()),
      button('Server', output.target === 'server' ? 'check' : 'speaker', async () => {
        await call('output', 'server');
        if (!container) close();
      }),
      ...devices.map(d => {
        const locked = !d.here && !d.enabled;
        const label = d.name + (d.here ? ' (this device)' : '') +
          (locked ? ' · Tap that device to enable' : d.id === output.pending ? ' · Preparing…' : '');
        const item = button(label, d.active ? 'check' : 'headphones', async () => {
          if (d.here) {
            if (downloads.enabled) navigator.storage?.persist?.().catch(() => {});
            await audio.unlock();
            await identify();
          }
          await call('handoff', d.id);
          if (!container) close();
        }, d.active ? 'selected' : '');
        item.disabled = locked;
        return item;
      }),
      button('Rename this device', 'edit', async () => {
        const name = prompt('Device name', deviceName)?.trim().slice(0, 40);
        if (!name) return;
        deviceName = name;
        try { localStorage.setItem('device-name', name); } catch {}
        await identify();
      }),
    ];
    if (container) {
      picker = container;
      picker.replaceChildren(...controls);
    } else {
      picker = actionPanel('Play on', ...controls, button('Offline library', 'library_music', () => {
        close();
        openLibrary();
      }));
    }
  }
  const expandedLabel = el('span', 'output-name');
  const compactLabel = el('span', 'compact-output');
  const destination = action('Play on', 'devices', outputs);
  const expandedOutput = button(expandedLabel, 'devices', outputs, 'output-button');
  const destinationLabel = el('span');
  destination.append(destinationLabel);
  destination.className = 'destination';
  const settings = action('Settings', 'settings', preferences);
  const volume = field('Volume', 0, 'range');
  volume.max = 100;
  volume.oninput = () => {
    paint(volume);
    run(call, 'volume', volume.valueAsNumber / 100);
  };
  const mute = action('Mute', 'volume_up', () => call('mute', !state().muted));
  function controls() {
    const play = action('Play', 'play_arrow', () => {
      if (recovery && !player.ready && audio.playable) {
        recovery.playing = !recovery.playing;
        state().position = audio.position ?? state().position;
        state().playing = recovery.playing;
        audio.update(state());
        sync(state());
        return;
      }
      audio.preview('toggle');
      return call('toggle');
    });
    play.classList.add('play');
    const shuffle = action('Shuffle library', 'shuffle', () => call('shuffle', !state().shuffle));
    const repeat = action('Repeat', 'repeat', () =>
      call('repeat', {off: 'all', all: 'one', one: 'off'}[state().repeat])
    );
    const transport = row(
      shuffle,
      action('Previous', 'skip_previous', () => call('previous')),
      play,
      action('Next', 'skip_next', () => call('next')),
      repeat
    );
    transport.classList.add('transport');
    return {transport, play, shuffle, repeat};
  }
  function paint(input) {
    input.style.setProperty('--progress', `${(100 * input.value) / input.max}%`);
  }
  function timeline() {
    const seek = field('Seek', 0, 'range');
    const elapsed = el('small'),
      total = el('small');
    const line = el('div', 'timeline', elapsed, seek, total);
    let dragging = false;
    function paintSeek() {
      line.style.setProperty('--progress', (100 * seek.valueAsNumber / seek.max) + '%');
    }
    seek.oninput = () => {
      dragging = true;
      elapsed.textContent = time(seek.value);
      paintSeek();
    };
    seek.onpointercancel = () => {
      dragging = false;
    };
    seek.onchange = () =>
      run(async () => {
        try {
          audio.preview('seek', seek.valueAsNumber);
          await call('seek', seek.valueAsNumber);
        } finally {
          dragging = false;
        }
      });
    function update(ms, s, buffered) {
      line.style.setProperty('--buffered', buffered);
      if (dragging) return;
      seek.disabled = !s.seekable || !s.duration;
      seek.max = s.duration || 1;
      seek.value = ms;
      paintSeek();
      elapsed.textContent = time(ms);
      total.textContent = time(s.duration);
    }
    return {line, update};
  }
  const compact = {...controls(), ...timeline()};
  const full = {...controls(), ...timeline()};
  const summary = button('', '', expand, 'summary');
  const heart = () => action('Favorite', 'favorite_border', () => favorite(state().id));
  const like = heart(),
    bigLike = heart();
  const upcoming = playbackQueue(nowPlaying, current, hydrate);
  const queueButton = action('Queue', 'queue_music', () =>
    upcoming.node.hidden ? upcoming.show() : upcoming.hide());
  const queue = action('Queue', 'queue_music', () => {
    expand();
    upcoming.show();
  });
  footer.append(
    row(summary, like),
    el('div', 'center', compact.transport, compact.line),
    row(destination, mute, volume, queue)
  );
  playerGestures(footer, 'up', expand);
  let expanded,
    lyricBody,
    lyricsVisible,
    lyricFrame,
    lyricRequest,
    lastId;
  let live = false,
    scope;
  function stopMeters() {
    if (live && player.ready) run(call, 'meters', false);
    live = false;
  }
  nowPlaying.addEventListener('close', stopMeters);
  let updateLyrics;
  document.addEventListener('visibilitychange', () => updateLyrics?.());
  function stopLyrics() {
    updateLyrics = undefined;
    lyricRequest?.abort();
    lyricRequest = undefined;
    cancelAnimationFrame(lyricFrame);
    nowPlaying.querySelector('.retry-sync')?.remove();
  }
  nowPlaying.addEventListener('close', stopLyrics);
  on('meters', ({samples}) => {
    if (document.hidden || (!upcoming.node.hidden && !widePlayer.matches) || !live || !scope?.isConnected || nowPlaying.classList.contains('dragging')) return;
    const ctx = scope.getContext('2d');
    ctx.clearRect(0, 0, 800, 64);
    ctx.strokeStyle = getComputedStyle(scope).getPropertyValue('--primary');
    ctx.lineWidth = 3;
    ctx.beginPath();
    samples.forEach((sample, i) => ctx.lineTo((800 * i) / (samples.length - 1), 32 + sample * 31));
    ctx.stroke();
  });
  let redrawWaveform;
  document.addEventListener('themechange', () => redrawWaveform?.());
  function visualizer(id) {
    redrawWaveform = undefined;
    const canvas = el('canvas');
    scope = el('canvas');
    for (const node of [canvas, scope]) {
      node.width = 800;
      node.height = 64;
    }
    const toggle = button(
      '',
      '',
      async () => {
        await call('meters', !live);
        live = !live;
        if (!toggle.isConnected) stopMeters();
        display();
      },
      'visualizer'
    );
    function display() {
      toggle.classList.toggle('live', live);
      toggle.setAttribute('aria-label', live ? 'Show track waveform' : 'Show live audio meter');
      toggle.replaceChildren(live ? scope : canvas);
    }
    display();
    call('waveform', {id, bins: 160})
      .then(({peaks}) => {
        if (!toggle.isConnected) return;
        const ctx = canvas.getContext('2d');
        function draw() {
          ctx.fillStyle = document.documentElement.style.getPropertyValue('--secondary') ||
            getComputedStyle(toggle).getPropertyValue('--secondary');
          peaks.forEach((v, i) => ctx.fillRect(i * 5, 31 - v * 31, 3, 2 + v * 62));
        }
        draw();
        redrawWaveform = draw;
      })
      .catch(() => {
        if (!live) toggle.replaceChildren(icon('graphic_eq'), 'Live audio meter');
      });
    return toggle;
  }
  function expand() {
    expanded = el('div', 'panel expanded');
    const header = row();
    header.append(queueButton);
    if (document.fullscreenEnabled) header.append(fullscreen);
    header.append(action('Close', 'close', () => nowPlaying.close()));
    nowPlaying.replaceChildren(header, expanded, background.node);
    nowPlaying.showModal();
    lyricsVisible = widePlayer.matches;
    renderExpanded();
  }
  const fullscreen = action('Enter fullscreen', 'fullscreen', () =>
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
  );
  document.addEventListener('fullscreenchange', () => {
    const active = !!document.fullscreenElement;
    setIcon(fullscreen, active ? 'Exit fullscreen' : 'Enter fullscreen', active ? 'fullscreen_exit' : 'fullscreen');
  });
  nowPlaying.addEventListener('close', () => {
    if (document.fullscreenElement === document.documentElement) run(() => document.exitFullscreen());
  });
  const widePlayer = matchMedia('(min-width: 960px)');
  widePlayer.addEventListener('change', () => {
    if (!nowPlaying.open) return;
    upcoming.hide();
    showLyrics(widePlayer.matches);
  });
  const lyricToggle = action('Lyrics', 'lyrics', () => {
    if (!upcoming.node.hidden) {
      upcoming.hide();
      if (lyricsVisible) return;
    }
    showLyrics(!lyricsVisible);
  });
  upcoming.node.addEventListener('viewchange', () => {
    queueButton.setAttribute('aria-pressed', !upcoming.node.hidden);
    lyricToggle.setAttribute('aria-pressed', lyricsVisible && upcoming.node.hidden);
    updateLyrics?.();
    motion.sync();
  });
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let zoom, fade;
  function showLyrics(visible) {
    const artwork = expanded.querySelector('.cover');
    const thumbnail = !widePlayer.matches && visible;
    const animate = !widePlayer.matches && visible !== lyricsVisible && !reduce.matches;
    const before = animate && artwork.getBoundingClientRect();
    zoom?.cancel();
    fade?.cancel();
    artwork.tabIndex = thumbnail ? 0 : -1;
    if (thumbnail) {
      artwork.setAttribute('role', 'button');
      artwork.setAttribute('aria-label', 'Expand artwork');
    } else {
      artwork.removeAttribute('role');
      artwork.removeAttribute('aria-label');
    }
    lyricsVisible = visible;
    lyricToggle.setAttribute('aria-pressed', visible && upcoming.node.hidden);
    expanded.classList.toggle('with-lyrics', visible);
    lyricBody.hidden = !visible;
    if (animate && before.width) {
      artwork.classList.add('swiped');
      const after = artwork.getBoundingClientRect();
      const dx = before.x - after.x, dy = before.y - after.y;
      const options = {duration: 310, easing: 'cubic-bezier(.2,0,0,1)'};
      zoom = artwork.animate([
        {transformOrigin: '0 0', transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + before.width / after.width + ')'},
        {transformOrigin: '0 0', transform: 'none'}
      ], options);
      if (!visible) {
        const body = lyricBody;
        body.hidden = false;
        body.classList.add('leaving');
        fade = body.animate({opacity: [1, 0]}, {duration: 160});
        fade.onfinish = () => { body.hidden = true; body.classList.remove('leaving'); };
      } else lyricBody.classList.remove('leaving');
    } else lyricBody.classList.remove('leaving');
    if (visible) run(lyrics);
    else stopLyrics();
    motion.sync();
  }
  function trackInfo(item) {
    if (player.offline || !item.artist) return info(item.title, artist(item));
    const link = button(item.artist, '', () => viewArtist(item), 'artist-link');
    return info(item.title, link);
  }
  function renderExpanded() {
    const item = current();
    const size = widePlayer.matches ? 1280 : 800;
    const artwork = cover(item.id, size);
    motion.attach(artwork);
    background.attach(artwork, item.id, size);
    playerGestures(artwork, 'down', undefined, background.swipe, upcoming);
    function expandArt(event) {
      if (!lyricsVisible || widePlayer.matches || event.target.closest('button')) return;
      event.preventDefault();
      showLyrics(false);
      if (event.type === 'keydown') lyricToggle.focus();
    }
    artwork.onclick = expandArt;
    artwork.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') expandArt(event);
    };
    lyricBody = el('section', 'lyrics');
    lyricBody.setAttribute('aria-label', 'Lyrics');
    expanded.replaceChildren(
      artwork,
      lyricBody,
      el(
        'div',
        'deck',
        row(
          trackInfo(item),
          bigLike,
          action('Song options', 'more_vert', () => menu(item))
        ),
        ...(player.offline ? [] : [visualizer(item.id)]),
        full.line,
        full.transport,
        row(
          lyricToggle,
          expandedOutput,
          action('Playback tools', 'timer', tools),
          action('Settings', 'settings', preferences)
        )
      ),
      upcoming.node
    );
    playerGestures(expanded.querySelector('.deck'), 'lift', undefined, undefined, upcoming);
    upcoming.layout();
    showLyrics(lyricsVisible);
    sync(state());
  }
  async function lyrics() {
    stopLyrics();
    const id = state().id;
    const body = lyricBody;
    body.replaceChildren(el('p', 'lyric-status', loading('Loading lyrics…')));
    body.scrollTop = 0;
    const request = (lyricRequest = new AbortController());
    const valid = () => nowPlaying.open && body.isConnected && state().id === id && !request.signal.aborted;
    function show(data) {
      cancelAnimationFrame(lyricFrame);
      if (player.offline || downloads.enabled) {
        lyricCopy = {id, data};
        downloads.saveLyrics(id, state().fileVersion, data).catch(() => {});
      }
      const highlight = renderLyrics(body, data, state().duration);
      updateLyrics = undefined;
      if (!data.lines.length) return;
      const timed = wordTimed(data.lines);
      let previous = 0, lastUpdate = -Infinity;
      function update(now = performance.now()) {
        lyricFrame = undefined;
        if (document.hidden || !upcoming.node.hidden || !nowPlaying.open) return;
        const playing = state().playing;
        if (!nowPlaying.classList.contains('dragging') && (!playing || timed || now - lastUpdate >= 150)) {
          const ms = playbackPosition();
          // Periodic server snapshots can trail the extrapolated clock by a
          // few frames. Don't rewind the fill for jitter, but follow seeks.
          if (!playing || ms >= previous || previous - ms > 120) previous = ms;
          highlight(previous);
          lastUpdate = now;
        }
        if (playing) lyricFrame = requestAnimationFrame(update);
      }
      updateLyrics = () => {
        cancelAnimationFrame(lyricFrame);
        update();
      };
      update();
    }
    const direct = !player.ready;
    const local = direct
      ? await downloads.lyrics(id).catch(() => null) || {lines: []}
      : localLyrics(await call('lyrics', id).catch(() => ({text: '', lines: []})));
    if (!valid()) return;
    const available = local.lines.length || local.text?.trim();
    if (available) show(local);
    if (direct && navigator.onLine === false) {
      if (!available) body.replaceChildren(el('p', 'lyric-status', 'No lyrics saved for this song'));
      return;
    }
    if (wordTimed(local.lines)) return;
    if (!available) body.replaceChildren(el('p', 'lyric-status', loading('Looking for synced lyrics…')));
    // Track inspection may still be in progress immediately after a skip.
    if (!direct && !track().format && !current().artist) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1200);
        player.addEventListener('track', () => {
          clearTimeout(timer);
          resolve();
        }, {once: true, signal: request.signal});
      });
    }
    if (!valid()) return;
    const timeout = setTimeout(() => request.abort(), 30000);
    const {lines, source} = await onlineLyrics(current(), state().duration, request.signal).catch(() => ({lines: []}));
    clearTimeout(timeout);
    if (request !== lyricRequest || body.hidden || !body.isConnected || !nowPlaying.open || state().id !== id) return;
    if (wordTimed(lines) || (lines.length && !local.lines.length)) {
      show({lines, source});
    } else if (!available) body.replaceChildren(el('p', 'lyric-status', 'No lyrics available'));
    if (!wordTimed(lines)) {
      const retry = action('Word sync unavailable · Retry', 'refresh', lyrics);
      retry.classList.add('retry-sync');
      nowPlaying.firstElementChild.prepend(retry);
    }
  }
  window.addEventListener('online', () => {
    if (!player.ready && nowPlaying.open && lyricsVisible) run(lyrics);
  });
  function playbackPosition() {
    const s = state();
    const delta = s.playing && player.ready ? (performance.now() - received) * s.rate : 0;
    return Math.min(s.duration || 0, audio.position ?? (s.position || 0) + delta);
  }
  function progress() {
    if (document.hidden) return;
    const s = state();
    const ms = playbackPosition();
    const end = output.here || s.offline ? audio.bufferedUntil(ms) : s.bufferedUntil;
    const buffered = s.duration && end > ms ? Math.min(100, 100 * end / s.duration) + '%' : '0%';
    compact.update(ms, s, buffered);
    if (nowPlaying.open) full.update(ms, s, buffered);
  }
  let progressTimer;
  function scheduleProgress() {
    clearInterval(progressTimer);
    if (!document.hidden && state().playing) progressTimer = setInterval(progress, 200);
  }
  document.addEventListener('visibilitychange', () => {
    progress();
    scheduleProgress();
  });
  let wasPlaying;
  on('state', ({playing}) => {
    if (playing === wasPlaying) return;
    wasPlaying = playing;
    scheduleProgress();
  });
  function setIcon(b, label, symbol, pressed) {
    if (b.title !== label || b.dataset.symbol !== symbol) {
      b.title = label;
      b.setAttribute('aria-label', label);
      b.dataset.symbol = symbol;
      b.replaceChildren(icon(symbol));
    }
    if (pressed !== undefined) b.setAttribute('aria-pressed', pressed);
  }
  function sync(s) {
    for (const c of [compact, full]) {
      setIcon(c.play, s.playing ? 'Pause' : 'Play', s.playing ? 'pause' : 'play_arrow');
      c.shuffle.setAttribute('aria-pressed', s.shuffle);
      setIcon(
        c.repeat,
        `Repeat: ${s.repeat}`,
        s.repeat === 'one' ? 'repeat_one' : 'repeat',
        s.repeat !== 'off'
      );
    }
    setIcon(mute, s.muted ? 'Unmute' : 'Mute', s.muted ? 'volume_off' : 'volume_up');
    if (!volume.matches(':active')) volume.value = s.volume * 100;
    paint(volume);
    footer.classList.toggle('playing', s.playing);
    progress();
  }
  async function refreshProfile() {
    const {id} = state();
    if (!id) return;
    const profile = await call('profile', id);
    if (state().id !== id) return;
    for (const b of [like, bigLike])
      setIcon(
        b,
        profile.favorite ? 'Unfavorite' : 'Favorite',
        profile.favorite ? 'favorite' : 'favorite_border',
        !!profile.favorite
      );
  }
  function metadata() {
    const item = current();
    summary.replaceChildren(cover(item.id), info(item.title || 'Plastic Tree', el('span', '', compactLabel, artist(item))));
    document.title = item.title ? `${item.title} · Plastic Tree` : 'Plastic Tree';
    if (nowPlaying.open && item.id === state().id) {
      expanded.querySelector('.info').replaceWith(trackInfo(item));
      motion.sync();
    }
  }
  on('track', metadata);
  on('collectionChanged', ({section, id}) => {
    if (section === 'profile' && id === state().id) return refreshProfile();
  });
  on('ready', () => {
    lastId = undefined;
    if (live) run(call, 'meters', true);
  });
  on('offline', () => {
    stopMeters();
    like.hidden = bigLike.hidden = true;
    if (nowPlaying.open && state().id) renderExpanded();
  });
  on('state', (s) => {
    received = performance.now();
    if (!lyricFrame && s.id === lastId) updateLyrics?.();
    if (!recovery) audio.update(s);
    footer.hidden = !s.id;
    if (s.id !== lastId) {
      lastId = s.id;
      background.update(s.id).catch(() => {});
      prefetch();
      metadata();
      run(refreshProfile);
      if (nowPlaying.open && s.id) renderExpanded();
      if (!s.id) nowPlaying.close();
      for (const node of document.querySelectorAll('.song'))
        node.classList.toggle('current', node.dataset.id === s.id);
    }
    sync(s);
    motion.sync();
  });
  footer.hidden = true;
  mediaControls(audio, current);

  function preferences() {
    openSettings({motion, outputs, tools, library: openLibrary});
  }
  function openLibrary() {
    nowPlaying.close();
    navigate('Library', 'Offline');
  }
  async function tools(container) {
    if (!player.ready && !player.offline && recovery) await useSavedControls();
    const s = state();
    const body = container || panel('Playback tools');
    if (container) body.replaceChildren();
    const finish = async (cmd, value) => {
      await call(cmd, value);
      if (container) return tools(container);
      close();
    };
    const minutes = field('Minutes', 30, 'number');
    const startSleep = () => {
      const seconds = Math.round(minutes.valueAsNumber * 60);
      if (!(seconds >= 1 && seconds <= 86400)) return notify('Enter a duration from 1 second to 24 hours.');
      return finish('sleep', seconds);
    };
    body.append(
      el('h3', '', 'Sleep timer'),
      el(
        'small',
        '',
        s.sleepAtEnd
          ? 'At track end'
          : s.sleepDeadline
            ? `Until ${new Date(s.sleepDeadline).toLocaleTimeString()}`
            : 'Off'
      ),
      row(
        minutes,
        'min',
        button('Start', 'timer', startSleep)
      ),
      row(
        button('End of track', '', () => finish('sleep', 'end')),
        button('Cancel timer', '', () => finish('sleep', 0))
      )
    );
    if (player.offline) return body.append(button('Stop playback', 'stop', () => finish('stop')));
    const start = field('Start seconds', Math.max(0, s.loopStart) / 1000, 'number');
    const end = field('End seconds', (s.loopEnd > 0 ? s.loopEnd : s.duration) / 1000, 'number');
    body.append(
      el('h3', '', 'A–B loop (seconds)'),
      row(start, 'to', end),
      row(
        button('Loop', 'loop', () =>
          finish('loop', {start: Math.round(start.value * 1000), end: Math.round(end.value * 1000)})
        ),
        button('Clear', '', () => finish('loop', null))
      ),
      button('Stop playback', 'stop', () => finish('stop'))
    );
    const {bookmarks = []} = await call('profile', s.id);
    const save = async (edit) => {
      const {bookmarks = []} = await call('profile', s.id);
      await call('bookmarks', {id: s.id, value: edit(bookmarks)});
      await tools(container);
    };
    const name = field('Bookmark name');
    name.maxLength = 128;
    body.append(
      el('h3', '', 'Bookmarks'),
      row(
        name,
        action('Bookmark current position', 'bookmark_add', () =>
          save((list) => [...list, {name: name.value || time(s.position), position: s.position}])
        )
      )
    );
    bookmarks.forEach((mark) =>
      body.append(
        row(
          button(`${time(mark.position)} · ${mark.name}`, 'play_arrow', () => finish('seek', mark.position)),
          action('Remove bookmark', 'delete', () =>
            save((list) => list.filter((m) => m.position !== mark.position || m.name !== mark.name))
          )
        )
      )
    );
    if (track().chapters?.length)
      body.append(
        el('h3', '', 'Chapters'),
        ...track().chapters.map((ch, i) =>
          button(ch.tags?.title || `Chapter ${i + 1}`, 'play_arrow', () => finish('chapter', i))
        )
      );
  }
  document.addEventListener('keydown', (event) => {
    if (event.target !== document.body || $('dialog[open]') || !state().id) return;
    if (event.code === 'Space') {
      event.preventDefault();
      run(call, 'toggle');
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
      run(call, 'seekBy', event.key === 'ArrowRight' ? 10000 : -10000);
  });
  return settings;
}
