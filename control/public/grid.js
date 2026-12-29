// The live view: every camera in scope with its controls, or, for the broadcast, one camera, one team or whoever the observer watches, and nothing else.
import { fiveOf } from './board-core.js';
import { createDirector } from './director-core.js';
import { createFeed } from './feed.js';
import { createSpeech, level } from './speech.js';
import { isDirectOnly } from './player-core.js';
import { createMemory, createRouter, waysFor } from './route.js';
import { headCentre } from './avatar-core.js';
import { firstFrame, parseLink, watch } from './watch.js';
import { createClips, titleOf } from './clips-core.js';
import { createRecording, dayFolder, folderIO, pickTypes, problemOf, testFolder, time } from './record-core.js';
import { timeline, timelineQueue, writeText } from './timeline-core.js';

const KEY = 'grid-access', GRACE_MS = 60_000, AWAY_MS = 5 * 60_000;
// The observer often comes back to somebody they just left, so that picture stays large for a while.
const LINGER_MS = 10_000;
const onAir = Boolean(window.obsstudio);
// A tile this low is fine with a small picture, unless it's recorded. What goes on air gets one only where it loses no detail.
const SMALL_PX = onAir ? 270 : 360;
let store;
try { store = localStorage; } catch { /* Storage is optional. */ }
const memory = createMemory(store);
let hub = false;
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
  if (team) return grid.style.setProperty('--columns', `${tiles.size || 1}`);
  let best = 0, columns = 1;
  for (let n = 1; n <= tiles.size; n++) {
    const width = Math.min(innerWidth / n, innerHeight * 16 / 9 / Math.ceil(tiles.size / n));
    if (width > best) { best = width; columns = n; }
  }
  grid.style.setProperty('--columns', `${columns}`);
  grid.style.setProperty('--rows', `${Math.ceil(tiles.size / columns) || 1}`);
}
addEventListener('resize', fit);

const el = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
const button = (text, run) => Object.assign(el('button', text), { type: 'button', onclick: run });

