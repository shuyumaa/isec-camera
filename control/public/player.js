import { acquire, bitrateKbps, sortCodecs, connectionWarning, QUALITY } from './player-core.js';
import { STRINGS, pickLang } from './player-i18n.js';

const $ = id => document.getElementById(id);
const ui = { who: $('who'), state: $('state'), video: $('preview'), hint: $('hint'), cam: $('camera'), quality: $('quality'), go: $('go'),
  facing: $('facing'), lang: $('lang'), pre: $('pre'), res: $('s-res'), fps: $('s-fps'), br: $('s-br'), codec: $('s-codec'), msg: $('msg') };

// ---- language (English / Simplified Chinese) ----
let saved;
try { saved = localStorage.getItem('isec-cam-lang'); } catch { /* Private browsing */ }
let lang = pickLang(saved, navigator.languages);
const t = (k, ...a) => { const v = STRINGS[lang][k]; return typeof v === 'function' ? v(...a) : v; };
function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-t]').forEach(el => { el.textContent = t(el.dataset.t); });
  ui.lang.textContent = lang === 'en' ? '中文' : 'English';
  ui.lang.lang = lang === 'en' ? 'zh-CN' : 'en';
  if (msgKey) ui.msg.textContent = t(msgKey);
  if (stream) showPreflight();
}
ui.lang.addEventListener('click', () => { lang = lang === 'en' ? 'zh-CN' : 'en'; try { localStorage.setItem('isec-cam-lang', lang); } catch {} applyLang(); });

// Token comes from the URL fragment (QR code or link; never sent to the server in a URL). Move it out of the
// address bar so it can't leak through screenshots or screen shares; keep it for this tab only.
const KEY = 'isec-cam-token';
let token = location.hash.slice(1);
if (token) history.replaceState(null, '', location.pathname);
try {
  if (token) sessionStorage.setItem(KEY, token);
  else token = sessionStorage.getItem(KEY) ?? '';
} catch { /* The current link works without storage. */ }

let opening = false, revoked = false, attempt = 0;
let session = null, stream = null, pc = null, sender = null, whipUrl = null, live = false, retry = 0, retryTimer = 0, wake = null, statTimer = 0;
let pick = {}, lastBytes = 0, lastTs = 0, lastReport = 0, msgKey = '';

const setState = k => { ui.state.dataset.state = { live: 'live', connecting: 'warn', reconnecting: 'warn', unavailable: 'error', revokedBadge: 'error' }[k] ?? 'idle'; ui.state.dataset.t = k; ui.state.textContent = t(k); };
const say = (k, kind = '') => { msgKey = k; ui.msg.textContent = k ? t(k) : ''; ui.msg.dataset.kind = kind; };
const mobile = matchMedia('(pointer: coarse)').matches;

