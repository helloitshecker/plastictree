import {
  $,
  el,
  loading,
  loadingShape,
  whileLoading,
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
  actionPanel,
  close,
  confirmAction,
  catalog
} from './ui.js';
import {setupPlayer} from './player.js';
import {downloads} from './downloads.js';
import {playSaved, reconnect, useSavedControls} from './offline.js';
import './theme.js';
import {grip} from './queue.js';
import {contextActions} from './mobile.js';

const main = $('main'),
  content = $('#content'),
  filters = $('#filters');
$('#connection').prepend(loadingShape());
const settings = setupPlayer({navigate, menu, favorite, viewArtist, hydrate});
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

// Each visit has its own position, even when the same album appears twice
// in history. Read scroll offsets only when leaving, never during a gesture.
history.scrollRestoration = 'manual';
const visits = [], sections = new Map();
let entry = 0, depth = 0, restoring;
function sectionKey(name, section) {
  return name === 'Library' ? section : name;
}
function rememberPage() {
  const position = restoring || {
    top: main.scrollTop,
    shelf: content.querySelector('.shelf')?.scrollLeft,
    tabs: filters.querySelector('.tabs')?.scrollLeft,
    depth
  };
  visits[entry] = position;
  if (!detail) sections.set(sectionKey(page, tab), position);
}

function navigate(name, section, view, route) {
  clearTimeout(searchTimer);
  clearTimeout(refreshTimer);
  const nextTab = section || tab;
  const push = !route && (name !== page || view || detail || nextTab !== tab);
  if (route?.page || push) rememberPage();
  if (push) {
    history.replaceState({page, tab, detail, query, sort, entry}, '');
    entry++;
    visits.length = entry; // Discard the forward branch, just like pushState.
    history.pushState({page: name, tab: nextTab, detail: view, query, sort, entry}, '');
  } else if (route?.page) {
    entry = route.entry ?? 0;
    query = route.query;
    sort = route.sort;
  }
  restoring = route?.page ? visits[entry] : push && !view ? sections.get(sectionKey(name, nextTab)) : undefined;
  depth = restoring?.depth || 0;
  page = name;
  tab = nextTab;
  detail = view;
  main.scrollTop = 0;
  links.forEach((link, i) =>
    link.setAttribute('aria-current', Object.keys(nav)[i] === page ? 'page' : 'false')
  );
  $('#heading').replaceChildren(
    ...(detail ? [action('Back', 'arrow_back', () => history.back())] : []),
    el('h1', '', player.offline && !['Search', 'Queue'].includes(page) ? 'Offline' : (isArtistPage() ? 'Artist' : detail?.filter?.album !== undefined ? 'Album' : detail?.title || page))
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
    if (restoring?.tabs !== undefined) chips.scrollLeft = restoring.tabs;
    else chips.querySelector('.selected').scrollIntoView({inline: 'nearest', block: 'nearest'});
  }
  if (!detail && page === 'Search') searchBox();
  // A passive refresh during an outage must not opt out of automatic reconnect.
  if (page === 'Queue' && disconnected && !player.ready && !player.offline) {
    run(async () => {
      await useSavedControls();
      if (!player.offline) await render();
    });
    return;
  }
  run(render);
}
window.addEventListener('popstate', ({state: route}) => {
  const settingsWindow = $('.settings-window');
  if (settingsWindow) {
    settingsWindow.close();
    return;
  }
  if (route?.settings) return settings.click();
  if (!route || route.entry === entry) return;
  close();
  navigate(route.page, route.tab, route.detail, route);
});

