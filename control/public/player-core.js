// Shared by the player page and the live view (no DOM). Unit-tested in Node.
// A face-cam is shown small, and the player's game needs the upload more. So 720p is the most, and 480p the default.
export const QUALITY = {
  low: { label: '360p', width: 640, height: 360, fps: 30, kbps: 700 },
  ld: { label: '480p', width: 854, height: 480, fps: 30, kbps: 1200 },
  sd: { label: '720p', width: 1280, height: 720, fps: 30, kbps: 2500 },
};
export const qualityFor = name => QUALITY[name] ?? QUALITY.ld;

/** What a view gets from a camera with these track settings. One that gives more than was chosen is scaled down. */
export function sending({ width, height, frameRate }, quality) {
  const q = qualityFor(quality), w = width ?? q.width, h = height ?? q.height;
  const scale = Math.max(1, Math.min(w, h) / q.height), short = Math.min(w, h) / scale;
  const { kbps } = short >= QUALITY.sd.height ? QUALITY.sd : short >= QUALITY.ld.height ? QUALITY.ld : QUALITY.low;
  return { w: Math.round(w / scale), h: Math.round(h / scale), kbps, fps: Math.min(q.fps, Math.round(frameRate ?? q.fps)), scale };
}

/** Camera choice: an exact device (desktop list / extra lenses) or front/back on phones. */
export function source(pick) {
  if (pick?.deviceId) return { deviceId: { exact: pick.deviceId } };
  if (pick?.facing === 'back') return { facingMode: { ideal: 'environment' } };
  if (pick?.facing === 'front') return { facingMode: { ideal: 'user' } };
  return {};
}

/** '' when the measured uplink can carry the target, 'slow' when it can't. */
export const connectionWarning = (availableKbps, targetKbps) =>
  typeof availableKbps === 'number' && availableKbps < targetKbps * 0.9 ? 'slow' : '';

/** Limits what one view may use. The browser must not shrink the picture as well: createEaser does, and sooner. */
export function limitEncoding(p, { kbps, fps, scale }) {
  p.degradationPreference = 'maintain-resolution';
  for (const e of p.encodings ?? []) { e.networkPriority = 'high'; e.maxBitrate = kbps * 1000; e.maxFramerate = fps; e.scaleResolutionDownBy = scale; }
  return p;
}

const EASE = [1, 1.5, 2], CALM_S = 8, CALM_MAX_S = 64;
/**
 * Big movement needs more data than a view may use, and its encoder then drops to about 7 frames a second. This shrinks
 * the picture so that it stays smooth. Browsers can do that too, but take many seconds, because they count frames and
 * few are left. Call `step` about once a second; true means that `scale` changed.
 */
export function createEaser() {
  let level = 0, last, settling = false, calm = 0, wait = CALM_S, back = Infinity;   // back: seconds since the size was raised
  const change = by => { level += by; calm = 0; settling = true; return true; };
  return {
    get scale() { return EASE[level]; },
    /** `frames`: encoded so far. `camera`: frames a second it gets from the camera. `at`: ms. */
    step({ frames, camera, at }) {
      const before = last;
      last = { frames, at };
      if (!before || !camera || at <= before.at) return false;
      back++;
      if (settling) { settling = false; return false; }
      const kept = (frames - before.frames) * 1000 / (at - before.at) / camera;
      if (kept < .75) {
        calm = 0;
        if (level === EASE.length - 1) return false;
        if (back <= 5) wait = Math.min(wait * 2, CALM_MAX_S); else if (back > 60) wait = CALM_S;
        back = Infinity;
        return change(kept < .5 ? EASE.length - 1 - level : 1);
      }
      if (!level || kept < .9 || ++calm < wait) return false;
      back = 0;
      return change(-1);
    },
  };
}

/** What to tell the player. `limitation` is 'bandwidth' whenever movement fills the limit too, so ask the measured uplink. */
export function sendingAdvice(limitation, availableKbps, targetKbps) {
  if (limitation === 'cpu') return 'cpu';
  const slow = connectionWarning(availableKbps, targetKbps);
  return slow && limitation === 'bandwidth' ? 'bandwidth' : slow;
}

