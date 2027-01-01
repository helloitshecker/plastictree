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
  close,
  confirmAction,
  catalog
} from './ui.js';
import {setupPlayer} from './player.js';
import {downloads} from './downloads.js';
import {playSaved, reconnect} from './offline.js';
import './theme.js';

const main = $('main'),
  content = $('#content'),
  filters = $('#filters');
const settings = setupPlayer({navigate, menu, favorite});
const tabs = ['Songs', 'Offline', 'Albums', 'Artists', 'Playlists', 'Favorites', 'Genres', 'History'];
const groupKeys = {Albums: 'album', Artists: 'artist', Genres: 'genre'};
const nav = {Home: 'home', Search: 'search', Library: 'library_music', Queue: 'queue_music'};
const links = Object.entries(nav).map(([name, symbol]) => button(name, symbol, () => navigate(name)));
$('nav').append(el('div', 'brand', icon('forest')), ...links);
let page = 'Home',
  tab = 'Songs',
  detail,
  query = {},
  sort = 'title',
  revision = 0;
let searchTimer, refreshTimer, refreshTop;

function navigate(name, section, view, restore = false) {
  clearTimeout(searchTimer);
  clearTimeout(refreshTimer);
  if (!restore && (name !== page || view || detail || (section && section !== tab))) {
    history.replaceState({page, tab, detail, query, sort}, '');
    history.pushState({page: name, tab: section || tab, detail: view, query, sort}, '');
  }
  page = name;
  if (section) tab = section;
  detail = view;
  main.scrollTop = 0;
  links.forEach((link, i) =>
    link.setAttribute('aria-current', Object.keys(nav)[i] === page ? 'page' : 'false')
  );
  $('#heading').replaceChildren(
    ...(detail ? [action('Back', 'arrow_back', () => history.back())] : []),
    el('h1', '', player.offline && page !== 'Search' ? 'Offline' : (isArtistPage() ? 'Artist' : detail?.title || page))
  );
  const tools = $('#tools');
  tools.replaceChildren();
  if (page !== 'Search')
    tools.append(button('Search music', 'search', () => navigate('Search'), 'search-link'));
  tools.append(settings);
  filters.replaceChildren();
  content.replaceChildren();
  if (!player.offline && !detail && page === 'Library') {
    const chips = row(
      ...tabs.map((name) => button(name, '', () => navigate('Library', name), name === tab ? 'selected' : ''))
    );
    chips.classList.add('tabs');
    filters.append(chips);
    chips.querySelector('.selected').scrollIntoView({inline: 'nearest', block: 'nearest'});
  }
  if (!detail && page === 'Search') searchBox();
  run(render);
}
window.addEventListener('popstate', ({state: route}) => {
  if (!route) return;
  close();
  query = route.query;
  sort = route.sort;
  navigate(route.page, route.tab, route.detail, true);
});

function searchBox() {
  const input = field('Search songs, artists, albums…', query.text, 'search');
  const search = row(icon('search'), input, ...(player.offline ? [] : [action('Filters', 'filter_list', filterDialog)]));
  search.classList.add('search');
  filters.append(search);
  input.oninput = () => {
    query.text = input.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => run(render), 180);
  };
  input.focus();
}

function filterDialog() {
  const body = panel('Search filters');
  const fields = {};
  for (const key of [
    'artist',
    'album',
    'albumartist',
    'genre',
    'date',
    'composer',
    'folder',
    'extension',
    'minRating',
    'minDuration',
    'maxDuration'
  ]) {
    const label =
      {
        albumartist: 'Album artist',
        minRating: 'Minimum rating (0–5)',
        minDuration: 'Minimum seconds',
        maxDuration: 'Maximum seconds'
      }[key] || key[0].toUpperCase() + key.slice(1);
    const scale = key.endsWith('Duration') ? 1000 : 1;
    const input = field(
      label,
      query[key] == null ? '' : scale === 1000 ? query[key] / scale : query[key],
      /^(min|max)/.test(key) ? 'number' : 'text'
    );
    fields[key] = () => (input.type === 'number' ? input.valueAsNumber * scale : input.value.trim());
    body.append(input);
  }
  for (const key of ['favorite', 'unplayed']) {
    const values = {'': 'Any', true: 'Yes'};
    if (key === 'favorite') values.false = 'No';
    const select = choice(key, values, query[key] ?? '', () => {});
    body.append(row(key === 'favorite' ? 'Favorite' : 'Unplayed', select));
    fields[key] = () => (select.value === '' ? '' : select.value === 'true');
  }
  body.append(
    row(
      button('Reset', '', () => {
        query = {};
        close();
        navigate('Search');
      }),
      button(
        'Apply',
        'check',
        () => {
          for (const [key, get] of Object.entries(fields)) {
            const value = get();
            if (value === '' || Number.isNaN(value)) delete query[key];
            else query[key] = value;
          }
          close();
          run(render);
        },
        'primary'
      )
    )
  );
}

