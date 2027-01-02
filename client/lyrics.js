import {button, call, el, player} from './ui.js';

function timestamp(value) {
  if (!value) return NaN;
  if (value.endsWith('ms')) return Number(value.slice(0, -2));
  const parts = value.replace(/s$/, '').split(':');
  return Math.round(parts.reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000);
}

// TTML uses adjacent spans for syllables, with spaces and punctuation sometimes
// outside the spans. Keep the text nodes rather than joining words with spaces.
function ttmlLines(xml) {
  if (!xml || /<!DOCTYPE/i.test(xml)) return [];
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const lines = [];
  for (const p of doc.querySelectorAll('body p')) {
    const words = [];
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const span = node.parentElement.closest('span[begin]');
      const text = node.data.replace(/\s+/g, ' ');
      if (!span && !text.trim() && /[\r\n]/.test(node.data)) continue;
      let backing = false;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (parent.getAttribute('ttm:role') === 'x-bg') backing = true;
        if (parent === p) break;
      }
      words.push({
        text,
        backing,
        position: timestamp(span?.getAttribute('begin')),
        end: timestamp(span?.getAttribute('end'))
      });
    }
    const start = timestamp(p.getAttribute('begin'));
    const position = Number.isFinite(start) ? start : words.find(w => Number.isFinite(w.position))?.position;
    const text = words.map(w => w.text).join('').trim();
    if (text && Number.isFinite(position)) lines.push({position, end: timestamp(p.getAttribute('end')), text, words});
  }
  return lines.sort((a, b) => a.position - b.position);
}

