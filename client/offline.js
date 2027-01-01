import {downloads} from './downloads.js';
import {player, state, notify, song, close} from './ui.js';

let audio, emit, current, order = [];
const library = new Map();

export function setupOffline(output) {
  audio = output;
  document.addEventListener('downloadschange', async () => {
    if (!player.offline) return;
    const items = await downloads.list();
    library.clear();
    for (const item of items) library.set(item.id, item);
    order = order.filter(id => library.has(id));
    emit('library', {tracks: items});
    if (!library.has(current.id)) select(order[0], false);
  });
}

export function reconnect() {
  // Reauthenticate and take fresh server snapshots. Never upload offline transport commands.
  location.reload();
}

export function playSaved(items, id, continuing = false) {
  const before = state();
  if (!player.offline) {
    const keep = continuing && audio.playable === id;
    const position = keep ? audio.position ?? before.position : 0;
    if (!keep) audio.close();
    emit = player.useLocal(command);
    current = {
      offline: true, output: 'browser', volume: before.volume ?? .7, muted: before.muted ?? false,
      rate: before.rate || 1, repeat: before.repeat || 'off', shuffle: before.shuffle || false,
      pitchCompensation: before.pitchCompensation ?? true, audioTrack: 0, audioTracks: 1
    };
    for (const item of items) library.set(item.id, item);
    // A file may be playable a moment before its storage transaction completes.
    if (keep && !library.has(id)) library.set(id, {...song(id), duration: before.duration, version: before.fileVersion});
    order = [...library.keys()];
    close();
    document.querySelector('#login').close();
    emit('library', {tracks: [...library.values()]});
    emit('output', {target: 'browser', here: true, offline: true});
    select(id, keep ? before.playing : true, position);
    emit('offline', {});
  } else {
    order = items.map(item => item.id);
    select(id, true);
  }
  return audio.unlock();
}

function update(values) {
  current = {...current, position: audio.position ?? current.position, ...values};
  current.effectiveVolume = current.volume;
  current.status = current.playing ? 'Playing' : 'Paused';
  emit('state', current);
}

function select(id, playing, position = 0) {
  const item = library.get(id);
  if (id && !item) throw new Error('This song is not saved on this device.');
  if (id && id === current.id) audio.preview('seek', position);
  update({id, position, playing: !!item && playing, duration: item?.duration || 0,
    fileVersion: item?.version, seekable: !!item});
  emit('track', item || {});
}

function advance(direction, automatic = false) {
  if (!order.length) return;
  if (automatic && current.repeat === 'one') return select(current.id, true);
  const index = order.indexOf(current.id);
  let next = index + direction;
  if (current.shuffle && order.length > 1) next = index + 1 + Math.floor(Math.random() * (order.length - 1));
  else if (automatic && next >= order.length && current.repeat !== 'all') return select(current.id, false);
  select(order[(next + order.length) % order.length], true);
}

async function command(cmd, value) {
  switch (cmd) {
    case 'state': return current;
    case 'profile': return library.get(value) || {};
    case 'art': {
      const id = value?.id || current.id;
      return {id, jpeg: await downloads.art(id)};
    }
    case 'playList':
      order = value.filter(id => library.has(id));
      return select(order[0], true);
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
    case 'mute': return update({muted: value});
    case 'volume':
    case 'rate':
    case 'repeat':
    case 'shuffle': return update({[cmd]: value});
    default: throw new Error('Reconnect to the server to use this feature.');
  }
}
