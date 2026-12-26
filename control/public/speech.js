// Who is speaking, from the loudness that every sound packet carries, so nothing has to be decoded for it.
const LOUD = .02, ON_MS = 150, OFF_MS = 500, FRESH_MS = 300;

/** Loudness now, 0 to 1. A mic that sends nothing keeps its last value, so that one mustn't count. */
const last = new WeakMap();
export function level(pc, now) {
  const source = pc.getReceivers().find(r => r.track.kind === 'audio')?.getSynchronizationSources?.()[0];
  if (!source) return 0;
  const before = last.get(pc);
  if (before?.stamp !== source.rtpTimestamp) last.set(pc, { stamp: source.rtpTimestamp, at: now });
  else if (now - before.at > FRESH_MS) return 0;
  return source.audioLevel ?? 0;
}

/** Turns loudness into speaking or not: a key press is too short to count, and a pause between words doesn't end it. */
export function createSpeech() {
  let since = 0, heard = -Infinity, on = false;
  return (loudness, now) => {
    if (loudness >= LOUD) { since ||= now; heard = now; if (now - since >= ON_MS) on = true; }
    else { if (now - heard > ON_MS) since = 0; if (now - heard > OFF_MS) on = false; }
    return on;
  };
}