const empty = (message) => el('p', 'empty', message);
const section = (title, section) =>
  row(
    el('h2', '', title),
    button('See all', 'arrow_forward', () => navigate('Library', section), 'link')
  );
const ids = (items) => items.map((item) => item.id);
function mix(list) {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function hero() {
  const count = catalog.size;
  const shuffle = button(
    'Shuffle play',
    'shuffle',
    () => call('playList', mix(catalog.keys()).slice(0, 2000)),
    'primary'
  );
  shuffle.disabled = !count;
  return el(
    'section',
    'hero',
    row(icon('auto_awesome'), 'QUICK PLAY'),
    el('h2', '', 'Library mix'),
    el(
      'p',
      '',
      count
        ? `${count.toLocaleString()} song${count === 1 ? '' : 's'} in your library`
        : 'Your music, on shuffle'
    ),
    row(
      shuffle,
      button('Favorites', 'favorite', () => navigate('Library', 'Favorites'), 'glass')
    )
  );
}

function groupCard(group, key, filter = {}) {
  const title = group.name || `Unknown ${key}`;
  const card = button('', '', () => navigate(page, tab, {title, filter: {...filter, [key]: group.name}}), 'card ' + key);
  card.append(cover(group.id, 448), info(title, `${group.count} song${group.count === 1 ? '' : 's'}`));
  return card;
}

function songRow(item, play, extra = [], options = () => menu(song(item.id))) {
  const b = button('', '', play, 'track');
  b.append(cover(item.id), info(item.title, [artist(item), item.album].filter(Boolean).join(' · ')));
  const node = el(
    'div',
    'song',
    b,
    ...extra,
    el('small', 'duration', time(item.duration)),
    action(`Options for ${item.title}`, 'more_vert', options)
  );
  node.dataset.id = item.id;
  node.classList.toggle('current', item.id === state().id);
  if (!item.duration) node.querySelector('.duration').hidden = true;
  return node;
}

function tracks(items) {
  return el('div', 'songs', ...items.map((item) => songRow(item, () => call('select', item.id))));
}
async function home(version) {
  content.replaceChildren(hero());
  if (!player.ready || !catalog.size) return;
  const [albums, recent] = await Promise.all([
    call('groups', {by: 'album', limit: 12}),
    call('search', {sort: 'lastPlayed', desc: true, limit: 10})
  ]);
  if (version !== revision) return;
  for (const item of recent.items) catalog.set(item.id, item);
  if (albums.items.length)
    content.append(
      section('Albums', 'Albums'),
      el('div', 'shelf', ...albums.items.map((g) => groupCard(g, 'album')))
    );
  const played = recent.items.filter((t) => t.lastPlayed);
  content.append(
    section(played.length ? 'Recently played' : 'Songs', played.length ? 'History' : 'Songs'),
    tracks(played.length ? played : recent.items)
  );
}

function artistPage(name, id) {
  const banner = cover(id, 800);
  banner.classList.add('artist-banner');
  const portrait = cover(id, 448);
  portrait.classList.add('artist-portrait');
  const credits = el('div', 'artist-credits');
  const bio = el('p', 'artist-bio', 'Loading biography…');
  const page = el('section', 'artist-page',
    el('div', 'artist-hero', banner, portrait, el('h2', '', name)), bio, credits);
  function link(label, href) {
    const anchor = el('a', '', label);
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    credits.append(anchor);
  }
  function photo(target, url) {
    if (!url) return;
    const img = el('img');
    img.referrerPolicy = 'no-referrer';
    img.alt = '';
    img.onload = () => target.replaceChildren(img);
    img.src = url;
  }
  link('Last.fm', 'https://www.last.fm/music/' + encodeURIComponent(name));
  call('online', {kind: 'artist', name}).catch(() => ({})).then(data => {
    if (!page.isConnected) return;
    photo(portrait, data.portrait || data.photo || data.banner);
    photo(banner, data.banner || data.concert || data.photo || data.portrait);
    if (data.bio) {
      // Decode character references only. Remote markup never enters the page.
      const decoder = el('textarea');
      decoder.innerHTML = data.bio.replaceAll('<', '&lt;');
      bio.textContent = decoder.value;
    } else bio.textContent = data.summary || 'No biography available.';
    if (data.wiki && !data.bio) link('Wikipedia · CC BY-SA', data.wiki);
    function credit(url, label) {
      const file = new URL(url).pathname.split('/');
      const filename = file.includes('thumb') ? file.at(-2) : file.at(-1);
      link(label, 'https://en.wikipedia.org/wiki/File:' + filename);
    }
    if (data.photo && (!data.portrait || !data.banner)) credit(data.photo, 'Photo credits');
    if (data.concert) credit(data.concert, 'Banner credits');
    if (bio.scrollHeight > bio.clientHeight + 1) {
      const toggle = button('Read more', '', () => {
        const open = bio.classList.toggle('full');
        toggle.setAttribute('aria-expanded', open);
        toggle.textContent = open ? 'Show less' : 'Read more';
      });
      toggle.setAttribute('aria-expanded', 'false');
      credits.prepend(toggle);
    }
  });
  return page;
}

function isArtistPage() {
  return detail?.filter?.artist && detail.filter.album === undefined && !detail.allSongs;
}

async function artistLibrary(version) {
  const {artist: name} = detail.filter;
  const ranked = el('div', 'songs artist-top');
  const albums = el('div', 'grid');
  let request = 0;
  async function updateTop() {
    const current = ++request;
    const {items} = await call('search', {artist: name, sort: 'plays', desc: true, limit: 5});
    if (version !== revision || current !== request) return;
    const top = items.filter(item => item.plays > 0);
    ranked.replaceChildren(...top.map((item, index) => {
      catalog.set(item.id, item);
      const count = el('small', 'play-count', item.plays.toLocaleString() + (item.plays === 1 ? ' play' : ' plays'));
      const node = songRow(item, () => call('playList', ids(top.slice(index))), [count]);
      node.prepend(el('span', 'rank', String(index + 1)));
      return node;
    }));
    if (!top.length) ranked.append(el('small', '', 'Your most-played songs will appear here as you listen.'));
  }
  const load = offset => call('groups', {by: 'album', artist: name, offset, limit: 2000});
  const [first] = await Promise.all([load(0), updateTop()]);
  if (version !== revision) return;
  if (!first.items.length) return content.replaceChildren(empty('No songs found for this artist.'));
  const all = button('All songs', 'arrow_forward', () =>
    navigate('Library', 'Artists', {title: name, filter: {artist: name}, allSongs: true}), 'link');
  content.replaceChildren(
    artistPage(name, first.items[0].id),
    row(el('h2', '', 'Your top 5'), all), ranked,
    row(el('h2', '', 'Albums'), el('small', '', first.total.toLocaleString())), albums
  );
  refreshTop = updateTop;
  let batch = first;
  while (batch.items.length && version === revision) {
    for (const group of batch.items) albums.append(groupCard(group, 'album', {artist: name}));
    if (albums.childElementCount >= batch.total) break;
    batch = await load(albums.childElementCount);
  }
}

function batchActions(getIds) {
  return row(
    button('Play all', 'play_arrow', async () => call('playList', await getIds()), 'primary'),
    action('Shuffle play', 'shuffle', async () => call('playList', mix(await getIds()))),
    action('Add all to queue', 'queue_music', async () => enqueue(await getIds()))
  );
}
const sorts = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  tracknumber: 'Track number',
  '-modified': 'Recently added',
  '-plays': 'Most played',
  '-lastPlayed': 'Recently played',
  '-rating': 'Top rated',
  '-duration': 'Longest'
};
async function results(version) {
  const by = !detail && page === 'Library' && groupKeys[tab];
  const order = detail?.filter?.album !== undefined ? 'tracknumber' : sort;
  const params = by
    ? {by}
    : {
        ...(detail?.filter || (page === 'Search' ? query : tab === 'Favorites' ? {favorite: true} : {})),
        sort: order.replace(/^-/, ''),
        desc: order.startsWith('-')
      };
  const load = (offset, limit) => call(by ? 'groups' : 'search', {...params, offset, limit});
  const result = await load(0, 80);
  if (revision !== version) return;
  const list = el('div', by ? 'grid' : 'songs');
  const append = (items) => {
    for (const item of items) {
      if (by) list.append(groupCard(item, by));
      else {
        catalog.set(item.id, item);
        const offset = list.childElementCount;
        list.append(
          songRow(item, async () => {
            if (!detail && page === 'Library' && tab === 'Songs') return call('select', item.id);
            const rest = await load(offset, 2000);
            if (rest.items[0]?.id !== item.id) return call('select', item.id);
            return call('playList', ids(rest.items));
          })
        );
      }
    }
  };
  append(result.items);
  const toolbar = row();
  toolbar.classList.add('toolbar');
  if (!by && result.total) {
    toolbar.append(batchActions(async () => ids((await load(0, 2000)).items)));
    if (result.total > 2000) toolbar.append(el('small', '', 'First 2,000 songs'));
  }
  toolbar.append(
    el(
      'small',
      '',
      `${result.total.toLocaleString()} ${by ? tab.toLowerCase() : result.total === 1 ? 'song' : 'songs'}`
    )
  );
  if (!by && detail?.filter?.album === undefined)
    toolbar.append(
      choice('Sort', sorts, sort, (key) => {
        sort = key;
        return render();
      })
    );
  if (page === 'Search')
    toolbar.append(button('Save smart playlist', 'playlist_add', () => saveDialog({query: params})));
  const more = button('Load more', 'expand_more', async () => {
    more.disabled = true;
    try {
      const next = await load(list.childElementCount, 80);
      if (version !== revision) return;
      append(next.items);
      more.hidden = list.childElementCount >= next.total || !next.items.length;
    } finally {
      more.disabled = false;
    }
  });
  more.hidden = result.total <= result.items.length;
  content.replaceChildren(toolbar, list, more);
  if (!result.total) content.append(empty('No matches found'));
  if (page === 'Search' && query.text === '69') {
    const jokes = await fetch('jokes.json').then((r) => r.json());
    if (version === revision)
      content.prepend(el('p', 'joke', jokes[Math.floor(Math.random() * jokes.length)]));
  }
}

