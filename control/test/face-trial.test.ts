import { expect, it } from 'vitest';
// @ts-expect-error plain JS
import { atMost, outcome, plan, report } from '../tools/face-trial-core.mjs';

const look = { faces: 1, size: 200, turn: 0 }, good = { photo: look, front: look, side: { ...look, turn: 1 }, live: .9, match: .7, same: .6 };
const files = ['p01/photo.jpg', 'p01/room-front.jpg', 'p01/room-left.jpg', 'p01/dark-front.jpg', 'p01/dark-right.png', 'p01/screen-front.jpg', 'p01/screen-left.jpg', 'p02/photo.webp', 'p02/room-front.jpg', 'p02/room-right.jpg', 'p03/photo.jpg', 'p01/.DS_Store', 'people.csv'];

it('says what the server would do with a pair of pictures', () => {
  expect(outcome(good, 'left')).toBe('pass');
  expect(outcome({ ...good, match: .36 }, 'left')).toBe('miss');
  expect(outcome({ ...good, same: .29 }, 'left')).toBe('miss');
  expect(outcome({ ...good, live: .4 }, 'left')).toBe('admin');
  expect(outcome({ ...good, front: { ...look, faces: 0 } }, 'left')).toBe('retake');
  expect(outcome({ ...good, photo: { ...look, faces: 0 } }, 'left')).toBe('photo');
});

it('compares everyone with themselves in each light, and with a few others', () => {
  const { tries, problems } = plan(files, 'id,group\np01,dark\np02,light\n', 5);
  expect(tries).toEqual([
    { who: 'p01', photo: 'p01/photo.jpg', front: 'p01/room-front.jpg', side: 'p01/room-left.jpg', asked: 'left', light: 'room', group: 'dark', kind: 'same' },
    { who: 'p01', photo: 'p01/photo.jpg', front: 'p01/dark-front.jpg', side: 'p01/dark-right.png', asked: 'right', light: 'dark', group: 'dark', kind: 'same' },
    { who: 'p01', photo: 'p01/photo.jpg', front: 'p01/screen-front.jpg', side: 'p01/screen-left.jpg', asked: 'left', light: 'screen', group: 'dark', kind: 'screen' },
    { who: 'p01', photo: 'p02/photo.webp', front: 'p01/room-front.jpg', side: 'p01/room-left.jpg', asked: 'left', light: 'room', group: 'dark', kind: 'other' },
    { who: 'p01', photo: 'p03/photo.jpg', front: 'p01/room-front.jpg', side: 'p01/room-left.jpg', asked: 'left', light: 'room', group: 'dark', kind: 'other' },
    { who: 'p02', photo: 'p02/photo.webp', front: 'p02/room-front.jpg', side: 'p02/room-right.jpg', asked: 'right', light: 'room', group: 'light', kind: 'same' },
    { who: 'p02', photo: 'p03/photo.jpg', front: 'p02/room-front.jpg', side: 'p02/room-right.jpg', asked: 'right', light: 'room', group: 'light', kind: 'other' },
    { who: 'p02', photo: 'p01/photo.jpg', front: 'p02/room-front.jpg', side: 'p02/room-right.jpg', asked: 'right', light: 'room', group: 'light', kind: 'other' },
  ]);
  expect(problems).toEqual(['p03 isn’t in people.csv', 'p03 has no pictures from a camera']);
  expect(plan(files, 'id,group\np01,dark\np02,light\n', 1).tries.filter((t: any) => t.kind === 'other')).toHaveLength(2);
});

it('gives the highest true rate a small sample allows', () => {
  expect(atMost(0, 0)).toBe(1);
  expect(atMost(0, 30)).toBeCloseTo(.095, 2);   // about three in thirty
  expect(atMost(0, 300)).toBeCloseTo(.01, 2);
  expect(atMost(3, 30)).toBeCloseTo(.239, 2);
});

it('reports by group and light, worst first, and never more certain than the sample', () => {
  const row = (over: object) => ({ who: 'p01', group: 'dark', light: 'room', kind: 'same', outcome: 'pass', score: .7, ...over });
  const text = report([row({}), row({ outcome: 'miss', score: .3 }), row({ group: 'light' }), row({ light: 'dark', outcome: 'admin', score: null }), row({ kind: 'other', outcome: 'miss', score: .2 }), row({ kind: 'screen', outcome: 'pass' })]);
  expect(text).toContain('Right person: 2 of 4 passed');
  expect(text).toContain('1 went to an admin');
  expect(text).toContain('Wrong person: 0 of 1 passed. The true rate may be as high as 95%.');
  expect(text).toContain('Phone or screen: 1 of 1 passed');
  expect(text.indexOf('  dark ')).toBeLessThan(text.indexOf('  light '));
  expect(text).toContain('Lowest score of a right person 0.30, highest of a wrong one 0.20. The line is at 0.363.');
});
