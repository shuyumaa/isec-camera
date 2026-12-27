import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS
import { createDirector } from '../public/director-core.js';

/** Runs a script of who talks, one step every tenth of a second, and gives the cuts: [seconds, whom]. */
function cuts(script: (s: number) => object, seconds: number, live = ['a', 'b', 'c']) {
  const pick = createDirector(), seen: [number, string][] = [];
  for (let i = 0; i <= seconds * 10; i++) {
    const s = i / 10, to = pick({ now: s * 1000 + 5000, on: true, round: false, watched: '', best: null, talking: [], live, ...script(s) });
    if (to !== (seen.at(-1)?.[1] ?? '')) seen.push([s, to]);
  }
  return seen;
}

describe('the camera between rounds', () => {
  it('follows the observer during a round, also when they watch nobody', () => {
    expect(cuts(s => ({ round: true, watched: s < 2 ? 'a' : s < 4 ? '' : 'b', talking: ['c'] }), 6)).toEqual([[0, 'a'], [2, ''], [4, 'b']]);
  });
  it('goes to whoever talks, but not for a cough, and holds every shot for a while', () => {
    expect(cuts(s => ({ talking: s >= 1 && s < 1.3 ? ['a'] : s >= 2 && s < 9 ? s >= 3.5 ? ['b', 'c'] : ['b'] : s >= 9 ? ['c'] : [] }), 12)).toEqual([[2.6, 'b'], [9.5, 'c']]);
    // Two who interrupt each other all the time: never faster than one shot in three seconds.
    const quick = cuts(s => ({ talking: [Math.floor(s) % 2 ? 'a' : 'b'] }), 30);
    expect(quick.length).toBeGreaterThan(3);
    for (let i = 1; i < quick.length; i++) expect(quick[i]![0] - quick[i - 1]![0]).toBeGreaterThan(2.99);
  });
  it('leaves somebody who goes on and on for another one who talks too', () => {
    expect(cuts(s => ({ talking: s < 3 ? ['a'] : ['a', 'b'] }), 15)).toEqual([[.6, 'a'], [12.6, 'b']]);
  });
  it('stays with whoever just made the play first', () => {
    expect(cuts(s => ({ round: s < 1, watched: 'b', best: 'a', talking: ['c'] }), 9)).toEqual([[0, 'b'], [1, 'a'], [7, 'c']]);
    expect(cuts(s => ({ round: s < 1, watched: 'b', best: 'x', talking: ['c'] }), 3)[1]![1]).toBe('c');   // that camera is off
  });
  it('keeps the picture while nobody talks, and then goes round', () => {
    expect(cuts(s => ({ round: s < 1, watched: 'b' }), 30)).toEqual([[0, 'b'], [11, 'a'], [19, 'c'], [27, 'b']]);
  });
  it('never shows a camera without a picture', () => {
    const pick = createDirector(), at = (now: number, live: string[], talking: string[] = []) => pick({ now, on: true, round: false, watched: '', best: null, talking, live });
    at(0, ['a', 'b'], ['a']); expect(at(700, ['a', 'b'], ['a'])).toBe('a');
    expect(at(800, ['b'], ['a'])).toBe('b');
    expect(at(900, [])).toBe('');
  });
  it('shows nobody until CS2 has said something', () => {
    expect(cuts(s => ({ on: s >= 2, talking: ['a'] }), 4)).toEqual([[2, 'a']]);
  });
});
