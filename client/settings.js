import {action, button, call, choice, el, field, icon, player, row, run, state, notify, loading, whileLoading} from './ui.js';
import {downloads} from './downloads.js';
import {integrations} from './integrations.js';
import {reconnect} from './offline.js';

function group(title, ...controls) {
  return el('section', 'settings-group', el('h3', '', title), el('div', 'settings-card panel', ...controls));
}

function toggle(label, value, change) {
  const control = button('', '', async () => {
    control.disabled = true;
    const next = control.getAttribute('aria-checked') !== 'true';
    try {
      await change(next);
      control.setAttribute('aria-checked', String(next));
    } finally {
      control.disabled = false;
    }
  }, 'settings-switch');
  control.setAttribute('role', 'switch');
  control.setAttribute('aria-label', label);
  control.setAttribute('aria-checked', String(!!value));
  return row(el('span', '', label), control);
}

function slider(label, key, min, max, step, format) {
  const input = field(label, 0, 'range');
  Object.assign(input, {min, max, step, value: state()[key]});
  const value = el('output');
  const update = () => {
    value.textContent = format(input.valueAsNumber);
    input.setAttribute('aria-valuetext', value.textContent);
    input.style.setProperty('--progress', ((input.valueAsNumber - min) / (max - min)) * 100 + '%');
  };
  input.oninput = update;
  input.onchange = () => run(async () => {
    try { await call(key, input.valueAsNumber); }
    catch (error) {
      input.value = state()[key];
      update();
      throw error;
    }
  });
  update();
  return el('label', 'settings-slider', el('span', '', label), input, value);
}

function select(label, key, options, parse = String) {
  return row(el('span', '', label), choice(label, options, state()[key], v => call(key, parse(v))));
}

function aboutMe(body) {
  const note = `i made plastictree because apparently it's easier to write an entire music player than to find one i like.

i've spent an unreasonable amount of time switching between music players, finding something i absolutely love about one and something i absolutely hate about the same one. at some point i just went fuck it, i'll make my own.

so here we are.

i love music. like, a lot. sometimes i'll sit through an entire album doing absolutely nothing, just staring at the artwork and reading the lyrics. i wanted to build something that made that experience a little more beautiful.

also i wanted to listen to the music sitting on my laptop while lying in bed with my phone. that was a pretty big motivation too.

plastictree is something i use myself, every single day. half the features exist because i was listening to music at 3 in the morning and thought "wouldn't it be cool if..."

there's a good chance something is broken. there's an even better chance i'm aware of it and currently working on something completely unrelated because i found it more interesting.

anyways, if you're using something i made to listen to something you love, that's a pretty fucking cool feeling for me.

enjoy the music.`;

  const links = el('p', 'about-links');
  for (const [label, href] of [
    ['github', 'https://github.com/helloitshecker'],
    ['source code', 'https://github.com/helloitshecker/plastictree'],
    ['website', 'https://iamhecker.dev']
  ]) {
    const link = el('a', '', label);
    Object.assign(link, {href, target: '_blank', rel: 'noopener noreferrer'});
    if (links.childElementCount) links.append(' · ');
    links.append(link);
  }
  body.classList.add('about-me');
  body.append(
    el('h3', '', "hey, i'm hecker."),
    ...note.split('\n\n').map(text => el('p', '', text)),
    el('strong', '', '— hecker'),
    links,
    el('em', '', "and yes, it's a radiohead reference.")
  );
}