function saveDialog(list) {
  const name = field('Playlist name', list.name);
  name.maxLength = 128;
  panel(
    list.id ? 'Rename playlist' : list.query ? 'New smart playlist' : 'New playlist',
    name,
    button(
      'Save',
      'check',
      async () => {
        if (!name.value.trim()) return name.focus();
        const latest = list.id ? await call('playlist', list.id) : list;
        await call('savePlaylist', {
          id: list.id,
          name: name.value.trim(),
          ...(latest.query ? {query: latest.query} : {ids: latest.ids})
        });
        close();
        notify('Playlist saved');
      },
      'primary'
    )
  );
  name.focus();
}
async function addToPlaylist(id) {
  const {items} = await call('playlists');
  panel(
    'Add to playlist',
    button('New playlist', 'add', () => saveDialog({ids: [id]})),
    ...items
      .filter((item) => !item.query)
      .map((item) =>
        button(item.name, 'playlist_play', async () => {
          const list = await call('playlist', item.id);
          await call('savePlaylist', {id: item.id, name: list.name, ids: [...list.ids, id]});
          close();
          notify('Added to playlist');
        })
      )
  );
}
async function playlists(version) {
  const {items} = await call('playlists');
  if (version !== revision) return;
  content.replaceChildren(button('New playlist', 'add', () => saveDialog({ids: []}), 'primary'));
  for (const item of items) {
    const b = button(
      '',
      item.query ? 'auto_awesome' : 'playlist_play',
      () => navigate('Library', 'Playlists', {title: item.name, id: item.id}),
      'collection'
    );
    b.append(info(item.name, item.query ? 'Smart playlist' : `${item.count} songs`));
    content.append(b);
  }
  if (!items.length)
    content.append(empty('Add songs from their options menu, or save a search as a smart playlist.'));
}

