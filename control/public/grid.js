// The PD's live view: every camera in scope, or one of them full frame. Each camera uses the best path that works.
import { nextPath, parseLink, watch } from './watch.js';

const KEY = 'grid-access', PATHS = { direct: 'Direct', relay: 'Relay', hls: 'HLS' };
const HLS_START_MS = 10_000, HLS_STALL_MS = 5000, SETTLED_MS = 10_000;
const grid = document.querySelector('main'), notice = document.getElementById('notice');
const tiles = new Map();
let hash = location.hash, blocked = 'Open the grid link from PD access.';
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

/** Resolves once HLS plays. Calls onFail when it breaks, before or after that. */
async function playHls({ url, video, signal, onFail }) {
  let hls, at = 0, moved = performance.now(), patience = HLS_START_MS;
  // A playlist that stops growing is not an error to the player, so watch the clock. Browsers pause hidden HLS.
  const timer = setInterval(() => {
    if (video.currentTime !== at || document.hidden) { at = video.currentTime; moved = performance.now(); }
    else if (performance.now() - moved >= patience) onFail();
  }, 1000);
  signal.addEventListener('abort', () => {
    clearInterval(timer);
    hls?.destroy();
    video.removeAttribute('src'); video.load();
  });
  video.addEventListener('error', onFail, { signal });
  const playing = new Promise(resolve => video.addEventListener('playing', () => { patience = HLS_STALL_MS; resolve(); }, { once: true, signal }));
  if (video.canPlayType('application/vnd.apple.mpegurl') && !window.MediaSource) {
    video.src = url;
  } else {
    const { default: Hls } = await import('./hls.js');
    if (signal.aborted) return;
    if (!Hls.isSupported()) video.src = url;
    else {
      hls = new Hls({ enableWorker: false, backBufferLength: 2, maxBufferLength: 8, maxMaxBufferLength: 12 });
      hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) onFail(); });
      hls.loadSource(url); hls.attachMedia(video);
    }
  }
  return playing;
}

function tile(stream) {
  const el = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
  const video = el('video'), name = el('span'), via = el('small'), message = el('p');
  const root = el('figure', video, ...(single ? [] : [el('figcaption', name, via)]), message);
  video.muted = video.playsInline = video.autoplay = true;
  let paths = [], stun, current, attempt, since = 0, waits = 0, timer = 0;
  const tried = new Set();   // paths that failed since one last held

  function start() {
    clearTimeout(timer); timer = 0;
    do current = nextPath(paths, current); while (tried.has(current));
    const mine = attempt = new AbortController(), { signal } = mine, { token } = link;
    const onFail = () => { if (mine === attempt) failed(); };
    message.textContent = 'Connecting…';
    const view = current === 'hls'
      ? playHls({ url: `/hls/${token}/${stream}/index.m3u8`, video, signal, onFail })
      : watch({ url: current === 'direct' ? `/api/direct/${stream}` : `/live/${stream}/whep`, token, stun, video, signal, onFail });
    view.then(() => {
      if (mine !== attempt) return;
      since = performance.now();
      message.textContent = notice.textContent = ''; via.textContent = PATHS[current];
    }, onFail);
  }
  function stop() {
    clearTimeout(timer); timer = 0;
    attempt?.abort(); attempt = null;
    via.textContent = '';
  }
  function failed() {
    stop();
    if (since && performance.now() - since > SETTLED_MS) { tried.clear(); waits = 0; }
    since = 0;
    tried.add(current);
    next();
  }
  /** With nothing playing: the next path that has not failed yet, or all of them again after a pause. */
  function next() {
    if (!paths.length) {
      clearTimeout(timer); timer = waits = 0;
      tried.clear(); current = undefined;
      message.textContent = 'Offline';
    } else if (paths.some(p => !tried.has(p))) start();
    else if (!timer) {
      message.textContent = 'Retrying…';
      timer = setTimeout(() => { tried.clear(); current = undefined; start(); }, Math.min(1000 * 2 ** waits++, 5000));
    }
  }
  return {
    root, stop,
    playing: () => since > 0,
    update(feed, servers) {
      name.textContent = feed.name;
      paths = feed.paths; stun = servers;
      if (!attempt) next();   // a view that still plays outlives its path's place in the list
    },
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

let timer, generation = 0;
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
      return clear(blocked = 'Access ended. Ask the camera admin for a new link.');
    }
    if (!response.ok) throw new Error();
    const { feeds, stun } = await response.json();
    if (current !== generation) return;
    const shown = single ? feeds.filter(f => f.stream === link.stream) : feeds;
    show(shown, stun, shown.length ? '' : single ? 'This camera is not available with this link.' : 'Waiting for the lineup');
  } catch {
    if (current !== generation) return;
    if (![...tiles.values()].some(t => t.playing())) notice.textContent = 'Connection lost. Retrying…';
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