// ---- recording and clips: every camera shown here, into a folder on this computer ----
let recording = null, clips = null, since = 0, clock = 0, line = async () => true, lined = [], listening = false, heardOf = null;
const bar = el('div'), said = () => Object.assign(el('p'), { role: 'status' });
const record = button('Record', () => recording ? stopRecording() : startRecording()), told = said();
const clip = button('Clip reactions', () => clips ? stopClips() : startClips()), clipNow = button('Clip now', () => { clips?.save('Clip'); note(clipping, 'Saving…'); }), clipping = said();
let saving = 0;
const retries = new Map();
function retryTimeline(status, save) {
  const btn = button('Retry timeline', async () => {
    btn.disabled = true;
    try {
      if (await save()) {
        retries.delete(btn);
        btn.remove();
        if (!recording && status === told) note(told, 'Saved');
      }
    } finally { btn.disabled = false; }
  });
  retries.set(btn, save);
  status.after(btn);
  note(status, 'Video saved. Timeline failed.', true);
}
const elapsed = el('span');
elapsed.setAttribute('aria-hidden', 'true');
bar.id = 'bar'; clipNow.hidden = true;
for (const group of [[record, elapsed, told], [clip, clipNow, clipping]]) { const row = el('div'); row.append(...group); bar.append(row); }
const PROBLEMS = {
  full: 'The disk is full.', slow: 'That folder is too slow.',
  blocked: 'Can’t write to that folder. Choose another one.', format: 'This browser can’t record these cameras. Use the latest Chrome or Edge.',
};
const TITLE = document.title;
function note(p, text, wrong = false) { p.textContent = text; p.toggleAttribute('data-wrong', wrong); }
/** A folder that can be written to, or nothing, and then `p` says why. */
async function choose(p) {
  if (!window.showDirectoryPicker || !pickTypes().length) return void note(p, 'Open this page in Chrome or Edge on a computer.', true);
  try {
    // Remembered by the browser: it opens at the same place next time.
    const folder = await showDirectoryPicker({ id: 'isec-camera', mode: 'readwrite', startIn: 'videos' }), wrong = await testFolder(folder);
    if (wrong) return void note(p, PROBLEMS[wrong], true);
    return { name: folder.name, day: await folderIO(folder.getDirectoryHandle(dayFolder(new Date()), { create: true })) };
  } catch (e) { if (e?.name !== 'AbortError') note(p, PROBLEMS[problemOf(e)], true); }
}
const capturePool = new Map();
const tapes = () => [recording, clips].filter(Boolean);
async function startRecording() {
  record.disabled = true;
  const to = await choose(told);
  record.disabled = false;
  if (!to) return;
  recording = createRecording({ folder: to.day, pool: capturePool, types: pickTypes(), onProblem: () => { void stopRecording(); } });
  const mine = recording, name = `Timeline ${time(new Date())}`, marks = lined = [];
  // Written again every minute, so that a crash leaves one that is nearly complete.
  line = timelineQueue(() => writeText(to.day, `${name}.xml`, timeline({ name, clips: mine.clips(), marks })));
  note(told, `Recording to ${to.name}`);
  events();
  let saved = since = Date.now(); clock = setInterval(tick, 1000);
  record.textContent = 'Stop recording'; document.body.toggleAttribute('data-recording', true); document.title = `Recording – ${TITLE}`;
  for (const t of tiles.values()) t.taped();
  if (recording === mine) tick();
  function tick() { if (Date.now() - saved >= 60_000) { saved = Date.now(); line().then(ok => { if (recording === mine) note(told, ok ? `Recording to ${to.name}` : 'Timeline pending', !ok); }); } const s = Math.floor((Date.now() - since) / 1000), n = recording.count(); elapsed.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}, ${n} camera${n === 1 ? '' : 's'}`; }
}
function ended() { clearInterval(clock); elapsed.textContent = ''; recording = null; record.textContent = 'Record'; document.body.toggleAttribute('data-recording', false); document.title = TITLE; }
async function stopRecording() {
  const last = recording, write = line;
  ended(); record.disabled = true; note(told, 'Saving…');
  saving++;
  try {
    const problem = await last.stop();
    const ok = await write();
    if (problem) note(told, PROBLEMS[problem], true);
    else if (!last.clips().length) note(told, 'No video recorded', true);
    else if (!ok) retryTimeline(told, write);
    else note(told, 'Saved');
  } catch { note(told, 'Save failed', true); }
  finally { saving--; record.disabled = false; }
}
async function startClips() {
  clip.disabled = true;
  const to = await choose(clipping);
  clip.disabled = false;
  if (!to) return;
  clips = createClips({ folder: to.day, pool: capturePool, types: pickTypes(), onProblem: why => { clipsOff(); note(clipping, PROBLEMS[why], true); }, onTimelineFailure: again => retryTimeline(clipping, again), onSaved: name => note(clipping, `Saved ${name}`) });
  clip.textContent = 'Stop clips'; clipNow.hidden = false;
  for (const t of tiles.values()) t.taped();
  if (!clips) return;
  note(clipping, 'Waiting for CS2'); heardOf = () => note(clipping, `Saving clips to ${to.name}`);
  events();
}
/** Aces, clutches and rounds, from the file for CS2 that follows the observer too: for the clips, and for the marks of a recording. */
async function events() {
  if (listening) return;
  listening = true;
  for (let after = ''; tapes().length;) {
    const r = await fetch(`/api/observer/moments?rounds=1&after=${after}`, { headers: { Authorization: 'Bearer ' + link?.token }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000) }).then(r => r.ok ? r.json() : null, () => null);
    if (!r) { await new Promise(next => setTimeout(next, 2000)); continue; }
    if (r.on && clips) { heardOf?.(); heardOf = null; }
    after = r.last;
    for (const m of r.moments) {
      if (recording) lined.push({ at: Date.now() - m.ago, name: m.kind === 'round' ? `Round ${m.n}` : titleOf(m) });
      if (clips && m.kind !== 'round') { clips.save(titleOf(m)); note(clipping, 'Saving…'); }
    }
  }
  listening = false;
}
function clipsOff() { clips = null; clip.textContent = 'Clip reactions'; clipNow.hidden = true; }
async function stopClips() {
  const last = clips; clipsOff(); note(clipping, ''); saving++; clip.disabled = true;
  try { await last.stop(); } finally { saving--; clip.disabled = false; }
}
addEventListener('beforeunload', e => { if (recording || clips || saving || retries.size) { e.preventDefault(); e.returnValue = true; } });
// The controls show while the mouse moves, and never in OBS.
if (!clean && !onAir) {
  // This reads the PD's existing connections. No extra upload, recording, report, or broadcast overlay.
  const panel = el('section'), summary = said(), list = el('ul');
  const check = button('Check paths', () => {
    panel.hidden = !panel.hidden;
    check.setAttribute('aria-expanded', String(!panel.hidden));
    check.textContent = panel.hidden ? 'Check paths' : 'Close check';
    render();
  });
  panel.id = 'paths'; panel.hidden = true;
  check.setAttribute('aria-controls', panel.id); check.setAttribute('aria-expanded', 'false');
  panel.setAttribute('aria-label', 'Private camera check'); panel.tabIndex = 0;
  panel.append(summary, list); bar.append(check, panel); document.body.append(bar);
  function render() {
    if (panel.hidden) return;
    const results = [...tiles.values()].map(t => t.result());
    const count = results.filter(r => r.ready).length;
    const status = `${count} of ${results.length} ready on this computer`;
    if (summary.textContent !== status) summary.textContent = status;
    list.replaceChildren(...results.map(r => el('li', el('strong', r.name), el('span', r.text))));
  }
  setInterval(render, 500);
  addEventListener('keydown', e => { if (!panel.hidden && e.key === 'Escape') { check.click(); check.focus(); } });
}
let still = 0;
const awake = () => { document.body.toggleAttribute('data-awake', true); clearTimeout(still); still = setTimeout(() => document.body.toggleAttribute('data-awake', false), 3000); };
if (!onAir) for (const type of ['pointermove', 'pointerdown', 'keydown']) addEventListener(type, awake);

/** Why there is no picture, in words for the PD. */
const REASONS = {
  404: 'Offline',
  422: 'Direct path unavailable. Check the network.',
  429: 'Too many requests. Retrying…',
  503: 'This camera already has all the views it can send. Close one to watch here.',
  504: 'The player’s page isn’t answering. Retrying…',
};
// An error with neither a status nor a network fault is a connection between the two browsers that never opened.
const because = (e, ice) => REASONS[e.status] ?? (e.name === 'TimeoutError' ? 'Connection timed out. Retrying…' :
  e.status || e instanceof TypeError ? 'Connecting…' : isDirectOnly(ice) ? REASONS[422] : 'Can’t connect to this player’s network. Retrying…');

function tile(stream) {
  const name = el('span'), message = el('p'), sound = button('Turn sound on', () => { loud = !(loud && !video.muted); listen(); });
  const caption = el('figcaption', name);
  const card = el('div'), root = el('figure', ...(clean ? [card, caption] : [caption, message, sound]));
  card.className = 'card';
  let face;
  /** What stands in for a missing picture on air: their photo on ISEC's blue, or its logo. */
  async function dress(photo) {
    if (!clean || face === photo) return;
    face = photo; card.replaceChildren();
    if (!photo) return;
    try {
      const r = await fetch(`/api/grid/${stream}/photo?v=${encodeURIComponent(photo)}`, { headers: { Authorization: 'Bearer ' + link.token }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error();
      const file = new FileReader(), img = new Image(), blob = await r.blob();
      await new Promise((done, fail) => { file.onload = done; file.onerror = fail; file.readAsDataURL(blob); });
      img.alt = ''; img.src = `${file.result}`; await img.decode();
      if (face !== photo) return;
      const w = 160, h = Math.round(w * img.naturalHeight / img.naturalWidth), g = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, w, h);
      img.toggleAttribute('data-cutout', headCentre(g.getImageData(0, 0, w, h).data.filter((_, i) => i % 4 === 3), w, h) !== null);
      card.replaceChildren(img);
    } catch { if (face === photo) face = undefined; }   // the next refresh tries again
  }
  const videos = [], speech = createSpeech();   // two videos while one takes over from another
  let context, sample, ice, over = false, muted = false, called = '', video, peer, router, ways, playing, loud = clean, shown = !watched, left = -LINGER_MS;   // for the broadcast, so the mic is on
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
  function taped() { if (feed.playing() && video?.srcObject) for (const t of tapes()) t.add(stream, called, video.srcObject, video.videoHeight); }
  const small = () => !shown && performance.now() - left >= LINGER_MS || !single && !tapes().length && root.clientHeight * devicePixelRatio <= SMALL_PX;
  /** Tries another way to this camera, and keeps it once it shows the picture. */
  function change(to) {
    feed.swap({ route: to, instead: playing }, worked => {
      if (worked) { router.moved(to); memory.set(stream, to, context); return; }
      const other = router.stuck(to, performance.now());
      if (other !== undefined) change(other);
    });
  }
  function forget() { memory.set(stream, ''); router?.reset(''); }
  const feed = createFeed({
    open({ signal, onFail, route, instead }) {
      if (ways !== context) { ways = context; router = createRouter(waysFor(ice), memory.get(stream, context)); }
      else if (route === undefined) router.reset(router.route);
      // A candidate route must show a frame before it can own the recording.
      const mine = el('video');
      mine.muted = mine.playsInline = mine.autoplay = true;
      mine.onresize = () => { if (video === mine) capturePool.get(mine.srcObject)?.resize(mine.videoHeight); };
      let line; videos.push(mine); root.insertBefore(mine, caption);
      signal.addEventListener('abort', () => {
        mine.remove(); videos.splice(videos.indexOf(mine), 1);
        if (video === mine) { for (const t of tapes()) t.remove(stream); video = undefined; say(); }
        if (!videos.length) { peer = undefined; root.toggleAttribute('data-on', false); }
      });
      const failed = error => { if (!signal.aborted && (!instead || line === peer)) forget(); onFail(error); };
      return watch({ url: `/api/direct/${stream}`, token: link.token, ice, video: mine, signal, onFail: failed, onPeer: pc => { line = pc; },
        onMetrics: metrics => { if (line === peer || !peer) sample = { ...metrics, at: performance.now() }; },
        small, route: route ?? router.route, router, onRoute: change, instead })
        .then(async view => {
          await firstFrame(mine);
          if (signal.aborted) return;
          if (line !== peer && peer) sample = undefined;
          video = mine; playing = view.id; peer = line; root.toggleAttribute('data-on', true); listen();
        }, error => { if (!signal.aborted && !instead) forget(); throw error; });
    },
    onState(state, error) {
      message.textContent = state === 'playing' ? '' : state === 'offline' ? over ? 'Match over' : 'Offline' : error ? because(error, ice) : 'Connecting…';
      if (state === 'playing') { notice.textContent = ''; taped(); }
    },
  });
  return {
    root, stop: feed.stop, playing: feed.playing, taped, forget,
    result() {
      const m = sample;
      if (!feed.playing() || !m || performance.now() - m.at > 1500)
        return { name: called, ready: false, text: message.textContent || 'Unavailable' };
      const ready = m.ready && !muted && !hub;
      const status = ready ? 'Ready' : !m.picture ? 'Video stalled' : muted ? 'Muted' : !m.sound ? 'Waiting for audio' : 'Checking path';
      const path = hub ? 'Hub, upstream unknown' : m.route;
      const loss = m.loss === null ? 'loss unknown' : `${(100 * m.loss).toFixed(1)}% loss`;
      return { name: called, ready, text: `${status}. ${path}. First frame ${m.firstFrameMs} ms, ${m.stalls} stalls, ${loss}.` };
    },
    /** A page that a browser started silent. */
    unblock() { if (loud && !muted && shown && video?.muted) listen(); },
    /** The one the observer watches, or not. Its connection is up already, so this is a cut. */
    air(on) { if (shown !== on) { shown = on; left = performance.now(); root.toggleAttribute('data-shown', on); listen(); } },
    speaking(now) { root.toggleAttribute('data-speaking', speech(peer && !muted ? level(peer, now) : 0, now)); },
    talks: () => root.hasAttribute('data-speaking'),
    update(player, servers) {
      dress(player.photo);
      called = [player.seat, player.name].filter(Boolean).join(' '); name.textContent = clean ? player.name : called;
      if (muted !== player.muted) { muted = player.muted; listen(); }
      sound.setAttribute('aria-label', `Sound of ${player.name}`); ice = servers; over = player.endsIn === 0;
      const next = `${player.version}:${hub ? 'hub' : waysFor(ice).join(',')}`;
      if (context !== next) { if (context) forget(); sample = undefined; context = next; }
      feed.update({ ...player, version: context });
      if (over && !feed.playing()) message.textContent = 'Match over';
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
  if (away && !clean && !onAir && !tapes().length && performance.now() - away >= AWAY_MS) { stopGrid(); timer = 0; return; }
  try {
    const response = await fetch('/api/grid', { headers: { Authorization: 'Bearer ' + link.token },
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (current !== generation) return;
    if (response.status === 403) {
      try { sessionStorage.removeItem(KEY); } catch {}
      link = null;
      stopGrid(); return clear(blocked = 'This access has ended. Ask the ISEC admin for a new link.');
    }
    if (!response.ok) throw new Error();
    const { feeds, ice, directOnly } = await response.json();
    if (current !== generation) return;
    hub = response.headers.get('X-ISEC-Hub') === '1';
    if (!Array.isArray(ice) || (directOnly && !isDirectOnly(ice))) { clear('Check the video route in Settings.'); throw new Error(); }
    const shown = !clean || watched ? feeds : fiveOf(link.streams.flatMap(s => feeds.find(f => f.stream === s) ?? []));
    heard = performance.now();
    show(shown, hub ? [] : ice, shown.length ? '' : clean ? 'This access doesn’t cover this camera.' : 'Waiting for the lineup…');
  } catch {
    if (current !== generation) return;
    const text = 'Can’t reach the server. Retrying…';
    // By now nobody can say whether these cameras are still allowed. Player pages stop sending after the same time.
    // On air their cards stay, so that nothing leaves a hole.
    if (performance.now() - heard >= GRACE_MS) { if (clean && tiles.size) { for (const t of tiles.values()) t.stop(); notice.textContent = text; } else clear(text); }
    else if (![...tiles.values()].some(t => t.playing())) notice.textContent = text;
  }
  timer = setTimeout(refresh, 4000);
}

// Every camera stays connected with a small picture. Whoever the observer watches in the game is shown, and gets the full one.
let target = '', game = null;
const direct = link?.auto && createDirector();
function cut() { if (watched) for (const [stream, t] of tiles) t.air(stream === target); }
/** Between rounds the picture goes to whoever talks. */
function pick(now) {
  const to = direct({ now, on: !!game?.on, round: !!game?.round, watched: game?.stream ?? '', best: game?.best, talking: [...tiles].filter(([, t]) => t.talks()).map(([s]) => s), live: [...tiles].filter(([, t]) => t.playing()).map(([s]) => s) });
  if (to !== target) { target = to; cut(); }
}
async function follow() {
  let pause = 50;
  try {
    const r = await fetch(`/api/observer?was=${game?.stream ?? ''}&round=${!!game?.round}`, { headers: { Authorization: 'Bearer ' + link.token }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (r.status === 403) return;   // refresh() finds out too, and says so
    if (r.ok) { game = await r.json(); if (!direct) { target = game.stream ?? ''; cut(); } } else pause = 2000;
  } catch { pause = 1000; }
  setTimeout(follow, pause);
}
if (watched) follow();
// Grid, recorder and clips share one upload per player. A second private grid waits for the first to close.
// A browser without Web Locks keeps the previous behaviour. Broadcast sources are independent.
let release, waiting, active = false;
async function startGrid() {
  if (active || waiting) return;
  const run = () => { active = true; refresh(); };
  if (clean || onAir || !link || !navigator.locks || !crypto.subtle) return run();
  const request = waiting = new AbortController();
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(link.token));
    const name = 'isec-grid-' + new Uint8Array(digest).join('-');
    if (request.signal.aborted) return;
    setTimeout(() => {
      if (waiting === request) notice.textContent = 'Grid already open. Close the other tab to watch here.';
    }, 200);
    await navigator.locks.request(name, { signal: request.signal }, () => new Promise(resolve => {
      release = resolve; waiting = null; notice.textContent = 'Loading cameras…'; run();
    }));
  } catch { if (!request.signal.aborted) { waiting = null; run(); } }
}
function stopGrid() {
  generation++; clearTimeout(timer); clear(''); active = false;
  waiting?.abort(); waiting = null; release?.(); release = null;
}
document.addEventListener('visibilitychange', () => { if (active) refresh(); else if (!document.hidden) startGrid(); });
function networkChanged() { for (const t of tiles.values()) t.forget(); }
navigator.connection?.addEventListener('change', networkChanged);
addEventListener('online', networkChanged);
setInterval(() => { const now = performance.now(); for (const t of tiles.values()) t.speaking(now); if (direct) pick(now); }, 100);
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { for (const t of tiles.values()) t.unblock(); });
// End the sessions now, so their places are free at once.
addEventListener('pagehide', stopGrid);
addEventListener('pageshow', e => { if (e.persisted) startGrid(); });
startGrid();

// A second link opened in this tab must replace the previous session.
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
