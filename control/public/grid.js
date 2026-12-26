// The live view: every camera in scope with its controls, or, for the broadcast, one camera, one team or whoever the observer watches, and nothing else.
import { fiveOf } from './board-core.js';
import { createFeed } from './feed.js';
import { createSpeech, level } from './speech.js';
import { createMemory, createRouter, waysFor } from './route.js';
import { firstFrame, parseLink, watch } from './watch.js';
import { createRecording, dayFolder, pickTypes, testFolder } from './record-core.js';

const KEY = 'grid-access', GRACE_MS = 60_000, AWAY_MS = 5 * 60_000;
// The observer often comes back to somebody they just left, so that picture stays large for a while.
const LINGER_MS = 10_000;
const onAir = Boolean(window.obsstudio);
// A tile this low is fine with a small picture, unless it's recorded. What goes on air gets one only where it loses no detail.
const SMALL_PX = onAir ? 270 : 360;
const memory = createMemory(localStorage);
const grid = document.querySelector('main'), notice = document.getElementById('notice');
const tiles = new Map();
let hash = location.hash, blocked = 'Open a view link from PD access.';
if (hash) history.replaceState(null, '', location.pathname);
try {
  if (hash) sessionStorage.setItem(KEY, hash.slice(1));
  else hash = '#' + (sessionStorage.getItem(KEY) ?? '');
} catch { /* Storage is optional. */ }
let link = parseLink(hash);
// A view link is for the broadcast, in OBS or any other program: a picture, a name, and a green border while they speak.
const watched = Boolean(link?.watched), single = watched || link?.streams.length === 1, team = link?.streams.length > 1, clean = single || team;
document.body.classList.toggle('clean', clean);
document.body.classList.toggle('single', single);
document.body.classList.toggle('team', team);
document.body.classList.toggle('watched', watched);
document.body.classList.toggle('silent', clean && onAir);   // status text must never go on air

function fit() {
  if (watched) return;
  if (team) return grid.style.setProperty('--columns', tiles.size || 1);
  let best = 0, columns = 1;
  for (let n = 1; n <= tiles.size; n++) {
    const width = Math.min(innerWidth / n, innerHeight * 16 / 9 / Math.ceil(tiles.size / n));
    if (width > best) { best = width; columns = n; }
  }
  grid.style.setProperty('--columns', columns);
  grid.style.setProperty('--rows', Math.ceil(tiles.size / columns) || 1);
}
addEventListener('resize', fit);

const el = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
const button = (text, run) => Object.assign(el('button', text), { type: 'button', onclick: run });

