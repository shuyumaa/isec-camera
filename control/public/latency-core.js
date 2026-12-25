// Finds a flashing box in camera pictures. No DOM: unit-tested in Node.
/** The cells that follow the flash, and the brightness halfway between dark and bright. `samples`: { on, cells }. */
export function calibrate(samples) {
  const count = samples[0]?.cells.length ?? 0, picked = [];
  for (let i = 0; i < count; i++) {
    const mean = on => { const v = samples.filter(s => s.on === on).map(s => s.cells[i]); return v.reduce((a, b) => a + b, 0) / v.length; };
    const dark = mean(false), bright = mean(true);
    if (bright - dark > 30) picked.push({ i, mid: (dark + bright) / 2, range: bright - dark });
  }
  return picked.length >= Math.max(4, count * .02) ? picked.sort((a, b) => b.range - a.range).slice(0, Math.ceil(count * .25)) : null;
}
/** Whether most of those cells are bright. */
export const isBright = (picked, cells) => picked.filter(p => cells[p.i] > p.mid).length > picked.length / 2;
export function summary(ms) {
  const s = [...ms].sort((a, b) => a - b), at = q => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return s.length ? { median: Math.round(at(.5)), p95: Math.round(at(.95)) } : null;
}
