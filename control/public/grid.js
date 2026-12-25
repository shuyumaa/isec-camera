// The PD's live view: every camera in scope, or one of them full frame. Each camera uses the best path that works.
import { createFailover } from './failover.js';
import { parseLink, watch } from './watch.js';

const KEY = 'grid-access', PATHS = { direct: 'Direct', relay: 'Relay', hls: 'HLS' };
const HLS_START_MS = 10_000, HLS_STALL_MS = 5000;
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

function firstFrame(video) {
  // Hidden pages present nothing; decoded frames, which watch() waits for, must do.
  return new Promise(resolve => { if (video.requestVideoFrameCallback && !document.hidden) video.requestVideoFrameCallback(resolve); else resolve(); });
}

function tile(stream) {
  const el = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
  const name = el('span'), via = el('small'), message = el('p');
  const texts = single ? [message] : [el('figcaption', name, via), message];
  const root = el('figure', ...texts);
  let stun;
  const feed = createFailover({
    open(path, { signal, onFail }) {
      const video = el('video'), { token } = link;
      video.muted = video.playsInline = video.autoplay = true;
      root.insertBefore(video, texts[0]);   // over any older video, under the texts
      signal.addEventListener('abort', () => video.remove());
      const playing = path === 'hls'
        ? playHls({ url: `/hls/${token}/${stream}/index.m3u8`, video, signal, onFail })
        : watch({ url: path === 'direct' ? `/api/direct/${stream}` : `/live/${stream}/whep`, token, stun, video, signal, onFail });
      return Promise.all([playing, firstFrame(video)]);
    },
    onState(state, path) {
      message.textContent = { offline: 'Offline', connecting: 'Connecting…', retrying: 'Retrying…' }[state] ?? '';
      via.textContent = PATHS[path] ?? '';
      if (state === 'playing') notice.textContent = '';
    },
  });
  return {
    root, stop: feed.stop, playing: feed.playing,
    update(player, servers) { name.textContent = player.name; stun = servers; feed.update(player.paths); },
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
