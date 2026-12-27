import { SMALL, acquire, acquireMic, createEaser, connectionWarning, limitSender, post, sending, sendingAdvice, virtualCamera, zone } from './player-core.js';
import { createSharer } from './direct.js';
import { STRINGS } from './player-i18n.js';
import { createSetup } from './setup.js';
import { fillAvatar } from './avatar-core.js';

/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
// On a poor mobile connection a stylesheet can get lost, and the page would stay unstyled. Ask for it again.
for (const link of document.querySelectorAll('link[rel=stylesheet]')) (function look(from, tries) {
  let rules = 0;
  try { rules = from.sheet.cssRules.length; } catch { /* it never arrived */ }
  if (rules || !tries) return;
  const again = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${link.getAttribute('href')}?again=${tries}` });
  again.onerror = () => { again.remove(); setTimeout(look, 2000, from, tries - 1); };
  document.head.append(again);
})(link, 5);
const ui = { who: $('who'), state: $('state'), video: $('preview'), hint: $('hint'), cam: $('camera'), quality: $('quality'), go: $('go'),
  facing: $('facing'), pre: $('pre'), res: $('s-res'), fps: $('s-fps'), br: $('s-br'), codec: $('s-codec'), msg: $('msg') };

const t = (k, ...a) => { const v = STRINGS[k]; return typeof v === 'function' ? v(...a) : v; };

// Token comes from the URL fragment (QR code or link; never sent to the server in a URL). Move it out of the
// address bar so it can't leak through screenshots or screen shares; keep it for this tab only.
const KEY = 'isec-cam-token';
let token = location.hash.slice(1);
if (token) history.replaceState(null, '', location.pathname);
try {
  if (token) sessionStorage.setItem(KEY, token);
  else token = sessionStorage.getItem(KEY) ?? '';
} catch { /* The current link works without storage. */ }

// This browser's own key: a check that it's the player holds for this device only.
const deviceKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
let device = deviceKey();
try {
  const known = localStorage.getItem('isec-cam-device');
  if (/^[A-Za-z0-9_-]{43}$/.test(known ?? '')) device = known; else localStorage.setItem('isec-cam-device', device);
} catch { /* A reload asks for the check again. */ }

let setup = null, endAt = 0;
let opening = false, revoked = false, live = false;
let session = null, stream = null, sharer = null, easeTimer = 0, wake = null, statTimer = 0;
let online = false, views = 0;   // whether the server is reached, and how many viewers are connected
let pick = {}, measured = null, lastBytes = 0, lastTs = 0, lastReport = 0, msgKey = '';

const setState = k => { ui.state.dataset.state = { live: 'live', connecting: 'warn', reconnecting: 'warn', unavailable: 'error', revokedBadge: 'error' }[k] ?? 'idle'; ui.state.dataset.t = k; ui.state.textContent = t(k); };
const say = (k, kind = '') => { msgKey = k; ui.msg.textContent = k ? t(k) : ''; ui.msg.dataset.kind = kind; };
const mobile = matchMedia('(pointer: coarse)').matches;

/** The player's name and face at the top. The photo needs the link's token, so it can't be a plain image address. */
async function showMe() {
  const [face, name] = $('me').children;
  name.textContent = session.name; fillAvatar(face, session.name); $('me').hidden = false;
  if (!session.photo) return;
  try {
    const r = await fetch(`/api/player/photo?v=${encodeURIComponent(session.photo)}`, { headers: { authorization: `Bearer ${token}` }, credentials: 'omit', redirect: 'error' });
    if (!r.ok) return;
    const file = new FileReader();
    file.onload = () => fillAvatar(face, session.name, file.result);
    file.readAsDataURL(await r.blob());
  } catch { /* the letter stays */ }
}

async function init() {
  document.querySelectorAll('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return fatal('noLink');
  const r = await post('/api/player/session', { token, device, zone }).catch(() => null);
  if (r?.status === 429) { setTimeout(init, 10_000); return; }   // busy venue NAT: try again, never a dead end
  if (!r?.ok) return fatal(r?.status === 404 ? 'badLink' : 'offline');
  session = r.body;
  ui.who.textContent = session.name; ui.who.classList.add('sr-only');   // the bar shows it
  showMe();
  document.title = `${session.name} – ISEC Camera`;
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return fatal('noWebrtc');
  setup = createSetup({ token, device, session, mobile, video: ui.video, t: (...a) => t(...a), openCamera, hasCamera: () => !!stream, closeCamera: () => { releaseCamera(); keepAwake(); }, micProblem: () => micWhy, goLive: start });
  sharer = createSharer({ token, device, limit: mobile ? 3 : 5, track: () => stream?.getVideoTracks()[0] ?? null, voice: () => live ? mic : null, tune: (to, small) => { asked.set(to, small); return applyEncoding(to); }, onEnd: ended, onEnding: ending, onMuted: off => { silenced = off; hear(); showMic(); },
    onViews: n => { views = n; showLive(); }, onOnline: up => { online = up; showLive(); }, onBlocked: () => { if (live && !views && !endAt) say('unreachable', 'warn'); } });
  if (mobile) { ui.facing.hidden = false; pick = { facing: 'front' }; }
  if (!setup.begin()) await openCamera();
  navigator.mediaDevices.addEventListener?.('devicechange', listCameras);
}

function hint(k, retryable = false) {
  $('hint-text').dataset.t = k;
  $('hint-text').textContent = t(k);
  $('retry').hidden = !retryable;
  ui.hint.hidden = false;
}

function fatal(k) {
  hint(k, ['offline', 'blocked', 'noCam', 'unplugged'].includes(k));
  ui.go.disabled = true;
  ui.quality.disabled = !session;
  ui.pre.textContent = '';
  setState('unavailable');
}

$('retry').onclick = () => {
  if (!session) { hint('checking'); init(); return; }
  pick = mobile ? { facing: 'front' } : {};
  openCamera();
};

async function listCameras() {
  if (opening || revoked || !navigator.mediaDevices.enumerateDevices) return;
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => []), devs = all.filter(d => d.kind === 'videoinput');
  // Named only once the mic is allowed. Chrome lists the default one twice.
  const mics = all.filter(d => d.kind === 'audioinput' && d.label && !['default', 'communications'].includes(d.deviceId));
  $('mic').replaceChildren(...mics.map(d => { const o = new Option(d.label, d.deviceId); o.selected = d.deviceId === (mic?.getSettings().deviceId ?? micPick); return o; }));
  $('mic-f').hidden = mobile || mics.length < 2;
  const current = stream?.getVideoTracks()[0]?.getSettings().deviceId;
  ui.cam.replaceChildren(...devs.map((d, i) => { const o = new Option(d.label || `${t('camera')} ${i + 1}`, d.deviceId); o.selected = d.deviceId === current; return o; }));
  ui.cam.disabled = devs.length < 2 || opening || revoked;
  $('camera-f').hidden = devs.length < 2;   // phones with one lens per side: Front/Back is enough
}

// Open (or switch to) a camera. While live, the new track replaces the old one on the same connections, so the
// PD's feed never drops. The old track is stopped first: iOS Safari can only run one camera at a time.
function releaseCamera() {
  stream?.getTracks().forEach(tr => tr.stop());
  stream = null; releaseMic();
  ui.video.srcObject = null;
}

// ---- the mic: opens with the camera, and is heard only while live ----
const MIC = 'isec-cam-mic';
let mic = null, micWhy = '', muted = false, silenced = false, micPick = '', micTry = 0;
try { micPick = localStorage.getItem(MIC) ?? ''; } catch { /* the default one */ }

/** `silenced`: by an admin. */
const hear = () => { if (mic) mic.enabled = live && !muted && !silenced; };
function releaseMic() { micTry++; mic?.stop(); holdMic(null); }
/** `why`: the browser's reason for not having one. */
function holdMic(track, why = '') {
  mic = track ?? null;
  micWhy = why && (why === 'NotAllowedError' ? 'mic-blocked' : 'mic-none');
  if (mic) {
    mic.contentHint = 'speech'; hear();
    mic.addEventListener('ended', () => { if (mic === track) releaseMic(); });
  }
  for (const s of sharer?.voices() ?? []) s.replaceTrack(live ? mic : null).catch(() => {});
  showMic();
}
/** Another mic, or one that was blocked before. */
async function openMic() {
  releaseMic();
  const mine = micTry;
  try {
    const got = (await acquireMic(c => navigator.mediaDevices.getUserMedia(c), micPick)).getAudioTracks()[0];
    if (mine !== micTry) return got.stop();
    holdMic(got); listCameras();
  } catch (e) { if (mine === micTry) holdMic(null, e?.name ?? 'none'); }
}
function showMic() {
  $('mute').hidden = !live && !micWhy;
  $('mute').textContent = t(!mic ? 'mic-on' : muted ? 'unmute' : 'mute');
  $('mute').disabled = silenced && !!mic;
  $('mic-why').textContent = micWhy ? t(micWhy) : silenced && live ? t('mic-silenced') : '';
}
$('mute').onclick = () => { if (!mic) { muted = false; openMic(); return; } muted = !muted; hear(); showMic(); };
$('mic').onchange = () => { micPick = $('mic').value; try { localStorage.setItem(MIC, micPick); } catch { /* until a reload */ } openMic(); };

// Another window is in front, such as the game or a capture program: the camera goes on, but its picture isn't on show.
const look = () => { const away = live && !mobile && !document.hasFocus(); document.documentElement.toggleAttribute('data-away', away); $('away').hidden = !away; };
for (const type of ['focus', 'blur']) addEventListener(type, look);

// Developer tools, from protect.js. They end nothing that is live, and otherwise close the page until they are gone.
let closed = false, tools = false;
document.addEventListener('tools', e => {
  tools = /** @type {CustomEvent} */ (e).detail;
  if (live) { lastReport = 0; e.preventDefault(); } else if (tools) { closed = true; releaseCamera(); keepAwake(); }
});

async function openCamera() {
  if (opening || revoked || closed) return;
  opening = true;
  ui.go.disabled = !live;
  ui.cam.disabled = ui.quality.disabled = true;
  const buttons = ui.facing.querySelectorAll('button');
  buttons.forEach(b => { b.disabled = true; });
  if (!live) hint('allow');
  say('');
  releaseCamera();
  try {
    const got = await acquire(c => navigator.mediaDevices.getUserMedia(c), pick, ui.quality.value, micPick), [voice] = got.stream.getAudioTracks();
    stream = new MediaStream(got.stream.getVideoTracks()); holdMic(voice, got.noMic);
    if (revoked || closed) { releaseCamera(); return; }
    const track = stream.getVideoTracks()[0];
    track.contentHint = 'motion';
    track.addEventListener('ended', () => {
      if (track !== stream?.getVideoTracks()[0]) return;
      if (document.hidden) return say('paused', 'warn');   // the phone took it: comeBack() opens it again
      stop(); releaseCamera(); fatal('unplugged');
    });
    track.addEventListener('mute', () => { if (live) say('paused', 'warn'); });
    track.addEventListener('unmute', () => { if (msgKey === 'paused') say(''); });
    ui.video.srcObject = stream; ui.hint.hidden = true; setup.cameraReady();
    if (live) {
      // Not awaited: replaceTrack never settles on a connection that closes meanwhile.
      for (const s of sharer.senders()) switchTrack(s, track);
      showLive();
    }
    if (!live) setState('idle');
    showPreflight();
  } catch (e) {
    if (revoked) return;
    stop(); releaseCamera();
    fatal(e?.name === 'NotAllowedError' ? 'blocked' : 'noCam');
  } finally {
    opening = false;
    ui.go.disabled = $('test').disabled = revoked || !stream;
    ui.quality.disabled = revoked || live;
    buttons.forEach(b => { b.disabled = revoked; b.setAttribute('aria-pressed', String(pick.facing === b.dataset.facing)); });
    listCameras(); keepAwake();
  }
}

const target = () => sending(stream.getVideoTracks()[0].getSettings(), ui.quality.value);

function showPreflight() {
  const { w, h, kbps, fps } = target();
  ui.pre.textContent = t('pre', `${w} × ${h}`, kbps, fps) + (mobile && h > w ? ` ${t('portrait')}` : '');
  if (!live) ui.res.textContent = `${w} × ${h}`;
  const up = navigator.connection?.uplink;
  if (!live && connectionWarning(up ? up * 1000 : undefined, kbps)) say('slow', 'warn');
}

async function switchTrack(to, track) {
  try { await to.replaceTrack(track); await applyEncoding(to); }
  catch { /* a view that was just closing */ }
}

/** What this view gets, before easing. */
function limitsFor(to) {
  const limits = target();
  if (asked.get(to)) { limits.scale *= Math.max(1, Math.min(limits.w, limits.h) / SMALL.height); limits.kbps = Math.min(limits.kbps, SMALL.kbps); }
  return limits;
}
async function applyEncoding(to) {
  if (!stream) return;
  const limits = limitsFor(to);
  limits.scale *= easers.get(to)?.scale ?? 1;
  await limitSender(to, limits);
}

const asked = new WeakMap();   // by view: whether it's a small tile
const easers = new WeakMap();   // by view: each has its own encoder
async function ease() {
  for (const to of sharer.senders()) {
    if (to.transport && to.transport.state !== 'connected') continue;   // nothing is encoded yet, which isn't a slow network
    if (!easers.has(to)) easers.set(to, createEaser());
    let out, from;
    (await to.getStats().catch(() => null))?.forEach(r => { if (r.type === 'outbound-rtp') out = r; else if (r.type === 'media-source') from = r; });
    const camera = from?.framesPerSecond ?? stream?.getVideoTracks()[0]?.getSettings().frameRate;
    if (live && out && easers.get(to).step({ frames: out.framesEncoded ?? 0, taken: from?.frames, camera, at: out.timestamp })) applyEncoding(to);
  }
}

/** Another device took over, or the link is off. */
function ended(why, vpn) {
  if (why === 'over' || why === 'check' || why === 'vpn') { stop(); return { over: () => setup.over(), check: () => setup.recheck(), vpn: () => setup.vpn(vpn) }[why](); }
  revoked = why === 'revoked'; stop();
  if (!revoked) return say('replaced', 'warn');
  releaseCamera(); keepAwake();
  try { sessionStorage.removeItem(KEY); } catch {}
  hint('revoked'); setState('revokedBadge'); ui.go.disabled = ui.cam.disabled = ui.quality.disabled = true;
  ui.facing.hidden = true; ui.pre.textContent = '';
}

function ending(ms) {
  endAt = ms === null ? 0 : Date.now() + ms;
  if (!endAt && msgKey === 'ending') say('');
  tick();
}
/** Counts down to the end of the match. */
function tick() {
  if (!live || !endAt) return;
  const s = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
  msgKey = 'ending'; ui.msg.textContent = t('ending', s); ui.msg.dataset.kind = 'warn';
}
setInterval(tick, 1000);

function showLive() {
  if (!live) return;
  setState(online || views ? 'live' : ui.state.dataset.t === 'connecting' ? 'connecting' : 'reconnecting');
  if (msgKey === 'ending') return;
  if (views) { if (msgKey === 'waiting' || msgKey === 'unreachable') say(''); }
  else if (online && msgKey !== 'unreachable') say('waiting');
}

/** Keeps the screen on, undimmed, for as long as the camera is. A phone whose screen goes off stops sending. */
const needed = () => stream || setup?.waiting();
async function keepAwake() {
  if (!needed()) { wake?.release().catch(() => {}); wake = null; return; }
  if (wake || document.hidden) return;
  try {
    const lock = wake = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => { if (wake === lock) wake = null; });
    if (msgKey === 'awake') say('');
    if (!needed()) keepAwake();
  } catch { if (live && mobile && !msgKey) say('awake', 'warn'); }
}

/** Phones stop the camera of a page that isn't in front, and some don't start it again. */
async function comeBack() {
  if (live) sharer.wake();
  await new Promise(r => setTimeout(r, 1000));
  const track = stream?.getVideoTracks()[0];
  if (!document.hidden && track && [track, mic].some(x => x && (x.readyState === 'ended' || x.muted))) await openCamera();
  if (msgKey === 'paused') say('');
}

function start() {
  if (!stream || opening || revoked || closed) return;
  live = true; setup.quiet(); $('test').hidden = true; hear(); showMic(); look();
  ui.go.dataset.t = 'stop'; ui.go.textContent = t('stop'); ui.go.classList.add('secondary'); ui.quality.disabled = true;
  statTimer = setInterval(stats, 2000); easeTimer = setInterval(ease, 400);
  online = false; views = 0;
  say(''); setState('connecting');
  sharer.start();
}

function stop() {
  live = false; hear(); showMic(); look(); endAt = 0; clearInterval(statTimer); clearInterval(easeTimer); sharer?.stop();
  measured = null; lastReport = 0; dim = lossy = 0; $('stats').hidden = true;
  ui.go.dataset.t = 'go'; ui.go.textContent = t('go'); ui.go.classList.remove('secondary');
  ui.go.disabled = opening || !stream;
  ui.quality.disabled = opening;
  setState('idle'); say(''); $('test').hidden = false;
  if (stream) showPreflight();
}

/** What the stats describe: the first connected view, and a full one if there is any. */
const measurable = () => { const up = sharer.senders().filter(s => s.transport?.state === 'connected'); return up.find(s => !asked.get(s)) ?? up[0]; };

const SLOW_CAMERA = 20;   // frames a second. Most cameras give fewer when it's dark, whatever they are asked for.
let dim = 0, lossy = 0;
async function stats() {
  let why;
  const from = measurable();
  if (!stream) return;
  if (!from) {
    const { w, h, fps } = target();
    measured = null;
    showStats(w, h, fps);
    if (online) report(w, h, fps, 0);
    return;
  }
  const rep = await from.getStats().catch(() => null);
  if (!rep || !live || !stream || from !== measurable()) return;
  let out = null, pair = null, camera, share = 0, relay; const codecs = new Map();
  rep.forEach(r => {
    if (r.type === 'outbound-rtp' && r.kind === 'video') out = r;
    if (r.type === 'media-source') camera = r.framesPerSecond;
    if (r.type === 'remote-inbound-rtp' && r.kind === 'video') share = r.fractionLost ?? 0;
    if (r.type === 'codec') codecs.set(r.id, r.mimeType);
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
  });
  if (!out) return;
  if (pair) relay = [pair.localCandidateId, pair.remoteCandidateId].some(id => rep.get(id)?.candidateType === 'relay');
  // A new view starts small for a few seconds while the browser finds out what the network can carry: no news for admins.
  if (measured !== from) { measured = from; lastTs = 0; lastReport = Date.now(); }
  const kbps = lastTs && out.timestamp > lastTs && out.bytesSent >= lastBytes ? Math.round(((out.bytesSent - lastBytes) * 8) / (out.timestamp - lastTs)) : null;
  lastBytes = out.bytesSent; lastTs = out.timestamp;
  showStats(out.frameWidth, out.frameHeight, out.framesPerSecond, kbps, codecs.get(out.codecId));
  if (from.transport?.state === 'connected') {
    dim = camera > 0 && camera < SLOW_CAMERA ? dim + 1 : 0;
    lossy = share > .03 ? lossy + 1 : 0;
    const k = sendingAdvice(out.qualityLimitationReason, pair?.availableOutgoingBitrate ? pair.availableOutgoingBitrate / 1000 : undefined, limitsFor(from).kbps) || (lossy > 2 ? 'loss' : dim > 2 ? 'dim' : '');
    why = { cpu: 'device', bandwidth: 'upload', slow: 'upload', loss: 'network', dim: 'camera' }[k];
    if (['ending', 'paused', 'awake'].includes(msgKey)) { /* these matter more */ } else if (k) say(k, 'warn'); else if (ui.msg.dataset.kind === 'warn') say('');
  }
  if (out.frameWidth) report(out.frameWidth, out.frameHeight, out.framesPerSecond ?? 0, kbps, why, relay);
}

function showStats(w, h, fps, kbps = null, codec = '–') {
  $('stats').hidden = false;
  if (w) ui.res.textContent = `${w} × ${h}`;
  ui.fps.textContent = fps ? `${Math.round(fps)} fps` : '–';
  ui.br.textContent = kbps === null ? '–' : kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`;
  ui.codec.textContent = codec.replace('video/', '');
}

function report(width, height, fps, kbps, why, relay) {
  if (Date.now() - lastReport <= 5000) return;
  lastReport = Date.now();
  post('/api/player/stats', { token, width, height, fps: Math.round(fps), ...(kbps === null ? {} : { kbps }), why, relay, camera: virtualCamera(stream.getVideoTracks()[0]?.label) || undefined, tools: tools || undefined }).catch(() => {});
}

ui.go.addEventListener('click', () => (live ? stop() : start()));
ui.cam.addEventListener('change', () => { pick = { deviceId: ui.cam.value }; ui.facing.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false')); openCamera(); });
ui.facing.addEventListener('click', e => {
  const b = e.target.closest('button[data-facing]'); if (!b) return;
  ui.facing.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  pick = { facing: b.dataset.facing }; openCamera();
});
ui.quality.addEventListener('change', () => openCamera());
$('test').onclick = () => setup.test();
// Another network: the page must be reachable on it before anybody asks for the picture there.
addEventListener('online', () => { if (live) sharer.wake(); });
navigator.connection?.addEventListener?.('change', () => { if (live) sharer.wake(); });
addEventListener('pagehide', () => { stop(); releaseCamera(); });
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
addEventListener('orientationchange', () => setTimeout(() => stream && showPreflight(), 300));
document.addEventListener('visibilitychange', () => { keepAwake(); if (!document.hidden) comeBack(); });
setInterval(keepAwake, 15_000);   // a phone may refuse for a while, to save its battery
init();

// A second link opened in this tab must replace the previous session.
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