export function localLyrics({text, lines}) {
  if (/<(?:\w+:)?tt[\s>]/i.test(text)) {
    const parsed = ttmlLines(text);
    if (parsed.length) return {lines: parsed};
  }
  // The daemon applies the LRC offset to line starts but leaves inline tags intact.
  const offset = Number(text.match(/\[offset:([+-]?\d+)\]/i)?.[1] || 0);
  // Some LRC files use square brackets between words. Consecutive timestamps
  // before the first word still mean repeated lines, not individual words.
  const tag = /\[(\d{1,4}:\d{2}(?:[.:]\d{1,3})?)\]/g;
  const inline = /^\s*\[\d{1,4}:\d{2}(?:[.:]\d{1,3})?\][^\[]*\S\s*\[\d{1,4}:\d{2}/;
  const raw = text.split(/\r?\n/);
  if (!lines.length || raw.some(line => inline.test(line))) {
    lines = [];
    for (const line of raw) {
      const tags = [...line.matchAll(tag)];
      if (!tags.length) continue;
      const repeated = tags.filter((match, i) =>
        i === 0 || !line.slice(tags[0].index + tags[0][0].length, match.index).trim()
      );
      const last = repeated.at(-1);
      const content = line.slice(last.index + last[0].length).replace(tag, '<$1>');
      for (const [, value] of repeated) {
        const position = timestamp(value.replace(/:(\d\d):/, ':$1.')) - offset;
        lines.push({position: Math.max(0, position), text: content});
      }
    }
    lines.sort((a, b) => a.position - b.position);
  }
  for (const line of lines) {
    const parts = line.text.split(/<(\d{1,4}:\d{2}(?:[.:]\d{1,3})?)>/);
    if (parts.length === 1) continue;
    const words = [];
    let position = line.position;
    for (let i = 0; i < parts.length; i += 2) {
      const end = timestamp(parts[i + 1]?.replace(/:(\d\d):/, ':$1.')) - offset;
      if (parts[i]) words.push({text: parts[i], position, end});
      position = end;
    }
    line.words = words;
    line.text = words.map(w => w.text).join('');
  }
  return {text, lines};
}

export function wordTimed(lines) {
  return lines.some(line => {
    const timed = line.words?.filter(w => Number.isFinite(w.position) && w.text.trim());
    if (!timed?.length) return false;
    if (timed.length === 1) return !/\s/.test(line.text.trim()) && timed[0].end > timed[0].position;
    return timed.some(w => w.position !== timed[0].position);
  });
}

// Better Lyrics' QQ provider wraps timed lines in an XML attribute. The timing
// token follows its word, and XML parsers normalize the embedded newlines.
function qrcLines(xml) {
  if (!xml || /<!DOCTYPE/i.test(xml)) return [];
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const body = doc.querySelector('[LyricContent]')?.getAttribute('LyricContent') || '';
  const lines = [];
  for (const line of body.split(/(?=\[\d+,\d+\])/)) {
    const header = line.match(/^\[(\d+),\d+\]/);
    if (!header) continue;
    const words = [];
    let start = header[0].length;
    for (const token of line.matchAll(/\((\d+),(\d+)\)/g)) {
      const position = Number(token[1]);
      const text = line.slice(start, token.index);
      if (text) words.push({text, position, end: position + Number(token[2])});
      start = token.index + token[0].length;
    }
    const text = words.map(w => w.text).join('').trim();
    if (text && !/^(lyrics by|composed by|arranged by|producer|作曲|作词|编曲)[：:]/i.test(text))
      lines.push({position: Number(header[1]), words, text});
  }
  return lines;
}

const cache = new Map();
export async function onlineLyrics(item, duration, signal) {
  if (!item.title) return {lines: []};
  const params = new URLSearchParams({s: item.title});
  const artist = item.artist || item.album_artist || item.albumartist;
  if (artist) params.set('a', artist);
  if (item.album) params.set('al', item.album);
  if (duration > 0) params.set('d', Math.round(duration / 1000));
  const key = params.toString();
  if (cache.has(key)) return cache.get(key);
  let fallback = {lines: []};
  for (const kind of ['lyrics', 'qq', 'unison']) {
    if (signal.aborted) break;
    if (kind === 'unison' && !artist) continue;
    let result = player.ready && await call('online', {kind, id: item.id}).catch(() => null);
    if (signal.aborted) break;
    if (!result) {
      let url = `https://api.betterlyrics.org/${kind === 'qq' ? 'qq/' : ''}getLyrics?${params}`;
      if (kind === 'unison') {
        const query = new URLSearchParams({song: item.title, artist});
        if (item.album) query.set('album', item.album);
        if (params.has('d')) query.set('duration', params.get('d'));
        url = `https://unison.betterlyrics.org/lyrics/search?${query}`;
      }
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, {once: true});
      const timer = setTimeout(cancel, 3000);
      try {
        result = await fetch(url, {
          signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer'
        }).then(response => response.ok ? response.json() : null).catch(() => null);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    }
    if (!result || signal.aborted || result.success === false) continue;
    const source = kind === 'unison' ? 'Unison' : 'Better Lyrics';
    // A higher-ranked Unison submission may only have line timing.
    for (const entry of kind === 'unison' ? result.data || [] : [result]) {
      if (entry.hidden || entry.format === 'plain') continue;
      const lines = kind === 'unison' ? localLyrics({text: entry.lyrics || '', lines: []}).lines :
        kind === 'qq' ? qrcLines(entry.lyrics) : ttmlLines(entry.ttml);
      if (wordTimed(lines)) {
        if (cache.size >= 20) cache.delete(cache.keys().next().value);
        cache.set(key, {lines, source});
        return {lines, source};
      }
      if (!fallback.lines.length && lines.length) fallback = {lines, source};
    }
  }
  return fallback;
}

// Split by character range, not by word: backing vocals often start and end
// in different timed spans. Keep each fragment's original timing.
function vocalParts(words) {
  const text = words.map(word => word.text).join('');
  const ranges = [...text.matchAll(/\([^()]+\)|\[[^\[\]]+\]|（[^（）]+）|【[^【】]+】/g)];
  const parts = [];
  let offset = 0, index = 0;
  for (const word of words) {
    const end = offset + word.text.length;
    while (offset < end) {
      const range = ranges[index];
      const inside = range && offset >= range.index;
      const limit = inside ? range.index + range[0].length : range?.index ?? end;
      const next = Math.min(end, limit);
      const fragment = text.slice(offset, next);
      const content = inside ? fragment.replace(/[()[\]（）【】]/g, '') : fragment;
      if (content) parts.push({...word, text: content, backing: !!(word.backing || inside)});
      if (inside && next === limit) index++;
      offset = next;
    }
  }
  return parts;
}

function appendVocals(node, words) {
  const timed = [];
  let backing;
  for (const word of vocalParts(words)) {
    if (word.backing && !backing) {
      backing = el('span', 'backing');
      node.append(backing);
    } else if (!word.backing) backing = null;
    const fragment = el('span', '', word.text);
    (backing || node).append(fragment);
    if (Number.isFinite(word.position)) {
      fragment.className = 'syllable';
      timed.push({...word, span: fragment});
    }
  }
  return timed;
}

// Derive the display rows without changing cached lyrics or their timing.
function instrumentalGaps(lines, duration) {
  if (!lines.length) return lines;
  const rows = [];
  let vocalEnd = 0;
  let explicit;
  function gap(next) {
    const position = explicit ?? vocalEnd;
    if (!Number.isFinite(next) || next <= position || (explicit === undefined && next - position < 4000)) return;
    const step = (next - position) / 3;
    const words = [0, 1, 2].map(i => ({
      text: '.', position: position + i * step, end: position + (i + 1) * step
    }));
    rows.push({position, end: next, words, instrumental: true});
  }
  let sustained = 0;
  for (const line of lines) {
    if (/^(?:[.…。♪♫♬\s]*|\[?instrumental\]?)$/i.test(line.text.trim())) {
      // A blank LRC timestamp explicitly marks the end of the previous lyric.
      explicit ??= Math.max(sustained, line.position);
      continue;
    }
    gap(line.position);
    explicit = undefined;
    rows.push(line);
    let end = line.end > line.position ? line.end : 0;
    let lastStart = line.position;
    for (const word of line.words || []) {
      if (Number.isFinite(word.position)) lastStart = Math.max(lastStart, word.position);
      if (word.end > word.position) end = Math.max(end, word.end);
    }
    // Include overlapping backing vocals and allow for an untimed final word.
    sustained = Math.max(sustained, end);
    const estimate = lastStart > line.position ? lastStart + 800 : line.position + 4000;
    vocalEnd = Math.max(sustained, end > lastStart ? end : estimate);
  }
  gap(duration);
  return rows;
}

export function renderLyrics(body, {lines, text, source}, duration) {
  lines = instrumentalGaps(lines, duration);
  let followAfter = 0;
  let recenter = false;
  let height, width;
  function browse() {
    followAfter = performance.now() + 4000;
    body.classList.add('browsing');
    recenter = true;
  }
  body.classList.remove('browsing');
  body.onwheel = body.ontouchmove = lines.length ? browse : null;
  const rows = lines.map(({position, end, words, text, instrumental}, index) => {
    const node = button('', '', () => {
      followAfter = 0;
      recenter = true;
      return call('seek', Math.max(0, position));
    });
    node.dir = 'auto';
    if (instrumental) {
      node.classList.add('instrumental');
      node.setAttribute('aria-label', 'Instrumental');
    }
    const timed = appendVocals(node, words?.length ? words : [{text: text || '♪'}]);
    let first = Infinity, last = -Infinity;
    for (const [i, word] of timed.entries()) {
      if (!(word.end > word.position)) {
        const next = timed.slice(i + 1).find(w => w.backing === word.backing && w.position > word.position);
        const boundary = next?.position ?? end;
        const nextLine = lines[index + 1]?.position;
        word.end = boundary > word.position ? boundary :
          Math.min(word.position + 400, nextLine > word.position ? nextLine : Infinity);
      }
      first = Math.min(first, word.position);
      last = Math.max(last, word.end);
    }
    return {position, node, timed, first, last};
  });
  const flow = el('div', 'lyric-flow', ...rows.map(row => row.node));
  if (!rows.length) appendVocals(flow, [{text}]);
  if (source) flow.append(el('small', '', source));
  body.replaceChildren(flow);
  // A late word-sync upgrade should open at the current line, without
  // scrolling through all the earlier lyrics again.
  if (!rows.length) body.scrollTo({top: 0, behavior: 'instant'});
  let active, initial = true;
  return ms => {
    if (height !== body.clientHeight || width !== body.clientWidth) {
      height = body.clientHeight;
      width = body.clientWidth;
      recenter = true;
    }
    const row = rows.findLast(row => row.position <= ms);
    if (active !== row) {
      active?.node.classList.remove('active');
      row?.node.classList.add('active');
      active = row;
      recenter = true;
    }
    if (recenter && performance.now() >= followAfter) {
      body.classList.remove('browsing');
      const center = row ? row.node.offsetTop + row.node.offsetHeight / 2 : 0;
      body.scrollTo({top: center - height * 0.44, behavior: initial ? 'instant' : 'auto'});
      initial = false;
      recenter = false;
    }
    // Only one row drives scrolling. Other voices can start early or sustain
    // across several spotlight changes, including after a backward seek.
    for (const line of rows) {
      if (!line.timed.length) continue;
      const synced = line === row || (ms >= line.first && ms < line.last);
      if (!synced && !line.synced) continue;
      if (synced !== line.synced) {
        line.synced = synced;
        line.node.classList.toggle('synced', synced);
      }
      for (const word of line.timed) {
        const singing = synced && ms >= word.position && ms < word.end;
        if (word.singing !== singing) {
          word.span.classList.toggle('singing', singing);
          word.singing = singing;
        }
        if (!synced) continue;
        const fill = Math.max(0, Math.min(1, (ms - word.position) / (word.end - word.position)));
        if (fill === word.fill) continue;
        word.span.style.setProperty('--fill', `${100 - fill * 100}%`);
        word.fill = fill;
      }
    }
  };
}
