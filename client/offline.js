import {downloads} from './downloads.js';
import {player, state, notify, song, close} from './ui.js';

let audio, emit, current, timer;
let order = [], queue = [], history = [], edited = false;
const library = new Map();
const saved = id => library.has(id);
const publish = () => emit('queue', {ids: queue.slice()});

export function setupOffline(output) {
  audio = output;
  document.addEventListener('visibilitychange', checkDeadline);
  window.addEventListener('pageshow', checkDeadline);
  document.addEventListener('downloadschange', async () => {
    if (!player.offline) return;
    const items = await downloads.list();
    library.clear();
    for (const item of items) library.set(item.id, item);
    order = order.filter(saved);
    queue = queue.filter(saved);
    history = history.filter(saved);
    emit('library', {tracks: items});
    if (current.id && !saved(current.id)) select(queue.shift() ?? order[0], false);
    publish();
  });
}

export function reconnect() {
  // Reauthenticate and take fresh server snapshots. Never upload offline transport commands.
  location.reload();
}

function enter(items, keep) {
  const before = state();
  const position = keep ? audio.position ?? before.position : 0;
  if (!keep) audio.close();
  for (const item of items) library.set(item.id, item);
  // A file may be playable a moment before its storage transaction completes.
  if (keep && !saved(before.id))
    library.set(before.id, {...song(before.id), duration: before.duration, version: before.fileVersion});
  order = [...library.keys()];
  queue = (player.snapshots.queue?.ids || []).filter(saved);
  edited = queue.length > 0;
  emit = player.useLocal(command);
  current = {
    offline: true, output: 'browser', volume: before.volume ?? .7, muted: before.muted ?? false,
    rate: before.rate || 1, repeat: before.repeat || 'off', shuffle: before.shuffle || false,
    pitchCompensation: before.pitchCompensation ?? true, audioTrack: 0, audioTracks: 1,
    sleepDeadline: keep ? before.sleepDeadline || 0 : 0, sleepAtEnd: keep && !!before.sleepAtEnd
  };
  close();
  document.querySelector('#login').close();
  emit('library', {tracks: [...library.values()]});
  emit('output', {target: 'browser', here: true, offline: true});
  if (keep) {
    if (!queue.length) queue = order.slice(order.indexOf(before.id) + 1);
    select(before.id, before.playing, position);
    checkDeadline();
  }
  publish();
}

// Explicit local controls can take over a complete file during reconnect.
export async function useSavedControls() {
  if (player.offline || player.ready) return;
  const items = await downloads.list().catch(error => {
    if (audio.playable && audio.playable === state().id) return [];
    throw error;
  });
  if (player.offline || player.ready) return;
  const keep = !!state().id && audio.playable === state().id;
  enter(items, keep);
  if (!keep) select(undefined, false);
  emit('offline', {});
}

export function playSaved(items, id, all = items, replace = true) {
  const entering = !player.offline;
  if (entering) enter(all, false);
  if (replace || !edited || !queue.length) {
    edited = false;
    order = items.map(item => item.id).filter(saved);
    history = [];
    queue = order.slice(order.indexOf(id) + 1);
    if (current.shuffle) shuffle(queue);
  }
  select(id, true);
  publish();
  if (entering) emit('offline', {});
  return audio.unlock();
}

function update(values) {
  current = {...current, position: audio.position ?? current.position, ...values};
  current.effectiveVolume = current.volume;
  current.status = current.playing ? 'Playing' : 'Paused';
  emit('state', current);
}

function checkDeadline() {
  if (!current?.sleepDeadline) return false;
  clearTimeout(timer);
  const remaining = current.sleepDeadline - Date.now();
  if (remaining > 0) {
    timer = setTimeout(checkDeadline, remaining);
    return false;
  }
  audio.preview('pause');
  update({sleepDeadline: 0, playing: false});
  return true;
}

function sleep(value) {
  if (value !== 'end' && (!Number.isInteger(value) || value < 0 || value > 86400))
    throw new Error('Choose a timer up to 24 hours.');
  clearTimeout(timer);
  update({sleepAtEnd: value === 'end', sleepDeadline: value > 0 ? Date.now() + value * 1000 : 0});
  checkDeadline();
}