export function sortCodecs(codecs) {
  const rank = c => {
    const m = c.mimeType.toLowerCase();
    if (m === 'video/h264') {
      const f = c.sdpFmtpLine ?? '';
      if (!/packetization-mode=1/.test(f)) return 1;
      return /profile-level-id=64/.test(f) ? 0 : /profile-level-id=4d/.test(f) ? 0.3 : 0.6; // High looks better for the same data
    }
    if (m === 'video/rtx' || m === 'video/red' || m === 'video/ulpfec') return 2;
    return 3;
  };
  return [...codecs].sort((a, b) => rank(a) - rank(b));
}

const DOWNGRADE = new Set(['OverconstrainedError', 'ConstraintNotSatisfiedError', 'NotReadableError', 'AbortError']);

/** The camera at the chosen quality if it can, else at whatever it has. */
export async function acquire(getUserMedia, pick, quality) {
  const q = qualityFor(quality);
  const video = height => ({ audio: false, video: { ...source(pick), width: { ideal: q.width }, height, frameRate: { ideal: q.fps, max: q.fps } } });
  try { return await getUserMedia(video({ min: q.height, ideal: q.height })); }
  catch (e) {
    if (!DOWNGRADE.has(e?.name)) throw e;
    return getUserMedia(video({ ideal: q.height }));
  }
}

/** The mic, with the room and the game's sound filtered out as well as the browser can. */
export const acquireMic = (getUserMedia, deviceId) => getUserMedia({ video: false, audio: { ...(deviceId ? { deviceId } : {}), channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });

/** Speech needs little, and the picture shouldn't pay for it. */
export function limitVoice(p) {
  for (const e of p.encodings ?? []) { e.networkPriority = 'high'; e.maxBitrate = 48_000; }
  return p;
}

/** The device's own time zone. With a VPN it seldom fits the address. */
export const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

// ---- WebRTC and signalling ----
/** Without a STUN server in the list, addresses are to stay hidden: use only the relay. */
export const connection = ice => new RTCPeerConnection({ iceServers: ice, iceTransportPolicy: ice.some(s => [s.urls].flat().some(u => u.startsWith('stun'))) ? 'all' : 'relay' });

export function preferCodecs(transceiver, side) {
  const caps = side.getCapabilities?.('video');
  if (caps && transceiver.setCodecPreferences) transceiver.setCodecPreferences(sortCodecs(caps.codecs));
}

/**
 * Waits until the description lists the ways to reach this browser. The relay's comes last and matters most on mobile
 * networks, so wait for it, but not for the slower attempts after it, nor longer than 5 s.
 */
export function iceGathered(pc) {
  const relayed = () => / typ relay/.test(pc.localDescription?.sdp);
  return new Promise(res => {
    let soon;
    const done = () => { clearTimeout(late); clearTimeout(soon); pc.removeEventListener('icegatheringstatechange', look); pc.removeEventListener('icecandidate', look); res(); };
    const look = () => { if (pc.iceGatheringState === 'complete') done(); else if (relayed()) soon ??= setTimeout(done, 300); };
    const late = setTimeout(done, 5000);
    pc.addEventListener('icegatheringstatechange', look);
    pc.addEventListener('icecandidate', look);
    look();
  });
}

/** Posts a viewer's offer. The caller must end the returned session with endSession(). Errors carry the HTTP status. */
export async function openSession(url, token, offer, signal = AbortSignal.timeout(12000)) {
  const r = await fetch(url, { method: 'POST', signal, redirect: 'error', credentials: 'omit',
    headers: { 'content-type': 'application/sdp', authorization: `Bearer ${token}` }, body: offer });
  if (r.status !== 201) throw Object.assign(new Error(`server said ${r.status}`), { status: r.status });
  const at = new URL(r.headers.get('location') ?? '', location.href);
  if (at.origin !== location.origin || !at.pathname.startsWith(url + '/')) throw new Error('Invalid session location');
  try { return { session: at.href, sdp: await r.text() }; }
  catch (e) { endSession(at.href, token); throw e; }
}

export function endSession(session, token) {
  fetch(session, { method: 'DELETE', redirect: 'error', headers: { authorization: `Bearer ${token}` }, credentials: 'omit', keepalive: true }).catch(() => {});
}

export async function post(path, body, options) {
  const r = await fetch(path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit', ...options });
  return { ok: r.ok, status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : null };
}
