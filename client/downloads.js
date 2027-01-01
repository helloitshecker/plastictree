// Audio and metadata share a transaction. Listing the library never loads the audio.
let database;
function open() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('plastictree-downloads', 1);
    request.onupgradeneeded = () => {
      for (const name of ['songs', 'audio', 'art', 'lyrics']) request.result.createObjectStore(name);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return database;
}

async function transaction(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    tx.onabort = () => reject(tx.error || new Error('Storage unavailable'));
    tx.onerror = () => reject(tx.error || new Error('Storage unavailable'));
    const request = work(name => tx.objectStore(name));
    tx.oncomplete = () => resolve(request?.result);
  });
}

const read = (name, id) => transaction([name], 'readonly', store => store(name).get(id));
const changed = () => document.dispatchEvent(new Event('downloadschange'));
const stores = ['songs', 'audio', 'art', 'lyrics'];
let enabled = true;
try { enabled = localStorage.getItem('save-music') !== 'off'; } catch {}

export const downloads = {
  get enabled() { return enabled; },
  set enabled(value) {
    enabled = value;
    try { localStorage.setItem('save-music', value ? 'on' : 'off'); } catch {}
  },
  async list() {
    const songs = await transaction(['songs'], 'readonly', store => store('songs').getAll());
    return songs.sort((a, b) => b.saved - a.saved);
  },
  async audio(id, version) {
    if (version && (await read('songs', id))?.version !== version) return;
    return read('audio', id);
  },
  art: id => read('art', id),
  lyrics: id => read('lyrics', id),
  async save(item, blob, jpeg, lyrics) {
    if (!enabled) return false;
    await transaction(stores, 'readwrite', store => {
      store('songs').put({...item, size: blob.size, saved: Date.now(), art: !!jpeg}, item.id);
      store('audio').put(blob, item.id);
      for (const [key, value] of [['art', jpeg], ['lyrics', lyrics]]) {
        if (value) store(key).put(value, item.id);
        else store(key).delete(item.id);
      }
    });
    changed();
    return true;
  },
  async saveLyrics(id, version, lyrics) {
    await transaction(['songs', 'lyrics'], 'readwrite', store => {
      const request = store('songs').get(id);
      request.onsuccess = () => {
        if (request.result && request.result.version === version) store('lyrics').put(lyrics, id);
      };
    });
  },
  async remove(id) {
    await transaction(stores, 'readwrite', store => {
      for (const name of stores) {
        if (id) store(name).delete(id);
        else store(name).clear();
      }
    });
    changed();
  }
};
