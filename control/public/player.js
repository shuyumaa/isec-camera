import { acquire, bitrateKbps, sortCodecs, explainLimit } from './player-core.js';

const $ = id => document.getElementById(id);
const ui = { who: $('who'), state: $('state'), video: $('preview'), hint: $('hint'), cam: $('camera'), go: $('go'),
  res: $('s-res'), fps: $('s-fps'), br: $('s-br'), codec: $('s-codec'), msg: $('msg') };

// Token comes from the URL fragment (never sent to the server in a URL). Move it out of the address bar
// so it can't leak through screenshots or screen shares; keep it for this tab only.
const KEY = 'isec-cam-token';
if (location.hash.length > 1) { sessionStorage.setItem(KEY, location.hash.slice(1)); history.replaceState(null, '', location.pathname); }
const token = sessionStorage.getItem(KEY) ?? '';

let session = null, stream = null, pc = null, whipUrl = null, live = false, retry = 0, retryTimer = 0, wake = null, statTimer = 0;
let lastBytes = 0, lastTs = 0, lastReport = 0;

const setState = (s, text) => { ui.state.dataset.state = s; ui.state.textContent = text; };
const say = (t, kind = '') => { ui.msg.textContent = t; ui.msg.dataset.kind = kind; };

async function api(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit' });
  return { ok: r.ok, status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : null };
}

async function init() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return fatal('This page needs your personal camera link. Ask the ISEC admin for it.');
  const r = await api('/api/player/session', { token }).catch(() => null);
  if (!r?.ok) return fatal(r?.body?.error ?? 'Can’t reach the server. Check your connection and reload.');
  session = r.body;
  ui.who.textContent = session.name;
  document.title = `${session.name} · ISEC Camera`;
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return fatal('This browser can’t send video. Use a current Chrome, Edge, Safari or Firefox.');
  await openCamera();
  navigator.mediaDevices.addEventListener?.('devicechange', listCameras);
}

function fatal(text) { ui.hint.textContent = text; ui.hint.hidden = false; ui.go.disabled = true; setState('error', 'Unavailable'); }

async function listCameras() {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  const current = stream?.getVideoTracks()[0]?.getSettings().deviceId;
  ui.cam.replaceChildren(...devs.map((d, i) => { const o = new Option(d.label || `Camera ${i + 1}`, d.deviceId); o.selected = d.deviceId === current; return o; }));
  ui.cam.disabled = devs.length < 2 && !!current;
}

async function openCamera(deviceId) {
  ui.hint.textContent = 'Allow camera access when your browser asks.'; ui.hint.hidden = false;
  stream?.getTracks().forEach(t => t.stop());
  try {
    const got = await acquire(c => navigator.mediaDevices.getUserMedia(c), deviceId);
    stream = got.stream;
  } catch (e) {
    return fatal(e?.name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in your browser’s site settings, then reload.' : 'Couldn’t open a camera. Check it’s connected and not in use by another app.');
  }
  const track = stream.getVideoTracks()[0];
  track.contentHint = 'detail';
  track.addEventListener('ended', () => { say('The camera disconnected. Reconnect it and pick it again.', 'warn'); if (live) stop(); });
  ui.video.srcObject = stream; ui.hint.hidden = true;
  const s = track.getSettings();
  ui.res.textContent = `${s.width}×${s.height} preview`;
  ui.go.disabled = false;
  await listCameras();
  if (live) await reconnect(true); // switching cameras while live
}

function targetBitrate() {
  const s = stream.getVideoTracks()[0].getSettings();
  return { kbps: bitrateKbps(s.width ?? 1280, s.height ?? 720, s.frameRate ?? 30), fps: Math.round(s.frameRate ?? 30) };
}

async function publish() {
  const track = stream.getVideoTracks()[0];
  const { kbps, fps } = targetBitrate();
  pc = new RTCPeerConnection({ bundlePolicy: 'max-bundle' });
  const tr = pc.addTransceiver(track, { direction: 'sendonly', sendEncodings: [{ maxBitrate: kbps * 1000, maxFramerate: fps }] });
  const caps = RTCRtpSender.getCapabilities?.('video');
  if (caps && tr.setCodecPreferences) tr.setCodecPreferences(sortCodecs(caps.codecs));
  pc.addEventListener('connectionstatechange', onPcState);

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await iceGathered(pc, 2500);
  const r = await fetch(session.whip, { method: 'POST', credentials: 'omit',
    headers: { 'content-type': 'application/sdp', authorization: `Bearer ${token}` }, body: pc.localDescription.sdp });
  if (r.status !== 201) {
    // MediaMTX reports auth failures as 400/401; ask the control API whether the link itself is still valid.
    const chk = await api('/api/player/session', { token }).catch(() => null);
    if (chk?.status === 404) { const e = new Error('revoked'); e.revoked = true; throw e; }
    throw new Error(`server said ${r.status}`);
  }
  whipUrl = new URL(r.headers.get('location') ?? '', location.href).href;
  await pc.setRemoteDescription({ type: 'answer', sdp: await r.text() });
  const p = tr.sender.getParameters();
  p.degradationPreference = 'maintain-resolution';
  if (p.encodings?.[0]) { p.encodings[0].maxBitrate = kbps * 1000; p.encodings[0].maxFramerate = fps; }
  await tr.sender.setParameters(p).catch(() => {});
}

function iceGathered(pc, ms) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(res => { const t = setTimeout(res, ms); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } }); });
}