async function api(path, body) {
  const r = await fetch(path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit' });
  return { ok: r.ok, status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : null };
}

async function init() {
  applyLang();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return fatal('noLink');
  const r = await api('/api/player/session', { token }).catch(() => null);
  if (r?.status === 429) { setTimeout(init, 10_000); return; }   // busy venue NAT: try again, never a dead end
  if (!r?.ok) return fatal(r?.status === 404 ? 'badLink' : 'offline');
  session = r.body;
  ui.who.textContent = session.label ? `${session.label} ${session.name}` : session.name;
  document.title = `${session.name} – ISEC Camera`;
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return fatal('noWebrtc');
  if (mobile) { ui.facing.hidden = false; pick = { facing: 'front' }; }
  await openCamera();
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
  const devs = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(d => d.kind === 'videoinput');
  const current = stream?.getVideoTracks()[0]?.getSettings().deviceId;
  ui.cam.replaceChildren(...devs.map((d, i) => { const o = new Option(d.label || `${t('camera')} ${i + 1}`, d.deviceId); o.selected = d.deviceId === current; return o; }));
  ui.cam.disabled = devs.length < 2 || opening || revoked;
  $('camera-f').hidden = devs.length < 2;   // phones with one lens per side: Front/Back is enough
}

// Open (or switch to) a camera. While live, the new track replaces the old one on the same connection, so the
// PD's feed never drops. The old track is stopped first: iOS Safari can only run one camera at a time.
function releaseCamera() {
  stream?.getTracks().forEach(tr => tr.stop());
  stream = null;
  ui.video.srcObject = null;
}

async function openCamera() {
  if (opening || revoked) return;
  opening = true;
  ui.go.disabled = !live;
  ui.cam.disabled = ui.quality.disabled = true;
  const buttons = ui.facing.querySelectorAll('button');
  buttons.forEach(b => { b.disabled = true; });
  if (!live) hint('allow');
  say('');
  releaseCamera();
  try {
    stream = (await acquire(c => navigator.mediaDevices.getUserMedia(c), pick, ui.quality.value)).stream;
    if (revoked) { releaseCamera(); return; }
    const track = stream.getVideoTracks()[0];
    track.contentHint = 'motion';
    track.addEventListener('ended', () => {
      if (track !== stream?.getVideoTracks()[0]) return;
      stop(); releaseCamera(); fatal('unplugged');
    });
    ui.video.srcObject = stream; ui.hint.hidden = true;
    if (live && sender) { await sender.replaceTrack(track); await applyEncoding(); }
    if (!live) setState('idle');
    showPreflight();
  } catch (e) {
    if (revoked) return;
    stop(); releaseCamera();
    fatal(e?.name === 'NotAllowedError' ? 'blocked' : 'noCam');
  } finally {
    opening = false;
    ui.go.disabled = revoked || !stream;
    ui.quality.disabled = revoked || live;
    buttons.forEach(b => { b.disabled = revoked; b.setAttribute('aria-pressed', String(pick.facing === b.dataset.facing)); });
    listCameras();
  }
}

function target() {
  const s = stream.getVideoTracks()[0].getSettings();
  const w = s.width ?? 1280, h = s.height ?? 720;
  return { w, h, kbps: Math.min(bitrateKbps(w, h), QUALITY[ui.quality.value]?.kbps ?? QUALITY.hd.kbps), fps: Math.min(30, Math.round(s.frameRate ?? 30)) };
}

function showPreflight() {
  const { w, h, kbps, fps } = target();
  ui.pre.textContent = t('pre', `${w} × ${h}`, kbps, fps) + (mobile && h > w ? ` ${t('portrait')}` : '');
  if (!live) ui.res.textContent = `${w}×${h}`;
  const up = navigator.connection?.uplink;
  if (!live && connectionWarning(up ? up * 1000 : undefined, kbps)) say('slow', 'warn');
}

async function applyEncoding() {
  if (!sender || !stream) return;
  const { kbps, fps } = target();
  const p = sender.getParameters();
  p.degradationPreference = 'maintain-resolution';
  if (p.encodings?.[0]) { p.encodings[0].maxBitrate = kbps * 1000; p.encodings[0].maxFramerate = fps; }
  await sender.setParameters(p).catch(() => {});
}

async function publish() {
  if (!stream) throw new Error('Camera is switching');
  const { kbps, fps } = target();
  const peer = pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
  const tr = peer.addTransceiver(stream.getVideoTracks()[0], { direction: 'sendonly', sendEncodings: [{ maxBitrate: kbps * 1000, maxFramerate: fps }] });
  sender = tr.sender;
  const caps = RTCRtpSender.getCapabilities?.('video');
  if (caps && tr.setCodecPreferences) tr.setCodecPreferences(sortCodecs(caps.codecs));
  peer.addEventListener('connectionstatechange', onPcState);

  await peer.setLocalDescription(await peer.createOffer());
  await iceGathered(peer, 2500);
  if (peer !== pc) return;
  const r = await fetch(session.whip, { method: 'POST', signal: AbortSignal.timeout(12000), redirect: 'error', credentials: 'omit',
    headers: { 'content-type': 'application/sdp', authorization: `Bearer ${token}` }, body: peer.localDescription.sdp });
  if (r.status !== 201) {
    // MediaMTX reports auth failures as 400/401; ask the control API whether the link itself is still valid.
    const chk = await api('/api/player/session', { token }).catch(() => null);
    if (chk?.status === 404) { const e = new Error('revoked'); e.revoked = true; throw e; }
    throw new Error(`server said ${r.status}`);
  }
  const url = new URL(r.headers.get('location') ?? '', location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(session.whip + '/')) throw new Error('Invalid session location');
  if (peer !== pc) { closeSession(url.href); return; }
  whipUrl = url.href;
  await peer.setRemoteDescription({ type: 'answer', sdp: await r.text() });
  await applyEncoding();
}

function iceGathered(pc, ms) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(res => { const tm = setTimeout(res, ms); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(tm); res(); } }); });
}

function onPcState(event) {
  if (!live || !pc || event.target !== pc) return;
  const s = pc.connectionState;
  if (s === 'connected') { retry = 0; setState('live'); say(''); }
  else if (s === 'failed' || s === 'closed') reconnect();
  else if (s === 'disconnected') { setState('reconnecting'); clearTimeout(retryTimer); retryTimer = setTimeout(() => pc?.connectionState === 'disconnected' && reconnect(), 4000); }
}

function closeSession(url) {
  fetch(url, { method: 'DELETE', redirect: 'error', headers: { authorization: `Bearer ${token}` }, credentials: 'omit', keepalive: true }).catch(() => {});
}