function searchBox() {
  const input = field('Search songs, artists, albums…', query.text, 'search');
  const search = row(icon('search'), input, ...(player.offline || disconnected ? [] : [action('Filters', 'filter_list', filterDialog)]));
  search.classList.add('search');
  filters.append(search);
  input.oninput = () => {
    depth = 0;
    query.text = input.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => run(render), 180);
  };
  if (!restoring?.top) input.focus({preventScroll: true});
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
          depth = 0;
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
  const card = button('', '', () => navigate(page, tab, {title, coverId: group.id, filter: {...filter, [key]: group.name}}), 'card ' + key);
  const image = cover(group.id, 448);
  if (key === 'artist' && group.name) image.dataset.artist = group.name;
  card.append(image, info(title, `${group.count} song${group.count === 1 ? '' : 's'}`));
  contextActions(card, () => {
    const selection = {...filter, [key]: group.name};
    const apply = command => async () => {
      const {items} = await call('search', {...selection, limit: 2000});
      await command(ids(items));
      close();
    };
    actionPanel(title,
      ...(group.count > 2000 ? [el('small', '', 'First 2,000 songs')] : []),
      button('View ' + key, 'arrow_forward', () => { close(); card.click(); }),
      button('Play all', 'play_arrow', apply(items => call('playList', items))),
      button('Shuffle play', 'shuffle', apply(items => call('playList', mix(items)))),
      button('Add all to queue', 'queue_music', apply(enqueue)));
  });
  return card;
}

