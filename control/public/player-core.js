// Pure logic for the player page (no DOM). Unit-tested in Node.
export const LADDER = [
  { label: '4K', width: 3840, height: 2160 },
  { label: '1440p', width: 2560, height: 1440 },
  { label: '1080p', width: 1920, height: 1080 },
  { label: '720p', width: 1280, height: 720 },
];

export function pickRung(caps) {
  const w = caps?.width?.max, h = caps?.height?.max;
  if (!w || !h) return LADDER[0];
  const long = Math.max(w, h), short = Math.min(w, h);
  return LADDER.find(r => r.width <= long && r.height <= short) ?? LADDER[LADDER.length - 1];
}

const BASE = [[2160, 25000], [1440, 16000], [1080, 8000], [0, 4000]];
export function bitrateKbps(w, h, fps) {
  const short = Math.min(w, h);
  const base = BASE.find(([min]) => short >= min)[1];
  return Math.round(fps > 40 ? base * 1.4 : base);
}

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

/** Highest resolution the camera will give us: 4K → 1440p → 1080p → 720p → anything. */
export async function acquire(getUserMedia, deviceId) {
  const dev = deviceId ? { deviceId: { exact: deviceId } } : {};
  for (const r of LADDER) {
    try {
      const stream = await getUserMedia({ audio: false, video: { ...dev,
        width: { min: r.width, ideal: r.width }, height: { min: r.height, ideal: r.height }, frameRate: { ideal: 60, max: 60 } } });
      return { stream, rung: r };
    } catch (e) {
      if (!DOWNGRADE.has(e?.name)) throw e;
    }
  }
  const stream = await getUserMedia({ audio: false, video: { ...dev, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } } });
  return { stream, rung: null };
}

export function explainLimit(reason) {
  if (reason === 'cpu') return 'Your computer is struggling to encode this resolution. Close other apps or pick a lower-power camera mode.';
  if (reason === 'bandwidth') return 'Your upload speed is limiting quality. Use a wired connection if you can.';
  return '';
}