// Library snapshots only contain filenames. Fetch tags for the pages containing visible IDs.
let positions = new Map();
async function hydrate(entries, version) {
  const offsets = new Set(
    entries
      .filter((id) => positions.has(id) && !song(id).filename)
      .map((id) => Math.floor(positions.get(id) / 200) * 200)
  );
  for (const offset of offsets) {
    const {items} = await call('search', {offset, limit: 200});
    if (version !== revision) return;
    for (const item of items) catalog.set(item.id, item);
    for (const node of content.querySelectorAll('.song')) {
      const item = song(node.dataset.id);
      if (!item.filename || node.dataset.loaded) continue;
      node
        .querySelector('.info')
        .replaceWith(info(item.title, [artist(item), item.album].filter(Boolean).join(' · ')));
      const duration = node.querySelector('.duration');
      duration.textContent = time(item.duration);
      duration.hidden = !item.duration;
      node.dataset.loaded = 'true';
    }
  }
}

async function ordered(version) {
  const queue = page === 'Queue';
  const list = queue ? player.snapshots.queue : await call('playlist', detail.id);
  if (version !== revision) return;
  const toolbar = row();
  toolbar.classList.add('toolbar');
  const entries = list.ids;
  const playable = entries.filter((id) => catalog.has(id));
  if (queue) {
    if (state().id) content.replaceChildren(el('h3', '', 'Now playing'), tracks([song(state().id)]));
    else content.replaceChildren();
    content.append(el('h2', '', 'Up next'));
    if (entries.length)
      toolbar.append(
        button('Shuffle', 'shuffle', () => call('queueShuffle')),
        button('Save', 'playlist_add', () => saveDialog({ids: entries})),
        button('Clear', 'delete', () => confirmAction('Clear queue', () => call('clear')))
      );
  } else {
    content.replaceChildren();
    $('#heading h1').textContent = list.name;
    if (playable.length) toolbar.append(batchActions(() => playable));
    toolbar.append(
      action('Rename', 'edit', () => saveDialog(list)),
      action('Delete playlist', 'delete', () =>
        confirmAction('Delete playlist', async () => {
          await call('deletePlaylist', list.id);
          navigate('Library', 'Playlists');
        })
      )
    );
  }
  const rows = el('div', 'songs');
  content.append(toolbar, rows);
  if (!entries.length) content.append(empty(queue ? 'The queue is empty' : 'No songs in this playlist'));
  async function edit(from, to) {
    if (queue) return to === undefined ? call('remove', from) : call('queueMove', {from, to});
    const latest = await call('playlist', list.id);
    if (latest.ids[from] !== entries[from]) throw new Error('Playlist changed. Try again.');
    const [item] = latest.ids.splice(from, 1);
    if (to !== undefined) latest.ids.splice(to, 0, item);
    await call('savePlaylist', {id: list.id, name: latest.name, ids: latest.ids});
  }
  function append(id, i) {
    const extra = [];
    if (!list.query) {
      if (i) extra.push(action('Move up', 'keyboard_arrow_up', () => edit(i, i - 1)));
      if (i < entries.length - 1)
        extra.push(action('Move down', 'keyboard_arrow_down', () => edit(i, i + 1)));
      extra.push(action('Remove', 'close', () => edit(i)));
    }
    rows.append(
      songRow(
        song(id),
        () =>
          queue
            ? call('jump', i)
            : call(
                'playList',
                entries.slice(i).filter((id) => catalog.has(id))
              ),
        extra
      )
    );
  }
  let offset = 0;
  function more() {
    const batch = entries.slice(offset, offset + 100);
    batch.forEach((id) => append(id, offset++));
    loadMore.hidden = offset >= entries.length;
    return hydrate(queue ? [state().id, ...batch] : batch, version);
  }
  const loadMore = button('Load more', 'expand_more', more);
  content.append(loadMore);
  await more();
}