// ---- recording: every camera shown here, into a folder on this computer ----
let recording = null, since = 0, clock = 0;
const bar = el('div'), record = button('Record', () => recording ? stopRecording() : startRecording()), told = el('p');
bar.id = 'bar'; told.setAttribute('role', 'status');
bar.append(record, told);
const PROBLEMS = {
  full: 'The disk is full. Recording has stopped.', slow: 'That folder is too slow to record to. Recording has stopped.',
  blocked: 'Can’t write to that folder. Choose another one.', format: 'This browser can’t record these cameras. Use the latest Chrome or Edge.',
};
const TITLE = document.title;
function say(text, wrong = false) { told.textContent = text; bar.toggleAttribute('data-wrong', wrong); }
async function startRecording() {
  if (!window.showDirectoryPicker || !pickTypes().length) return say('Open this page in Chrome or Edge on a computer to record.', true);
  let folder;
  // Remembered by the browser: it opens at the same place next time.
  try { folder = await showDirectoryPicker({ id: 'isec-camera', mode: 'readwrite', startIn: 'videos' }); }
  catch (e) { return e?.name === 'AbortError' ? undefined : say(PROBLEMS.blocked, true); }
  record.disabled = true;
  try {
    const wrong = await testFolder(folder);
    if (wrong) return say(PROBLEMS[wrong], true);
    const day = await folder.getDirectoryHandle(dayFolder(new Date()), { create: true });
    recording = createRecording({ folder: day, types: pickTypes(), onProblem: why => { ended(); say(PROBLEMS[why], true); } });
    since = Date.now(); clock = setInterval(tick, 1000);
    record.textContent = 'Stop recording'; document.body.toggleAttribute('data-recording', true); document.title = `Recording – ${TITLE}`;
    for (const t of tiles.values()) t.taped();
    tick();
    function tick() { const s = Math.floor((Date.now() - since) / 1000), n = recording.count(); say(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}, ${n} camera${n === 1 ? '' : 's'}, saved to ${folder.name}`); }
  } catch { recording = null; say(PROBLEMS.blocked, true); } finally { record.disabled = false; }
}
function ended() { clearInterval(clock); recording = null; record.textContent = 'Record'; document.body.toggleAttribute('data-recording', false); document.title = TITLE; }
async function stopRecording() {
  const last = recording;
  ended(); record.disabled = true; say('Saving…');
  await last.stop();
  record.disabled = false; if (!bar.hasAttribute('data-wrong')) say('Saved.');
}
addEventListener('beforeunload', e => { if (recording) e.preventDefault(); });
// The controls show while the mouse moves, and never in OBS.
if (!clean && !onAir) document.body.append(bar);
let still = 0;
const awake = () => { document.body.toggleAttribute('data-awake', true); clearTimeout(still); still = setTimeout(() => document.body.toggleAttribute('data-awake', false), 3000); };
if (!onAir) for (const type of ['pointermove', 'pointerdown', 'keydown']) addEventListener(type, awake);

/** Why there is no picture, in words for the PD. */
const REASONS = {
  404: 'Offline',
  503: 'This camera already has all the views it can send. Close one to watch here.',
  504: 'The player’s page isn’t answering. Retrying…',
};
// An error with neither a status nor a network fault is a connection between the two browsers that never opened.
const because = e => REASONS[e.status] ?? (e.status || e instanceof TypeError ? 'Connecting…' : 'Can’t connect to this player’s network. Retrying…');

function tile(stream) {
  const name = el('span'), message = el('p'), sound = button('Turn sound on', () => { loud = !(loud && !video.muted); listen(); });
  const caption = el('figcaption', name);
  const root = el('figure', caption, ...(clean ? [] : [message, sound]));
  const videos = [], speech = createSpeech();   // two videos while one takes over from another
  let ice, over = false, muted = false, called = '', video, peer, router, ways, playing, loud = clean, shown = !watched, left = -LINGER_MS;   // for the broadcast, so the mic is on
  sound.className = 'sound'; sound.hidden = true;
  /** Browsers start a page silent until somebody clicks in it. OBS doesn't. */
  function listen() {
    if (!video) return;
    video.muted = !loud || muted || !shown;
    video.play().catch(() => { if (video) { video.muted = true; video.play().catch(() => {}); say(); } });
    say();
  }
  function say() { sound.hidden = !video || muted; sound.textContent = video && !video.muted ? 'Turn sound off' : 'Turn sound on'; }
  /** What there is to record, or nothing. */
  function taped() { if (recording && feed.playing() && video?.srcObject) recording.add(stream, called, video.srcObject, video.videoHeight); }
  const small = () => !shown && performance.now() - left >= LINGER_MS || !single && !recording && root.clientHeight * devicePixelRatio <= SMALL_PX;
  /** Tries another way to this camera, and keeps it once it shows the picture. */
  function change(to) {
    feed.swap({ route: to, instead: playing }, worked => {
      if (worked) { router.moved(to); memory.set(stream, to); return; }
      const other = router.stuck(to, performance.now());
      if (other !== undefined) change(other);
    });
  }
  /** An admin hid the addresses or showed them again: a picture that came up with the old servers moves to the new ones. */
  function renew() { if (feed.playing() && ways !== `${waysFor(ice)}`) feed.swap({ instead: playing }, worked => { if (!worked) ways = undefined; }); }
  const feed = createFeed({
    open({ signal, onFail, route, instead }) {
      if (ways !== `${waysFor(ice)}`) { ways = `${waysFor(ice)}`; router = createRouter(waysFor(ice), memory.get(stream)); } else if (route === undefined) router.reset(router.route);
      const mine = video = el('video');
      video.muted = video.playsInline = video.autoplay = true;
      video.onresize = () => { if (video === mine) recording?.resized(stream, mine.videoHeight); };
      let line; videos.push(mine); root.insertBefore(video, caption);
      signal.addEventListener('abort', () => { mine.remove(); videos.splice(videos.indexOf(mine), 1); if (video === mine) { recording?.remove(stream); video = videos.at(-1); say(); } if (!videos.length) { peer = undefined; root.toggleAttribute('data-on', false); } });
      return watch({ url: `/api/direct/${stream}`, token: link.token, ice, video, signal, onFail, onPeer: pc => { line = pc; }, small, route: route ?? router.route, router, onRoute: change, instead })
        .then(async view => { await firstFrame(mine); playing = view.id; peer = line; root.toggleAttribute('data-on', true); listen(); });
    },
    onState(state, error) {
      message.textContent = state === 'playing' ? '' : state === 'offline' ? over ? 'Match over' : 'Offline' : error ? because(error) : 'Connecting…';
      if (state === 'playing') { notice.textContent = ''; taped(); }
    },
  });
  return {
    root, stop: feed.stop, playing: feed.playing, taped,
    /** A page that a browser started silent. */
    unblock() { if (loud && !muted && shown && video?.muted) listen(); },
    /** The one the observer watches, or not. Its connection is up already, so this is a cut. */
    air(on) { if (shown !== on) { shown = on; left = performance.now(); root.toggleAttribute('data-shown', on); listen(); } },
    speaking(now) { root.toggleAttribute('data-speaking', speech(peer && !muted ? level(peer, now) : 0, now)); },
    update(player, servers) {
      called = [player.seat, player.name].filter(Boolean).join(' '); name.textContent = clean ? player.name : called;
      if (muted !== player.muted) { muted = player.muted; listen(); }
      sound.setAttribute('aria-label', `Sound of ${player.name}`); ice = servers; over = player.endsIn === 0; feed.update(player); renew(); if (over && !feed.playing()) message.textContent = 'Match over';
    },
  };
}

function show(feeds, ice, text) {
  notice.textContent = text;
  const keep = new Set(feeds.map(f => f.stream));
  for (const [id, t] of tiles) if (!keep.has(id)) { t.stop(); t.root.remove(); tiles.delete(id); }
  feeds.forEach((f, index) => {
    if (!tiles.has(f.stream)) tiles.set(f.stream, tile(f.stream));
    const t = tiles.get(f.stream);
    if (grid.children[index] !== t.root) grid.insertBefore(t.root, grid.children[index] ?? null);
    t.update(f, ice);
  });
  cut(); fit();
}
const clear = text => show([], [], text);

let timer, away = 0, generation = 0, heard = performance.now();
async function refresh() {
  const current = ++generation;
  clearTimeout(timer);
  if (!link) return clear(blocked);
  // OBS hides a page whose scene isn't on, so there the cameras stay connected. A forgotten tab lets go of them after a while.
  away = document.hidden ? away || performance.now() : 0;
  if (away && !clean && !onAir && !recording && performance.now() - away >= AWAY_MS) { clear(''); timer = 0; return; }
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
    const { feeds, ice } = await response.json();
    if (current !== generation) return;
    const shown = !clean || watched ? feeds : fiveOf(link.streams.flatMap(s => feeds.find(f => f.stream === s) ?? []));
    heard = performance.now();
    show(shown, ice, shown.length ? '' : clean ? 'This access doesn’t cover this camera.' : 'Waiting for the lineup…');
  } catch {
    if (current !== generation) return;
    const text = 'Can’t reach the server. Retrying…';
    // By now nobody can say whether these cameras are still allowed. Player pages stop sending after the same time.
    if (performance.now() - heard >= GRACE_MS) clear(text);
    else if (![...tiles.values()].some(t => t.playing())) notice.textContent = text;
  }
  timer = setTimeout(refresh, 4000);
}

// Every camera stays connected with a small picture. Whoever the observer watches in the game is shown, and gets the full one.
let target = '';
function cut() { if (watched) for (const [stream, t] of tiles) t.air(stream === target); }
async function follow() {
  let pause = 50;
  try {
    const r = await fetch(`/api/observer?was=${target}`, { headers: { Authorization: 'Bearer ' + link.token }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (r.status === 403) return;   // refresh() finds out too, and says so
    if (r.ok) { target = (await r.json()).stream ?? ''; cut(); } else pause = 2000;
  } catch { pause = 1000; }
  setTimeout(follow, pause);
}
if (watched) follow();
document.addEventListener('visibilitychange', refresh);
setInterval(() => { const now = performance.now(); for (const t of tiles.values()) t.speaking(now); }, 100);
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { for (const t of tiles.values()) t.unblock(); });
// End the sessions now, so their places are free at once.
addEventListener('pagehide', () => { generation++; clearTimeout(timer); clear(''); });
addEventListener('pageshow', e => { if (e.persisted) refresh(); });
refresh();

// A second link opened in this tab must replace the previous session.
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
