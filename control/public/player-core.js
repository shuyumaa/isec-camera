// Pure logic for the player page (no DOM). Unit-tested in Node.
// Broadcast default is 1080p30 at ~6 Mbps; 720p is the fallback; 4K is opt-in only.
export const QUALITY = {
  uhd: { label: '4K', width: 3840, height: 2160, fps: 30, kbps: 20000 },
  hd: { label: '1080p', width: 1920, height: 1080, fps: 30, kbps: 6000 },
  sd: { label: '720p', width: 1280, height: 720, fps: 30, kbps: 2500 },
};

export const ladderFor = q => q === 'sd' ? [QUALITY.sd] : q === 'uhd' ? [QUALITY.uhd, QUALITY.hd, QUALITY.sd] : [QUALITY.hd, QUALITY.sd];

export function bitrateKbps(w, h) {
  const short = Math.min(w, h);
  return short >= 2160 ? QUALITY.uhd.kbps : short >= 1080 ? QUALITY.hd.kbps : QUALITY.sd.kbps;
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
  const fallback = quality === 'sd' ? QUALITY.sd : QUALITY.hd;
  const stream = await getUserMedia({ audio: false, video: { ...src, width: { ideal: fallback.width }, height: { ideal: fallback.height }, frameRate } });
  return { stream, rung: null };
}

export function explainLimit(reason) {
  if (reason === 'cpu') return 'Your computer is struggling to encode this resolution. Close other apps or pick a lower-power camera mode.';
  if (reason === 'bandwidth') return 'Your upload speed is limiting quality. Use a wired connection if you can.';
  return '';
}
