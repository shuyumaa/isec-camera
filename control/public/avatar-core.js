/**
 * Where a cut-out's head sits across the 4:5 frame it is shown in (0 left, 1 right), measured the way ISEC does for
 * "Recent transfers". `alpha` holds one byte per pixel. Null when the picture isn't a cut-out.
 */
export function headCentre(alpha, w, h) {
  if (alpha.subarray(0, w).some(a => a > 127)) return null;   // a cut-out has room above the hair
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = alpha.subarray(y * w, (y + 1) * w), from = row.findIndex(a => a > 127);
    // Thin rows are stray hairs or specks.
    if (from >= 0 && row.reduce((n, a) => n + (a > 127), 0) > w * .02) rows.push({ y, mid: (from + row.findLastIndex(a => a > 127) + 1) / 2 });
  }
  if (!rows.length) return null;
  // The head is the upper part of the person. The median ignores loose hair.
  const top = rows[0].y, person = rows.at(-1).y + 1 - top;
  const head = rows.filter(r => r.y >= top + person * .05 && r.y <= top + person * .4).map(r => r.mid).sort((a, b) => a - b);
  const mid = (head[Math.floor(head.length / 2)] ?? w / 2) / w;
  // A picture narrower than 4:5 leaves room at both sides of the frame.
  return Math.min(.7, Math.max(.3, .5 + (mid - .5) * Math.min(1, w / h / .8)));
}