export function openSettings({motion, outputs, tools, library}) {
  const dialog = el('dialog', 'settings-window');
  dialog.setAttribute('aria-label', 'Settings');
  const mobile = matchMedia('(max-width: 760px)').matches;
  const dismiss = () => dialog.close();
  const sidebar = el('div', 'settings-sidebar');
  sidebar.setAttribute('role', 'navigation');
  sidebar.setAttribute('aria-label', 'Settings pages');
  const title = el('h2');
  title.id = 'settings-title';
  const pane = el('section', 'settings-scroll');
  pane.setAttribute('aria-labelledby', title.id);
  const heading = el('div', 'settings-heading', title, action(mobile ? 'Back' : 'Close settings', mobile ? 'arrow_back' : 'close', dismiss));
  dialog.append(el('div', 'settings-brand', icon('settings'), 'Settings'), heading, sidebar, pane);
  const offline = player.offline;
  const pages = [
    ['Playback', 'play_circle', playback],
    ['Devices', 'devices', devices],
    ['Library', 'library_music', collection],
    ['Offline', 'headphones', saved],
    ['Accounts', 'person', integrations],
    ['Tools', 'timer', playbackTools],
    ['About Me', 'forest', aboutMe]
  ].filter(([, , render]) => !offline || [playback, saved, playbackTools, aboutMe].includes(render));
  const links = pages.map(([name, symbol], index) => {
    const link = button(name, symbol, () => show(index));
    link.onkeydown = event => {
      const keys = {ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: pages.length - 1};
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      const next = (keys[event.key] + pages.length) % pages.length;
      links[next].focus();
      run(show, next);
    };
    return link;
  });
  async function show(index) {
    const [name, , render] = pages[index];
    links.forEach((link, i) => link.setAttribute('aria-current', i === index ? 'page' : 'false'));
    title.textContent = name;
    const body = el('div', 'settings-page');
    pane.replaceChildren(body);
    pane.scrollTop = 0;
    try {
      const pending = render(body);
      if (!body.childElementCount) await whileLoading(body, pending, 'Loading…');
      else await pending;
    } catch (error) {
      body.append(el('small', '', error.message), button('Try again', 'refresh', () => show(index)));
    }
  }
  sidebar.append(...links);
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)
      dismiss();
  });
  dialog.addEventListener('close', () => {
    player.removeEventListener('offline', dismiss);
    dialog.remove();
    if (mobile && history.state?.settings) history.back();
  }, {once: true});
  player.addEventListener('offline', dismiss);
  document.body.append(dialog);
  dialog.showModal();
  if (mobile && !history.state?.settings) history.pushState({...history.state, settings: true}, '');
  links[0].focus();
  run(show, 0);

  async function playback(body) {
    const s = state();
    const sound = group('Sound',
      slider('Volume', 'volume', 0, 1, .01, v => Math.round(v * 100) + '%'),
      toggle('Mute', s.muted, v => call('mute', v)),
      slider('Speed', 'rate', .5, 2, .05, v => v + '×'));
    body.append(sound);
    if (offline) return body.append(group('Display', motion.setting()));
    body.append(group('Transitions',
      slider('Crossfade', 'crossfade', 0, 12000, 250, v => v ? v / 1000 + ' s' : 'Off'),
      toggle('Stop after queue', s.stopAfterQueue, v => call('stopAfterQueue', v))),
      group('Display', motion.setting()));
    const card = sound.lastElementChild;
    card.append(select('ReplayGain', 'normalization', {off: 'Off', track: 'Track', album: 'Album'}));
    if (s.audioTracks > 1) card.append(select('Audio stream', 'audioTrack',
      Object.fromEntries(Array.from({length: s.audioTracks}, (_, i) => [i, 'Stream ' + (i + 1)])), Number));
    const caps = await call('capabilities');
    if (caps.pitchCompensation)
      card.append(toggle('Preserve pitch', s.pitchCompensation, v => call('pitchCompensation', v)));
  }

  async function devices(body) {
    const list = el('div', 'panel device-list');
    body.append(group('Play on', list));
    outputs(list);
    const {names} = await call('devices');
    body.append(group('Server output', select('Server device', 'device', {
      '': 'System default', ...Object.fromEntries(names.map(name => [name, name]))
    })));
  }

  async function collection(body) {
    const stats = await call('stats');
    const tiles = el('div', 'settings-stats');
    for (const [name, count] of [['Songs', stats.tracks], ['Favorites', stats.favorites],
      ['Plays', stats.plays], ['Minutes listened', Math.round(stats.listenedMs / 60000)]]) {
      tiles.append(el('div', '', el('strong', '', count.toLocaleString()), el('small', '', name)));
    }
    body.append(tiles, group('Music library', button('Rescan library', 'refresh', async () => {
      await call('rescan');
      notify(loading('Scanning library…'));
    })));
  }

  async function saved(body) {
    const summary = el('small', '', loading('Checking storage…'));
    body.append(group('On this device', summary, button('Offline library', 'library_music', () => {
      dismiss();
      library();
    })));
    if (offline) body.append(button('Reconnect to server', 'refresh', reconnect, 'primary'));
    else body.append(group('Downloads', toggle('Save streamed songs', downloads.enabled, value => {
      downloads.enabled = value;
      if (value) navigator.storage?.persist?.().catch(() => {});
    }), el('small', '', 'Keep complete songs on this device for offline playback.')));
    const songs = await downloads.list().catch(() => null);
    const bytes = songs?.reduce((sum, song) => sum + song.size, 0);
    summary.textContent = songs
      ? songs.length + ' saved · ' + (bytes / 1048576).toFixed(1) + ' MB'
      : 'Storage unavailable';
  }

  function playbackTools(body) {
    if (!state().id) return body.append(el('small', '', 'Select a song to use playback tools.'));
    body.classList.add('panel', 'settings-tools');
    return tools(body);
  }
}