function onPcState() {
  if (!live || !pc) return;
  const s = pc.connectionState;
  if (s === 'connected') { retry = 0; setState('live', 'Live'); say(''); }
  else if (s === 'failed' || s === 'closed') reconnect();
  else if (s === 'disconnected') { setState('warn', 'Reconnecting'); clearTimeout(retryTimer); retryTimer = setTimeout(() => pc?.connectionState === 'disconnected' && reconnect(), 4000); }
}

async function teardown() {
  const url = whipUrl; whipUrl = null;
  if (url) fetch(url, { method: 'DELETE', headers: { authorization: `Bearer ${token}` }, credentials: 'omit', keepalive: true }).catch(() => {});
  pc?.close(); pc = null;
}

async function reconnect(now = false) {
  clearTimeout(retryTimer);
  await teardown();
  if (!live) return;
  setState('warn', 'Reconnecting');
  const delay = now ? 0 : Math.min(1000 * 2 ** retry++, 15000);
  retryTimer = setTimeout(async () => {
    try { await publish(); }
    catch (e) {
      if (e.revoked) { await stop(); say('This camera link was turned off by the admin. Ask for a new link.', 'error'); setState('error', 'Link revoked'); ui.go.disabled = true; return; }
      reconnect();
    }
  }, delay);
}

async function start() {
  live = true; ui.go.textContent = 'Stop'; ui.go.classList.add('stop'); setState('warn', 'Connecting');
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  statTimer = setInterval(stats, 2000);
  await reconnect(true);
}

async function stop() {
  live = false; clearTimeout(retryTimer); clearInterval(statTimer);
  await teardown();
  wake?.release?.().catch(() => {}); wake = null;
  ui.go.textContent = 'Go live'; ui.go.classList.remove('stop'); setState('idle', 'Not live');
  ui.br.textContent = '–'; ui.fps.textContent = '–';
}

async function stats() {
  if (!pc) return;
  const rep = await pc.getStats();
  let out = null; const codecs = new Map();
  rep.forEach(r => { if (r.type === 'outbound-rtp' && r.kind === 'video') out = r; if (r.type === 'codec') codecs.set(r.id, r.mimeType); });
  if (!out) return;
  const kbps = lastTs ? Math.round(((out.bytesSent - lastBytes) * 8) / (out.timestamp - lastTs)) : 0;
  lastBytes = out.bytesSent; lastTs = out.timestamp;
  if (out.frameWidth) ui.res.textContent = `${out.frameWidth}×${out.frameHeight}`;
  ui.fps.textContent = out.framesPerSecond ? `${Math.round(out.framesPerSecond)} fps` : '–';
  ui.br.textContent = kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`;
  ui.codec.textContent = (codecs.get(out.codecId) ?? '–').replace('video/', '');
  const why = explainLimit(out.qualityLimitationReason);
  if (why && pc.connectionState === 'connected') say(why, 'warn'); else if (!why && ui.msg.dataset.kind === 'warn' && pc.connectionState === 'connected') say('');
  if (out.frameWidth && Date.now() - lastReport > 5000) {
    lastReport = Date.now();
    api('/api/player/stats', { token, width: out.frameWidth, height: out.frameHeight, fps: Math.round(out.framesPerSecond ?? 0) }).catch(() => {});
  }
}

ui.go.addEventListener('click', () => (live ? stop() : start()));
ui.cam.addEventListener('change', () => openCamera(ui.cam.value));
addEventListener('pagehide', () => { if (live) teardown(); });
document.addEventListener('visibilitychange', async () => { if (live && document.visibilityState === 'visible' && !wake) { try { wake = await navigator.wakeLock?.request('screen'); } catch {} } });
init();
