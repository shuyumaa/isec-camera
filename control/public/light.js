// Whether a face is lit well enough to be recognised, from the brightness of the picture alone (no DOM).
/**
 * For the square `size` × `size` RGBA picture with the face in the middle: 'dark', 'behind' (the light is behind the
 * person), 'bright' or ''. The limits are far apart, because skin tones differ more than ordinary light does.
 */
export function lightAdvice(px, size) {
  let face = 0, inside = 0, around = 0, outside = 0, burnt = 0;
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i += 4) {
    const v = .2126 * px[i] + .7152 * px[i + 1] + .0722 * px[i + 2], r = Math.hypot(x - size / 2, y - size / 2) / size;
    if (r < .28) { face += v; inside++; if (v > 250) burnt++; } else if (r > .42) { around += v; outside++; }
  }
  face /= inside; around /= outside;
  if (burnt / inside > .35) return 'bright';
  if (face < 60 && around > 150) return 'behind';
  return face < 45 ? 'dark' : '';
}