function select(id, playing, position = 0) {
  const item = library.get(id);
  if (id && !item) throw new Error('This song is not saved on this device.');
  if (id && id === current.id) audio.preview('seek', position);
  update({id, position, playing: !!item && playing, duration: item?.duration || 0,
    fileVersion: item?.version, seekable: !!item});
  emit('track', item || {});
}

function shuffle(ids) {
  for (let n = ids.length; n > 1; n--) {
    const i = Math.floor(Math.random() * n);
    [ids[n - 1], ids[i]] = [ids[i], ids[n - 1]];
  }
}

function jump(index) {
  if (!queue[index]) throw new Error('Queue changed. Try again.');
  if (current.id) history.push(current.id);
  if (history.length > 2000) history.shift();
  select(queue.splice(0, index + 1).at(-1), true);
  publish();
}

function advance(direction, automatic = false) {
  if (automatic) {
    if (!current.playing || checkDeadline()) return;
    if (current.sleepAtEnd) {
      current.sleepAtEnd = false;
      return select(current.id, false);
    }
    if (current.repeat === 'one') return select(current.id, true);
  }
  if (direction < 0) {
    const index = order.indexOf(current.id);
    const previous = history.pop() ?? (index > 0 ? order[index - 1] : order.at(-1));
    if (!previous) return;
    if (current.id) queue.unshift(current.id);
    select(previous, true);
    return publish();
  }
  if (!queue.length) {
    if (!order.length || (automatic && current.repeat !== 'all')) return select(current.id, false);
    queue = order.slice();
    if (current.shuffle) shuffle(queue);
  }
  jump(0);
}

async function command(cmd, value) {
  switch (cmd) {
    case 'state': return current;
    case 'profile': return library.get(value) || {};
    case 'art': {
      const id = value?.id || current.id;
      return {id, jpeg: await downloads.art(id)};
    }
    case 'sleep': return sleep(value);
    case 'sleepExpired': return checkDeadline();
    case 'enqueue':
    case 'playNext':
    case 'playList': {
      const ids = Array.isArray(value) ? value : [value];
      if (!ids.length || !ids.every(saved)) throw new Error('Only downloaded songs can be queued offline.');
      if (cmd === 'playList') return playSaved(ids.map(id => library.get(id)), ids[0]);
      edited = true;
      if (cmd === 'playNext') queue.unshift(...ids);
      else queue.push(...ids);
      return publish();
    }
    case 'queueMove':
      if (value.expected && (queue.length !== value.expected.length ||
          queue.some((id, i) => id !== value.expected[i]))) throw new Error('Queue changed. Try again.');
      if (!queue[value.from] || !queue[value.to]) throw new Error('Queue changed. Try again.');
      edited = true;
      queue.splice(value.to, 0, queue.splice(value.from, 1)[0]);
      return publish();
    case 'remove':
      if (queue[value]) {
        edited = true;
        queue.splice(value, 1);
      }
      return publish();
    case 'clear':
      queue = [];
      history = [];
      return publish();
    case 'queueShuffle':
      edited = true;
      shuffle(queue);
      return publish();
    case 'jump':
      jump(value);
      return audio.unlock();
    case 'select': return select(value, true);
    case 'next': return advance(1);
    case 'previous': return advance(-1);
    case 'ended': return advance(1, true);
    case 'unavailable':
      notify('This offline copy is unavailable. Remove it and stream the song again.');
      return select(undefined, false);
    case 'stop': return select(current.id, false);
    case 'toggle':
    case 'play':
    case 'pause': {
      const playing = cmd === 'toggle' ? !current.playing : cmd === 'play';
      if (playing) await audio.unlock();
      return update({playing});
    }
    case 'seek':
    case 'seekBy': {
      const offset = cmd === 'seekBy' ? audio.position ?? current.position : 0;
      const position = Math.max(0, Math.min(current.duration, offset + value));
      audio.preview('seek', position);
      return update({position});
    }
    case 'shuffle':
      if (value) shuffle(queue);
      else {
        const rank = new Map(order.map((id, index) => [id, index]));
        queue.sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity));
      }
      publish();
      return update({shuffle: value});
    case 'mute': return update({muted: value});
    case 'volume':
    case 'rate':
    case 'repeat': return update({[cmd]: value});
    default: throw new Error('Reconnect to the server to use this feature.');
  }
}