function savedOptions(item) {
  panel(item.title, el('small', '', `${artist(item)} · ${formatSize(item.size)} on this device`),
    button('Remove offline copy', 'delete', () =>
      confirmAction('Remove offline copy', () => downloads.remove(item.id))));
}

function formatSize(bytes) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

async function offlineLibrary(version) {
  const saved = await downloads.list().catch(() => null);
  if (version !== revision) return;
  const detached = player.offline || !player.ready;
  const items = saved || [];
  const size = items.reduce((sum, item) => sum + item.size, 0);
  const controls = row(el('small', '', `${items.length} saved · ${formatSize(size)}`));
  controls.classList.add('toolbar');
  if (detached) controls.append(button('Reconnect', 'refresh', reconnect));
  if (items.length) controls.append(action('Clear downloads', 'delete', () =>
    confirmAction('Remove all offline copies', () => downloads.remove())));
  content.replaceChildren(controls);
  if (!items.length) {
    content.append(empty(!saved ? 'Browser storage is unavailable.' : detached
      ? 'No songs saved on this device. Connect to the server to stream music.'
      : 'Choose this device under Play on. Songs are saved here when their downloads finish.'));
    return;
  }
  const terms = page === 'Search' ? (query.text || '').toLowerCase().split(/\s+/) : [];
  const matches = items.filter(item => {
    const text = `${item.title} ${artist(item)} ${item.album || ''}`.toLowerCase();
    return terms.every(term => text.includes(term));
  });
  if (!matches.length) return content.append(empty('No saved songs match your search.'));
  const play = (list, id) => playSaved(list, id);
  content.append(row(button('Play offline', 'play_arrow', () => play(matches, matches[0].id), 'primary'),
    action('Shuffle offline', 'shuffle', () => {
      const shuffled = mix(matches);
      return play(shuffled, shuffled[0].id);
    })));
  if (!player.offline) content.append(el('p', 'offline-note', 'Offline playback uses this device until you reconnect.'));
  const list = el('div', 'songs');
  for (const item of matches)
    list.append(songRow(item, () => play(matches, item.id), [], () => savedOptions(item)));
  content.append(list);
}

