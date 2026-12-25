import { describe, expect, it } from 'vitest';
// @ts-ignore browser module (plain JS)
import { lightAdvice } from '../public/light.js';

/** A square picture with a face-sized disc in one brightness and everything around it in another. */
function picture(face: number, around: number, size = 48) {
  const px = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++)
    px.fill(Math.hypot(x - size / 2, y - size / 2) < size * .3 ? face : around, (y * size + x) * 4, (y * size + x) * 4 + 3);
  return px;
}
describe('lightAdvice', () => {
  it('names what is wrong with the light on a face', () => {
    expect(lightAdvice(picture(25, 15), 48)).toBe('dark');
    expect(lightAdvice(picture(45, 230), 48)).toBe('behind');
    expect(lightAdvice(picture(255, 120), 48)).toBe('bright');
  });
  it('leaves people of any skin tone alone in ordinary light, also in front of a white wall', () => {
    for (const [face, wall] of [[75, 90], [75, 235], [130, 60], [130, 235], [215, 235]] as const) expect(lightAdvice(picture(face, wall), 48), `${face} ${wall}`).toBe('');
  });
});
