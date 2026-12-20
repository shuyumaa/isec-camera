// A PD browser source. Each visible seat plays its existing encrypted HLS feed.
const grid = document.querySelector('main'), notice = document.getElementById('notice');
const tiles = new Map();
let token = location.hash.slice(1);
if (token) history.replaceState(null, '', location.pathname);
try {
  if (token) sessionStorage.setItem('grid-access', token);
  else token = sessionStorage.getItem('grid-access') ?? '';
} catch { /* Storage is optional. */ }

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

function tile(stream) {
  const root = document.createElement('figure');
  const video = document.createElement('video'), label = document.createElement('figcaption'), message = document.createElement('p');
  video.muted = video.playsInline = video.autoplay = true;
  root.append(video, label, message);
  let hls, active = false, revision = 0;
  function stop() {
    revision++; active = false;
    hls?.destroy(); hls = null;
    video.removeAttribute('src'); video.load();
  }
  function failed() {
    if (!active) return;
    stop(); message.textContent = 'Retrying…';
  }
  video.onplaying = () => { if (active) message.textContent = ''; };
  video.onerror = failed;
  async function update(player) {
    if (label.textContent !== player.name) label.textContent = player.name;
    if (root.dataset.status !== player.status) root.dataset.status = player.status;
    if (player.status !== 'ready') {
      if (active) stop();
      message.textContent = { offline: 'Offline', starting: 'Preparing HLS', stalled: 'HLS stalled' }[player.status] ?? 'Waiting for status';
      return;
    }
    if (active) return;
    active = true;
    const current = ++revision;
    message.textContent = 'Connecting…';
    const url = `/hls/${token}/${stream}/index.m3u8`;
    try {
      if (video.canPlayType('application/vnd.apple.mpegurl') && !window.MediaSource) {
        video.src = url;
      } else {
        const { default: Hls } = await import('./hls.js');
        if (current !== revision) return;
        if (!Hls.isSupported()) { video.src = url; return; }
        hls = new Hls({ enableWorker: false, backBufferLength: 2, maxBufferLength: 8, maxMaxBufferLength: 12 });
        hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal && current === revision) failed(); });
        hls.loadSource(url); hls.attachMedia(video);
      }
    } catch { if (current === revision) failed(); }
  }
  return { root, update, stop };
}

function show(players, text) {
  notice.textContent = text;
  const keep = new Set(players.map(p => p.stream));
  for (const [id, t] of tiles) if (!keep.has(id)) { t.stop(); t.root.remove(); tiles.delete(id); }
  players.forEach((p, index) => {
    if (!tiles.has(p.stream)) tiles.set(p.stream, tile(p.stream));
    const t = tiles.get(p.stream);
    if (grid.children[index] !== t.root) grid.insertBefore(t.root, grid.children[index] ?? null);
    t.update(p);
  });
  fit();
}

let timer, generation = 0;
async function refresh() {
  const current = ++generation;
  clearTimeout(timer);
  if (document.hidden) { show([], ''); return; }
  if (!/^[\w-]{43}$/.test(token)) return show([], 'Open the grid link from PD access.');
  try {
    const response = await fetch('/api/grid', { headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (current !== generation) return;
    if (response.status === 403) {
      try { sessionStorage.removeItem('grid-access'); } catch {}
      token = '';
      return show([], 'Access ended. Ask the camera admin for a new link.');
    }
    if (!response.ok) throw new Error();
    const players = await response.json();
    if (current !== generation) return;
    show(players, players.length ? '' : 'Waiting for the lineup');
  } catch {
    if (current !== generation) return;
    show([], 'Connection lost. Retrying…');
  }
  timer = setTimeout(refresh, 4000);
}
document.addEventListener('visibilitychange', refresh);
refresh();

// A second link opened in this tab must replace the previous session.
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