function teardown() {
  attempt++;
  clearTimeout(retryTimer);
  if (whipUrl) closeSession(whipUrl);
  whipUrl = null;
  pc?.close(); pc = null; sender = null;
  lastBytes = lastTs = lastReport = 0;
  $('stats').hidden = true;
  ui.br.textContent = ui.fps.textContent = ui.codec.textContent = '–';
}

function reconnect(now = false) {
  teardown();
  if (!live) return;
  const current = attempt;
  setState(now ? 'connecting' : 'reconnecting');
  const delay = now ? 0 : Math.min(1000 * 2 ** retry++, 15000);
  retryTimer = setTimeout(async () => {
    try { await publish(); }
    catch (e) {
      if (!live || current !== attempt) return;
      if (e.revoked) {
        revoked = true; stop(); releaseCamera();
        try { sessionStorage.removeItem(KEY); } catch {}
        hint('revoked'); setState('revokedBadge'); ui.go.disabled = ui.cam.disabled = ui.quality.disabled = true;
        ui.facing.hidden = true; ui.pre.textContent = '';
        return;
      }
      reconnect();
    }
  }, delay);
}

async function keepAwake() {
  if (!live || wake || document.hidden || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!live || wake) { await lock.release(); return; }
    wake = lock;
    lock.addEventListener('release', () => { if (wake === lock) wake = null; });
  } catch { /* optional */ }
}

function start() {
  if (!stream || opening || revoked) return;
  live = true; retry = 0;
  ui.go.dataset.t = 'stop'; ui.go.textContent = t('stop'); ui.go.classList.add('stop'); ui.quality.disabled = true;
  keepAwake();
  statTimer = setInterval(stats, 2000);
  reconnect(true);
}

function stop() {
  live = false; clearInterval(statTimer); teardown();
  wake?.release?.().catch(() => {}); wake = null;
  ui.go.dataset.t = 'go'; ui.go.textContent = t('go'); ui.go.classList.remove('stop');
  ui.go.disabled = opening || !stream;
  ui.quality.disabled = opening;
  setState('idle'); say('');
  if (stream) showPreflight();
}

async function stats() {
  const peer = pc;
  if (!peer || !stream) return;
  const rep = await peer.getStats().catch(() => null);
  if (!rep || peer !== pc || !stream) return;
  let out = null, pair = null; const codecs = new Map();
  rep.forEach(r => {
    if (r.type === 'outbound-rtp' && r.kind === 'video') out = r;
    if (r.type === 'codec') codecs.set(r.id, r.mimeType);
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
  });
  if (!out) return;
  $('stats').hidden = false;
  const kbps = lastTs && out.timestamp > lastTs && out.bytesSent >= lastBytes ? Math.round(((out.bytesSent - lastBytes) * 8) / (out.timestamp - lastTs)) : null;
  lastBytes = out.bytesSent; lastTs = out.timestamp;
  if (out.frameWidth) ui.res.textContent = `${out.frameWidth}×${out.frameHeight}`;
  ui.fps.textContent = out.framesPerSecond ? `${Math.round(out.framesPerSecond)} fps` : '–';
  ui.br.textContent = kbps === null ? '–' : kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`;
  ui.codec.textContent = (codecs.get(out.codecId) ?? '–').replace('video/', '');
  if (pc.connectionState === 'connected') {
    const limit = out.qualityLimitationReason === 'cpu' || out.qualityLimitationReason === 'bandwidth' ? out.qualityLimitationReason : '';
    const slow = connectionWarning(pair?.availableOutgoingBitrate ? pair.availableOutgoingBitrate / 1000 : undefined, target().kbps);
    const k = limit || slow;
    if (k) say(k, 'warn'); else if (ui.msg.dataset.kind === 'warn') say('');
  }
  if (out.frameWidth && Date.now() - lastReport > 5000) {
    lastReport = Date.now();
    api('/api/player/stats', { token, width: out.frameWidth, height: out.frameHeight, fps: Math.round(out.framesPerSecond ?? 0) }).catch(() => {});
  }
}

ui.go.addEventListener('click', () => (live ? stop() : start()));
ui.cam.addEventListener('change', () => { pick = { deviceId: ui.cam.value }; ui.facing.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false')); openCamera(); });
ui.facing.addEventListener('click', e => {
  const b = e.target.closest('button[data-facing]'); if (!b) return;
  ui.facing.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  pick = { facing: b.dataset.facing }; openCamera();
});
ui.quality.addEventListener('change', () => openCamera());
addEventListener('pagehide', () => { stop(); releaseCamera(); });
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
addEventListener('orientationchange', () => setTimeout(() => stream && showPreflight(), 300));
document.addEventListener('visibilitychange', keepAwake);
init();

// A second link opened in this tab must replace the previous session.
addEventListener('hashchange', () => { if (location.hash) location.reload(); });
