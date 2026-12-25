// The PD's live view: every camera in scope, or one of them full frame.
import { createFeed } from './feed.js';
import { firstFrame, parseLink, watch } from './watch.js';

const KEY = 'grid-access', GRACE_MS = 60_000;
const grid = document.querySelector('main'), notice = document.getElementById('notice');
const tiles = new Map();
let hash = location.hash, blocked = 'Open a view link from PD access.';
if (hash) history.replaceState(null, '', location.pathname);
try {
  if (hash) sessionStorage.setItem(KEY, hash.slice(1));
  else hash = '#' + (sessionStorage.getItem(KEY) ?? '');
} catch { /* Storage is optional. */ }
let link = parseLink(hash);
const single = Boolean(link?.stream);
document.body.classList.toggle('single', single);
document.body.classList.toggle('silent', single && Boolean(window.obsstudio));   // status text must never go on air

function fit() {
  let best = 0, columns = 1;
  for (let n = 1; n <= tiles.size; n++) {
    const width = Math.min(innerWidth / n, innerHeight * 16 / 9 / Math.ceil(tiles.size / n));
    if (width > best) { best = width; columns = n; }
  }
  grid.style.setProperty('--columns', columns);
  grid.style.setProperty('--rows', Math.ceil(tiles.size / columns) || 1);
}
addEventListener('resize', fit);

/** Why there is no picture, in words for the PD. */
const REASONS = {
  404: 'Offline',
  503: 'This camera already has all the views it can send. Close one to watch here.',
  504: 'The player’s page isn’t answering. Retrying…',
};
// An error with neither a status nor a network fault is a connection between the two browsers that never opened.
const because = e => REASONS[e.status] ?? (e.status || e instanceof TypeError ? 'Connecting…' : 'Can’t connect to this player’s network. Retrying…');

function tile(stream) {
  const el = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
  const name = el('span'), message = el('p');
  const texts = single ? [message] : [el('figcaption', name), message];
  const root = el('figure', ...texts);
  let stun, over = false;
  const feed = createFeed({
    open({ signal, onFail }) {
      const video = el('video');
      video.muted = video.playsInline = video.autoplay = true;
      root.insertBefore(video, texts[0]);
      signal.addEventListener('abort', () => video.remove());
      return watch({ url: `/api/direct/${stream}`, token: link.token, stun, video, signal, onFail }).then(() => firstFrame(video));
    },
    onState(state, error) {
      message.textContent = state === 'playing' ? '' : state === 'offline' ? over ? 'Match over' : 'Offline' : error ? because(error) : 'Connecting…';
      if (state === 'playing') notice.textContent = '';
    },
  });
  return {
    root, stop: feed.stop, playing: feed.playing,
    update(player, servers) { name.textContent = player.name; stun = servers; over = player.endsIn === 0; feed.update(player); if (over && !feed.playing()) message.textContent = 'Match over'; },
  };
}

function show(feeds, stun, text) {
  notice.textContent = text;
  const keep = new Set(feeds.map(f => f.stream));
  for (const [id, t] of tiles) if (!keep.has(id)) { t.stop(); t.root.remove(); tiles.delete(id); }
  feeds.forEach((f, index) => {
    if (!tiles.has(f.stream)) tiles.set(f.stream, tile(f.stream));
    const t = tiles.get(f.stream);
    if (grid.children[index] !== t.root) grid.insertBefore(t.root, grid.children[index] ?? null);
    t.update(f, stun);
  });
  fit();
}
const clear = text => show([], [], text);

let timer, generation = 0, heard = performance.now();
async function refresh() {
  const current = ++generation;
  clearTimeout(timer);
  if (!link) return clear(blocked);
  if (document.hidden && !single) return clear('');   // one camera keeps playing, so OBS scene switches are instant
  try {
    const response = await fetch('/api/grid', { headers: { Authorization: 'Bearer ' + link.token },
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (current !== generation) return;
    if (response.status === 403) {
      try { sessionStorage.removeItem(KEY); } catch {}
      link = null;
      return clear(blocked = 'This access has ended. Ask the ISEC admin for a new link.');
    }
    if (!response.ok) throw new Error();
    const { feeds, stun } = await response.json();
    if (current !== generation) return;
    const shown = single ? feeds.filter(f => f.stream === link.stream) : feeds;
    heard = performance.now();
    show(shown, stun, shown.length ? '' : single ? 'This link doesn’t cover this camera.' : 'Waiting for the lineup…');
  } catch {
    if (current !== generation) return;
    const text = 'Can’t reach the server. Retrying…';
    // By now nobody can say whether these cameras are still allowed. Player pages stop sending after the same time.
    if (performance.now() - heard >= GRACE_MS) clear(text);
    else if (![...tiles.values()].some(t => t.playing())) notice.textContent = text;
  }
  timer = setTimeout(refresh, 4000);
}
document.addEventListener('visibilitychange', refresh);
// End the sessions now, so their places are free at once.
addEventListener('pagehide', () => { generation++; clearTimeout(timer); clear(''); });
addEventListener('pageshow', e => { if (e.persisted) refresh(); });
refresh();

// A second link opened in this tab must replace the previous session.
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
