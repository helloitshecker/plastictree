import {BrowserAudio} from './audio.js';
import {motionArtwork} from './artwork.js';
import {integrations} from './integrations.js';
import {mediaControls, playerGestures} from './mobile.js';
import {onlineLyrics, localLyrics, renderLyrics, wordTimed} from './lyrics.js';
import {
  $,
  el,
  row,
  field,
  choice,
  button,
  action,
  icon,
  info,
  cover,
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
  close
} from './ui.js';

export function setupPlayer({navigate, menu, favorite}) {
  const nowPlaying = $('#now-playing');
  const footer = $('footer');
  // State and inspected metadata can arrive in either order during a skip.
  const track = () => player.snapshots.track?.id === state().id ? player.snapshots.track : {};
  const current = () => ({...song(state().id), ...track()});
  const motion = motionArtwork(nowPlaying, current);
  let output = {},
    status = '',
    received = 0;
  const audio = new BrowserAudio(
    (...args) => run(call, ...args),
    (text) => {
      status = text;
      showOutput();
    }
  );
  on('pcm', (data) => audio.enqueue(data));
  on('flush', () => audio.flush());
  on('disconnect', () => audio.close());
  on('output', (value) => {
    output = value;
    status = 'Live';
    if (output.here) audio.listen(output.fileKey);
    else audio.close();
    showOutput();
  });
  function showOutput() {
    const name = output.here
      ? `This browser · ${status}`
      : output.target === 'browser'
        ? 'Other browser'
        : 'Server';
    destination.title = `Play on · ${name}`;
    destinationLabel.textContent = name;
  }
  function outputs() {
    panel(
      'Play on',
      ...['server', 'browser'].map((key) => {
        const here = key === 'browser';
        const selected = here ? output.here : output.target === 'server';
        return button(
          here ? 'This browser' : 'Server',
          selected ? 'check' : here ? 'headphones' : 'speaker',
          async () => {
            if (here) await audio.unlock();
            await call('output', key);
            close();
          },
          selected ? 'selected' : ''
        );
      })
    );
  }
  const destination = action('Play on', 'devices', outputs);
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
    seek.oninput = () => {
      dragging = true;
      elapsed.textContent = time(seek.value);
      paint(seek);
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
    function update(ms, s) {
      if (dragging) return;
      seek.disabled = !s.seekable || !s.duration;
      seek.max = s.duration || 1;
      seek.value = ms;
      paint(seek);
      line.style.setProperty('--progress', seek.style.getPropertyValue('--progress'));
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
  const queue = action('Queue', 'queue_music', () => {
    close();
    navigate('Queue');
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
  function stopLyrics() {
    lyricRequest?.abort();
    cancelAnimationFrame(lyricFrame);
    nowPlaying.querySelector('.retry-sync')?.remove();
  }
  nowPlaying.addEventListener('close', stopLyrics);
  on('meters', ({samples}) => {
    if (!live || !scope?.isConnected) return;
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
    const header = row(el('h2', '', 'Now playing'));
    if (document.fullscreenEnabled) header.append(fullscreen);
    header.append(action('Close', 'close', () => nowPlaying.close()));
    nowPlaying.replaceChildren(header, expanded);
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
    if (nowPlaying.open) showLyrics(widePlayer.matches);
  });
  const lyricToggle = button('Lyrics', 'lyrics', () => showLyrics(!lyricsVisible));
  function showLyrics(visible) {
    lyricsVisible = visible;
    lyricToggle.setAttribute('aria-pressed', visible);
    expanded.classList.toggle('with-lyrics', visible);
    lyricBody.hidden = !visible;
    if (visible) run(lyrics);
    else stopLyrics();
    motion.sync();
  }
  function renderExpanded() {
    const item = current();
    const size = widePlayer.matches ? 1280 : 800;
    const artwork = cover(item.id, size);
    motion.attach(artwork);
    playerGestures(artwork, 'down');
    lyricBody = el('section', 'lyrics');
    lyricBody.setAttribute('aria-label', 'Lyrics');
    expanded.replaceChildren(
      el('div', 'ambience', cover(item.id, size)),
      artwork,
      lyricBody,
      el(
        'div',
        'deck',
        row(
          info(item.title, artist(item)),
          bigLike,
          action('Song options', 'more_vert', () => menu(item))
        ),
        visualizer(item.id),
        full.line,
        full.transport,
        row(
          lyricToggle,
          button('Play on', 'devices', outputs),
          action('Playback tools', 'timer', tools),
          action('Settings', 'settings', preferences)
        )
      )
    );
    showLyrics(lyricsVisible);
    sync(state());
  }
  async function lyrics() {
    stopLyrics();
    const id = state().id;
    const body = lyricBody;
    body.replaceChildren(el('p', 'lyric-status', 'Loading…'));
    body.scrollTop = 0;
    const request = (lyricRequest = new AbortController());
    const valid = () => nowPlaying.open && body.isConnected && state().id === id && !request.signal.aborted;
    function show(data) {
      cancelAnimationFrame(lyricFrame);
      const highlight = renderLyrics(body, data);
      if (!data.lines.length) return;
      const timed = wordTimed(data.lines);
      let previous = 0, lastUpdate = -Infinity;
      function update(now = performance.now()) {
        const playing = state().playing;
        if ((timed && playing) || now - lastUpdate >= 150) {
          const ms = playbackPosition();
          // Periodic server snapshots can trail the extrapolated clock by a
          // few frames. Don't rewind the fill for jitter, but follow seeks.
          if (!playing || ms >= previous || previous - ms > 120) previous = ms;
          highlight(previous);
          lastUpdate = now;
        }
        lyricFrame = requestAnimationFrame(update);
      }
      update();
    }
    const result = await call('lyrics', id).catch(() => ({text: '', lines: []}));
    if (!valid()) return;
    const local = localLyrics(result);
    const available = local.lines.length || local.text?.trim();
    if (available) show(local);
    if (wordTimed(local.lines)) return;
    if (!available) body.replaceChildren(el('p', 'lyric-status', 'Looking for synced lyrics…'));
    // Track inspection may still be in progress immediately after a skip.
    if (!track().format && !current().artist) {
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
      nowPlaying.querySelector('h2').after(retry);
    }
  }
  function playbackPosition() {
    const s = state();
    const delta = s.playing && player.ready ? (performance.now() - received) * s.rate : 0;
    return Math.min(s.duration || 0, audio.position ?? (s.position || 0) + delta);
  }
  function progress() {
    const s = state();
    const ms = playbackPosition();
    compact.update(ms, s);
    if (nowPlaying.open) full.update(ms, s);
  }
  setInterval(progress, 200);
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
    summary.replaceChildren(cover(item.id), info(item.title || 'Plastic Tree', artist(item)));
    document.title = item.title ? `${item.title} · Plastic Tree` : 'Plastic Tree';
    if (nowPlaying.open && item.id === state().id) {
      expanded.querySelector('.info').replaceWith(info(item.title, artist(item)));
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
  on('state', (s) => {
    received = performance.now();
    audio.update(s);
    footer.hidden = !s.id;
    if (s.id !== lastId) {
      lastId = s.id;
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

  async function preferences() {
    const body = panel('Settings', 'Loading…');
    const [{names}, caps, stats] = await Promise.all(
      ['devices', 'capabilities', 'stats'].map((cmd) => call(cmd))
    );
    if (!body.isConnected) return;
    const s = state();
    const setting = (name, key, options, parse = String) =>
      row(
        el('span', '', name),
        choice(name, options, s[key], (v) => call(key === 'muted' ? 'mute' : key, parse(v)))
      );
    const toggle = (name, key) => setting(name, key, {true: 'On', false: 'Off'}, (v) => v === 'true');
    const range = (name, key, min, max, step, format) => {
      const input = field(name, 0, 'range');
      Object.assign(input, {min, max, step, value: s[key]});
      const label = el('span', '', format(s[key]));
      input.oninput = () => {
        label.textContent = format(input.value);
        paint(input);
      };
      input.onchange = () => run(call, key, input.valueAsNumber);
      paint(input);
      return row(el('span', '', name), input, label);
    };
    body.replaceChildren(
      button('Play on', 'devices', outputs),
      button('Discord & Last.fm', 'person', () => integrations(preferences)),
      motion.setting(),
      setting('Server device', 'device', {
        '': 'System default',
        ...Object.fromEntries(names.map((n) => [n, n]))
      }),
      range('Volume', 'volume', 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`),
      toggle('Mute', 'muted'),
      range('Speed', 'rate', 0.5, 2, 0.05, (v) => `${v}×`),
      range('Crossfade', 'crossfade', 0, 12000, 250, (v) => `${v / 1000}s`),
      setting('ReplayGain', 'normalization', {off: 'Off', track: 'Track', album: 'Album'}),
      toggle('Stop after queue', 'stopAfterQueue')
    );
    if (caps.pitchCompensation) body.append(toggle('Preserve pitch', 'pitchCompensation'));
    if (s.audioTracks > 1)
      body.append(
        setting(
          'Audio stream',
          'audioTrack',
          Object.fromEntries(Array.from({length: s.audioTracks}, (_, i) => [i, `Stream ${i + 1}`])),
          Number
        )
      );
    if (s.id) body.append(button('Playback tools', 'timer', tools));
    body.append(
      el('h3', '', 'Library'),
      el(
        'small',
        '',
        `${stats.tracks} songs · ${stats.favorites} favorites · ${stats.plays} plays · ${Math.round(stats.listenedMs / 60000)} min listened`
      ),
      button('Rescan library', 'refresh', async () => {
        await call('rescan');
        notify('Scanning library…');
      })
    );
  }
  async function tools() {
    const s = state();
    const body = panel('Playback tools');
    const finish = async (cmd, value) => {
      await call(cmd, value);
      close();
    };
    const start = field('Start seconds', Math.max(0, s.loopStart) / 1000, 'number');
    const end = field('End seconds', (s.loopEnd > 0 ? s.loopEnd : s.duration) / 1000, 'number');
    const minutes = field('Minutes', 30, 'number');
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
        button('Start', 'timer', () => finish('sleep', Math.round(minutes.value * 60)))
      ),
      row(
        button('End of track', '', () => finish('sleep', 'end')),
        button('Cancel timer', '', () => finish('sleep', 0))
      ),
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
      await tools();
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