async function render() {
  const version = ++revision;
  refreshTop = undefined;
  if (player.offline || (!detail && page === 'Library' && tab === 'Offline') || (!player.ready && disconnected))
    return offlineLibrary(version);
  const feed = page === 'Home' && !detail;
  if (feed) await home(version);
  if (version !== revision) return;
  if (!player.ready || (!catalog.size && page !== 'Queue' && !(page === 'Library' && tab === 'Playlists'))) {
    if (!feed) content.replaceChildren();
    content.append(
      empty(
        player.ready
          ? 'No music yet. Add files to your music folder and rescan.'
          : 'Waiting for the music server…'
      )
    );
    if (player.ready) content.append(button('Rescan library', 'refresh', () => call('rescan'), 'primary'));
    return;
  }
  if (feed) return;
  if (page === 'Queue' || detail?.id) return ordered(version);
  if (page === 'Library' && tab === 'Playlists') return playlists(version);
  if (page === 'Library' && tab === 'History') {
    const {items} = await call('history');
    if (version !== revision) return;
    const list = el('div', 'songs');
    const more = button('Load more', 'expand_more', append);
    content.replaceChildren(
      items.length
        ? button('Clear history', 'delete', () => confirmAction('Clear history', () => call('clearHistory')))
        : empty('No listening history yet'),
      list,
      more
    );
    function append() {
      const batch = items.slice(list.childElementCount, list.childElementCount + 100);
      for (const {id} of batch) list.append(songRow(song(id), () => call('select', id)));
      more.hidden = list.childElementCount >= items.length;
      return hydrate(ids(batch), version);
    }
    return append();
  }
  if (isArtistPage()) return artistLibrary(version);
  await results(version);
}

