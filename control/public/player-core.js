// Shared by the player page and the live view (no DOM). Unit-tested in Node.
// The default is 480p: a face-cam is shown small, and 1080p can use up a player's upload while they play.
export const QUALITY = {
  uhd: { label: '4K', width: 3840, height: 2160, fps: 30, kbps: 20000 },
  hd: { label: '1080p', width: 1920, height: 1080, fps: 30, kbps: 6000 },
  sd: { label: '720p', width: 1280, height: 720, fps: 30, kbps: 2500 },
  ld: { label: '480p', width: 854, height: 480, fps: 30, kbps: 1200 },
};

const LADDERS = { uhd: ['uhd', 'hd', 'sd'], hd: ['hd', 'sd'], sd: ['sd'], ld: ['ld'] };
export const ladderFor = q => (LADDERS[q] ?? LADDERS.ld).map(k => QUALITY[k]);

export function bitrateKbps(w, h) {
  const short = Math.min(w, h);
  return short >= 2160 ? QUALITY.uhd.kbps : short >= 1080 ? QUALITY.hd.kbps : short >= 720 ? QUALITY.sd.kbps : QUALITY.ld.kbps;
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

export function sortCodecs(codecs) {
  const rank = c => {
    const m = c.mimeType.toLowerCase();
    if (m === 'video/h264') {
      const f = c.sdpFmtpLine ?? '';
      if (!/packetization-mode=1/.test(f)) return 1;
      return /profile-level-id=64/.test(f) ? 0 : /profile-level-id=4d/.test(f) ? 0.3 : 0.6; // prefer High for 4K
    }
    if (m === 'video/rtx' || m === 'video/red' || m === 'video/ulpfec') return 2;
    return 3;
  };
  return [...codecs].sort((a, b) => rank(a) - rank(b));
}

const DOWNGRADE = new Set(['OverconstrainedError', 'ConstraintNotSatisfiedError', 'NotReadableError', 'AbortError']);

/** Best rung of the chosen quality the camera will give us, then anything at 30 fps. */
export async function acquire(getUserMedia, pick, quality) {
  const src = source(pick), frameRate = { ideal: 30, max: 30 };
  for (const r of ladderFor(quality)) {
    try {
      // Width/height are given as long/short edges only via min on height; phones in portrait rotate frames themselves.
      const stream = await getUserMedia({ audio: false, video: { ...src, width: { ideal: r.width }, height: { min: r.height, ideal: r.height }, frameRate } });
      return { stream, rung: r };
    } catch (e) {
      if (!DOWNGRADE.has(e?.name)) throw e;
    }
  }
  const fallback = quality === 'uhd' ? QUALITY.hd : ladderFor(quality)[0];
  const stream = await getUserMedia({ audio: false, video: { ...src, width: { ideal: fallback.width }, height: { ideal: fallback.height }, frameRate } });
  return { stream, rung: null };
}

// ---- WebRTC and signalling ----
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