function songRow(item, play, extra = [], options = () => menu(song(item.id)), number) {
  const b = button('', '', play, 'track');
  if (number) b.append(el('span', 'album-number', String(number)), info(item.title, artist(item)));
  else b.append(cover(item.id), info(item.title, [artist(item), item.album].filter(Boolean).join(' · ')));
  const node = el(
    'div',
    'song',
    b,
    ...extra,
    el('small', 'duration', time(item.duration)),
    action(`Options for ${item.title}`, 'more_vert', options)
  );
  contextActions(node, options);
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

function pageBanner(id, size) {
  const banner = cover(id, size);
  banner.classList.add('page-banner');
  // Bake the soft layers once. Matching object-fit crops keep them aligned
  // with the sharp photo through scrolling and screen rotation.
  function soften(img) {
    if (!banner.isConnected || img.tagName !== 'IMG') return;
    banner.style.setProperty('--focus', img.naturalHeight > img.naturalWidth ? '5%' : '32%');
    for (const radius of [2, 7]) {
      const layer = el('canvas');
      const scale = Math.min(1, 384 / Math.max(img.naturalWidth, img.naturalHeight));
      layer.width = Math.max(1, Math.round(img.naturalWidth * scale));
      layer.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = layer.getContext('2d');
      if (!ctx || !('filter' in ctx)) break;
      ctx.drawImage(img, 0, 0, layer.width, layer.height);
      ctx.filter = `blur(${radius}px)`;
      ctx.drawImage(layer, 0, 0);
      banner.append(layer);
    }
  }
  banner.addEventListener('load', event => soften(event.target), true);
  return {banner, soften};
}

function artistPage(name, id) {
  const {banner, soften} = pageBanner(id, 1280);
  const credits = el('div', 'artist-credits');
  const bio = el('p', 'artist-bio', loading('Loading biography…'));
  const page = el('section', 'banner-page artist-page',
    el('div', 'page-hero', banner, el('h2', '', name)), bio, credits);
  function link(label, href) {
    const anchor = el('a', '', label);
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    credits.append(anchor);
  }
  function photo(url, fallback) {
    if (!url) return;
    const img = el('img');
    img.referrerPolicy = 'no-referrer';
    img.alt = '';
    img.onload = () => {
      if (!page.isConnected) return;
      banner.replaceChildren(img);
      soften(img);
    };
    if (fallback) img.onerror = () => photo(fallback);
    img.src = url;
  }
  link('Last.fm', 'https://www.last.fm/music/' + encodeURIComponent(name));
  call('online', {kind: 'artist', name}).catch(() => ({})).then(data => {
    if (!page.isConnected) return;
    const background = data.concert || data.banner || data.photo || data.portrait;
    const full = background?.replace('/i/u/770x0/', '/i/u/_/');
    photo(full, full !== background ? background : undefined);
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

function viewArtist(item) {
  const open = name => {
    close();
    $('#now-playing').close();
    navigate('Library', 'Artists', {title: name, filter: {artist: name}});
  };
  const names = item.artists?.length ? item.artists : [item.artist];
  if (names.length === 1) return open(names[0]);
  actionPanel('Choose artist', ...names.map(name => button(name, 'person', () => open(name))));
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
function albumHeader({items, total, duration}, actions) {
  const first = items[0];
  const artists = new Set(items.map(artist).filter(Boolean));
  const name = first.albumartist || first.album_artist ||
    (artists.size > 1 ? 'Various artists' : artist(first));
  const year = String(first.date || first.year || '').match(/\b\d{4}\b/)?.[0];
  const minutes = Math.round(duration / 60000);
  const length = minutes >= 60 ? [Math.floor(minutes / 60) + ' hr', minutes % 60 && minutes % 60 + ' min']
    .filter(Boolean).join(' ') : minutes ? minutes + ' min' : duration ? time(duration) : '';
  const facts = [year, total.toLocaleString() + (total === 1 ? ' song' : ' songs'), length];
  const credited = items.find(item => item.artist === name);
  const credit = name && (credited || items.some(item => item.artists?.includes(name)))
    ? button(name, '', () => viewArtist(credited || {artist: name}), 'album-credit')
    : el('p', 'album-credit', name || 'Unknown artist');
  const {banner} = pageBanner(detail.coverId || first.id, 1600);
  actions.classList.add('album-actions');
  return el('section', 'banner-page album-page',
    el('div', 'page-hero album-hero', banner, el('h2', '', detail.title)),
    el('div', 'album-details',
      el('div', '', credit, el('p', 'album-facts', facts.filter(Boolean).join(' · '))), actions));
}

async function albumLibrary(version) {
  const filter = detail.filter;
  const load = offset => call('search', {...filter, sort: 'tracknumber', offset, limit: 2000});
  const result = await load(0);
  if (version !== revision) return;
  const {items, total} = result;
  if (!items.length) return content.replaceChildren(empty('No songs found for this album.'));

  // A complete album can be grouped by disc without changing the server's
  // track order within each disc. Keep paged collections in server order.
  const disc = item => parseInt(item.discnumber, 10) || 1;
  const complete = items.length === total;
  const multiDisc = complete && new Set(items.map(disc)).size > 1;
  if (multiDisc) items.sort((a, b) => disc(a) - disc(b));
  const actions = batchActions(() => ids(items.slice(0, 2000)));
  const list = el('div', 'songs album-tracks');
  const more = button('Load more', 'expand_more', append);
  let offset = 0, currentDisc, discTrack = 0;
  async function append() {
    const end = offset + (offset ? 80 : Math.max(80, depth));
    while (items.length < Math.min(end, total)) {
      more.disabled = true;
      try {
        const next = await whileLoading(more, load(offset));
        if (version !== revision) return;
        if (!next.items.length) {
          more.hidden = true;
          return;
        }
        items.push(...next.items);
      } finally {
        more.disabled = false;
      }
    }
    for (const item of items.slice(offset, end)) {
      catalog.set(item.id, item);
      if (multiDisc && currentDisc !== disc(item)) {
        currentDisc = disc(item);
        discTrack = 0;
        list.append(el('h3', '', 'Disc ' + currentDisc));
      }
      const start = offset++;
      discTrack++;
      const number = parseInt(item.tracknumber, 10) || discTrack;
      list.append(songRow(item, async () => {
        const rest = complete ? items.slice(start) : (await load(start)).items;
        if (rest[0]?.id !== item.id) return call('select', item.id);
        return call('playList', ids(rest));
      }, [], undefined, number));
    }
    depth = offset;
    more.hidden = offset >= total;
  }
  await append();
  if (version !== revision) return;
  content.replaceChildren(albumHeader(result, actions), list, more);
  if (!complete) actions.after(el('small', '', 'First 2,000 songs'));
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
  const params = by
    ? {by}
    : {
        ...(detail?.filter || (page === 'Search' ? query : tab === 'Favorites' ? {favorite: true} : {})),
        sort: sort.replace(/^-/, ''),
        desc: sort.startsWith('-')
      };
  const load = (offset, limit) => call(by ? 'groups' : 'search', {...params, offset, limit});
  const result = await load(0, Math.max(80, depth));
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
  while (version === revision && list.childElementCount < Math.min(depth, result.total)) {
    const next = await load(list.childElementCount, depth - list.childElementCount);
    if (version !== revision) return;
    if (!next.items.length) break;
    append(next.items);
  }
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
  if (!by)
    toolbar.append(
      choice('Sort', sorts, sort, (key) => {
        depth = 0;
        sort = key;
        return render();
      })
    );
  if (page === 'Search')
    toolbar.append(button('Save smart playlist', 'playlist_add', () => saveDialog({query: params})));
  const more = button('Load more', 'expand_more', async () => {
    more.disabled = true;
    try {
      const next = await whileLoading(more, load(list.childElementCount, 80));
      if (version !== revision) return;
      append(next.items);
      depth = list.childElementCount;
      more.hidden = list.childElementCount >= next.total || !next.items.length;
    } finally {
      more.disabled = false;
    }
  });
  more.hidden = result.total <= list.childElementCount;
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
  actionPanel(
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
async function hydrate(entries, version = revision, root = content, snapshot) {
  if (player.offline) return;
  const offsets = new Set(
    entries
      .filter((id) => positions.has(id) && !song(id).filename)
      .map((id) => Math.floor(positions.get(id) / 200) * 200)
  );
  for (const offset of offsets) {
    const {items} = await call('search', {offset, limit: 200});
    if (player.offline || (root === content ? version !== revision :
      snapshot !== player.snapshots.queue || !root.childElementCount)) return;
    for (const item of items) catalog.set(item.id, item);
    for (const node of root.querySelectorAll(root === content ? '.song' : '[data-id]')) {
      const item = song(node.dataset.id);
      if (!item.filename || node.dataset.loaded) continue;
      node
        .querySelector('.info')
        .replaceWith(info(item.title, [artist(item), item.album].filter(Boolean).join(' · ')));
      const duration = node.querySelector('.duration');
      node.dataset.loaded = 'true';
      if (!duration) continue;
      duration.textContent = time(item.duration);
      duration.hidden = !item.duration;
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
  const suggestions = queue ? list.autoIds || [] : [];
  const playable = entries.filter((id) => catalog.has(id));
  if (queue) {
    if (state().id) content.replaceChildren(el('h3', '', 'Now playing'), tracks([song(state().id)]));
    else content.replaceChildren();
    const auto = button('Auto Queue', 'auto_awesome', () => call('autoQueue', !list.autoQueue));
    auto.setAttribute('aria-pressed', String(!!list.autoQueue));
    auto.title = 'Continue with a mix of frequent listens and less-played songs';
    if (player.offline) toolbar.append(button('Find saved songs', 'search', () => navigate('Search')));
    else toolbar.append(auto);
    content.append(el('h2', '', 'Up next'));
    if (entries.length)
      toolbar.append(
        button('Shuffle', 'shuffle', () => call('queueShuffle')),
        ...(player.offline ? [] : [button('Save', 'playlist_add', () => saveDialog({ids: entries}))]),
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
  if (!entries.length && !suggestions.length)
    content.append(empty(queue ? 'The queue is empty' : 'No songs in this playlist'));
  async function edit(from, to) {
    if (queue) return to === undefined ? call('remove', from) : call('queueMove', {from, to, expected: entries});
    const latest = await call('playlist', list.id);
    if (latest.ids[from] !== entries[from]) throw new Error('Playlist changed. Try again.');
    const [item] = latest.ids.splice(from, 1);
    if (to !== undefined) latest.ids.splice(to, 0, item);
    await call('savePlaylist', {id: list.id, name: latest.name, ids: latest.ids});
  }
  function append(id, i) {
    const extra = [];
    if (!list.query) {
      if (queue) extra.push(grip(list, i));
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
    const batch = entries.slice(offset, offset ? offset + 100 : Math.max(100, depth));
    batch.forEach((id) => append(id, offset++));
    depth = offset;
    loadMore.hidden = offset >= entries.length;
    return hydrate(queue ? [state().id, ...batch, ...suggestions] : batch, version);
  }
  const loadMore = button('Load more', 'expand_more', more);
  content.append(loadMore);
  if (queue && list.autoQueue) {
    const label = entries.length ? 'After your queue' : 'Picked for you';
    content.append(el('h3', 'auto-heading', label),
      el('p', 'offline-note', 'Frequent listens mixed with less-played songs from your library.'),
      el('div', 'songs', ...suggestions.map(id => songRow(song(id), () => call('select', id)))));
  }
  await more();
}

function savedOptions(item) {
  async function add(next) {
    if (!player.ready) await useSavedControls();
    await enqueue(item.id, next);
    close();
  }
  actionPanel(item.title, el('small', '', `${artist(item)} · ${formatSize(item.size)} on this device`),
    button('Play next', 'queue_music', () => add(true)),
    button('Add to queue', 'queue_music', () => add(false)),
    button('Remove offline copy', 'delete', () =>
      confirmAction('Remove offline copy', () => downloads.remove(item.id))));
}

function formatSize(bytes) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

async function offlineLibrary(version) {
  const saved = player.offline ? [...catalog.values()] : await downloads.list().catch(() => null);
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
    const text = `${item.title} ${artist(item)} ${item.album || ''} ${item.albumartist || item.album_artist || ''}`.toLowerCase();
    return terms.every(term => text.includes(term));
  });
  if (!matches.length) return content.append(empty('No saved songs match your search.'));
  const play = (list, id, replace = true) => playSaved(list, id, items, replace);
  content.append(row(button('Play offline', 'play_arrow', () => play(matches, matches[0].id), 'primary'),
    action('Shuffle offline', 'shuffle', () => {
      const shuffled = mix(matches);
      return play(shuffled, shuffled[0].id);
    })));
  if (!player.offline) content.append(el('p', 'offline-note', 'Offline playback uses this device until you reconnect.'));
  const list = el('div', 'songs');
  for (const item of matches)
    list.append(songRow(item, () => play(matches, item.id, false), [], () => savedOptions(item)));
  content.append(list);
}

async function render() {
  const version = ++revision;
  const pending = renderPage(version);
  if (player.ready || player.offline) await whileLoading(content, pending, 'Loading…', () => version === revision);
  else await pending;
  if (revision !== version || !restoring) return;
  const shelf = content.querySelector('.shelf');
  if (shelf && restoring.shelf !== undefined) shelf.scrollLeft = restoring.shelf;
  main.scrollTop = restoring.top;
  restoring = undefined;
}

async function renderPage(version) {
  refreshTop = undefined;
  if (page === 'Queue' && player.offline) return ordered(version);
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
      const start = list.childElementCount;
      const batch = items.slice(start, start ? start + 100 : Math.max(100, depth));
      for (const {id} of batch) list.append(songRow(song(id), () => call('select', id)));
      depth = list.childElementCount;
      more.hidden = list.childElementCount >= items.length;
      return hydrate(ids(batch), version);
    }
    return append();
  }
  if (detail?.filter?.album !== undefined) return albumLibrary(version);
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
  actionPanel(
    title,
    rating,
    ...(item.album ? [button('View album', 'album', done(() => {
      $('#now-playing').close();
      navigate('Library', 'Albums', {title: item.album, filter: {album: item.album}});
    }))] : []),
    ...(item.artist ? [button(item.artists?.length > 1 ? 'View artists' : 'View artist',
      'person', () => viewArtist(item))] : []),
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
  if (page === 'Queue' && (player.ready || player.offline)) refresh();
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
  if (page === 'Search' || page === 'Queue') navigate(page, undefined, undefined, true);
  else {
    query = {};
    navigate('Library', 'Offline', undefined, true);
  }
});
on('disconnect', () => {
  if (disconnected || player.offline) return;
  disconnected = true;
  $('#connection').hidden = false;
  $('#connection').replaceChildren(loadingShape(), 'Reconnecting…');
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
if ('serviceWorker' in navigator) {
  const workers = navigator.serviceWorker;
  if (workers.controller) {
    workers.addEventListener('controllerchange', () => {
      notify('Update ready. Reload to use the new client.');
    }, {once: true});
  }
  workers.register('/sw.js').catch(() => notify('Offline shell unavailable'));
  workers.addEventListener('message', ({source, data}) => {
    if (source === workers.controller && data?.type === 'client-updated')
      notify('Plastic Tree updated to ' + data.version);
  });
  function checkUpdate() {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', checkUpdate);
    workers.controller?.postMessage('check-client-update');
  }
  if (document.hidden) document.addEventListener('visibilitychange', checkUpdate);
  else checkUpdate();
}