async function favorite(id) {
  const profile = await call('profile', id);
  await call('favorite', {id, value: !profile.favorite});
}
async function enqueue(id, next = false) {
  await call(next ? 'playNext' : 'enqueue', id);
  notify(next ? 'Playing next' : 'Added to queue');
}
async function menu(item) {
  if (player.offline) return savedOptions(item);
  const {id, title} = item;
  const profile = await call('profile', id);
  const done = (fn) => async () => {
    await fn();
    close();
  };
  const rating = row(
    ...[1, 2, 3, 4, 5].map((n) =>
      action(
        `Rate ${n}`,
        profile.rating >= n ? 'star' : 'star_border',
        done(() => call('rating', {id, value: profile.rating === n ? 0 : n}))
      )
    )
  );
  panel(
    title,
    rating,
    ...(item.artist ? [button('View artist', 'person', done(() => {
      $('#now-playing').close();
      navigate('Library', 'Artists', {title: item.artist, filter: {artist: item.artist}});
    }))] : []),
    button(
      profile.favorite ? 'Remove from favorites' : 'Add to favorites',
      profile.favorite ? 'favorite' : 'favorite_border',
      done(() => favorite(id))
    ),
    button(
      'Play next',
      'playlist_play',
      done(() => enqueue(id, true))
    ),
    button(
      'Add to queue',
      'queue_music',
      done(() => enqueue(id))
    ),
    button('Add to playlist', 'playlist_add', () => addToPlaylist(id)),
    button('Song details', 'info', async () => {
      const {format, audio} = await call('inspect', id);
      const body = panel(
        title,
        cover(id, 448),
        el('p', '', `${profile.plays || 0} plays · ${time(profile.listenedMs)} listened`)
      );
      for (const [key, value] of Object.entries({
        ...format.tags,
        format: format.format_long_name,
        codec: audio[0]?.codec_name,
        sampleRate: audio[0]?.sample_rate,
        channels: audio[0]?.channels
      })) {
        if (value) body.append(row(el('small', '', key), String(value)));
      }
    })
  );
}

function refresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => run(render), 80);
}
on('library', ({tracks}) => {
  catalog.clear();
  positions = new Map(tracks.map((item, i) => [item.id, i]));
  for (const item of tracks) catalog.set(item.id, item);
  if (player.ready) refresh();
});
on('collectionChanged', ({section}) => {
  if (section === 'history' && refreshTop) return refreshTop();
  if (
    (page === 'Home' && !detail && section === 'history') ||
    (page === 'Library' && ['History', 'Favorites', 'Playlists'].includes(tab)) ||
    (section === 'profile' && (sort === '-rating' || page === 'Search'))
  )
    refresh();
});
on('queue', () => {
  if (page === 'Queue' && player.ready) refresh();
});
let current;
on('state', ({id}) => {
  if (page === 'Queue' && current !== id) refresh();
  current = id;
});
on('error', (event) => notify(event.message));
on('scan', (event) => {
  if (!event.running) notify(`Scan complete · ${event.count} songs`);
});
let disconnected = false;
document.addEventListener('downloadschange', () => {
  if (player.offline || disconnected || (page === 'Library' && tab === 'Offline')) refresh();
});
on('offline', () => {
  $('#connection').hidden = true;
  document.body.classList.add('offline');
  query = {};
  navigate('Library', 'Offline', undefined, true);
});
on('disconnect', () => {
  if (disconnected || player.offline) return;
  disconnected = true;
  $('#connection').hidden = false;
  $('#connection').textContent = 'Reconnecting…';
  refresh();
});
on('ready', () => {
  disconnected = false;
  $('#connection').hidden = true;
  $('#login').close();
  return render();
});
on('auth', () => $('#login').showModal());
downloads.list().then(items => {
  if (!items.length) return;
  $('#login form').append(button('Play offline', 'library_music', async () => {
    const saved = await downloads.list();
    if (saved.length) return playSaved(saved, saved[0].id);
    notify('No saved songs');
  }));
  // A stalled handshake can take much longer than a failed connection.
  setTimeout(() => {
    if (player.ready || player.offline || disconnected) return;
    disconnected = true;
    refresh();
  }, 1500);
}).catch(() => {});
$('#login').oncancel = (event) => event.preventDefault();
$('#login form').onsubmit = (event) => {
  event.preventDefault();
  player.login($('#login input').value);
  $('#login input').value = '';
  $('#login').close();
};
navigate('Home', undefined, undefined, true);
if ('serviceWorker' in navigator)
  navigator.serviceWorker.register('/sw.js').catch(() => notify('Offline shell unavailable'));
