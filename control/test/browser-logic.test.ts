import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-ignore plain browser modules
import { crc32, fileName, zip } from '../public/card.js';
// @ts-ignore
import { calibrate, isBright, summary } from '../public/latency-core.js';
// @ts-ignore
import { feedStatus } from '../public/board-core.js';
// @ts-ignore
import { headCentre } from '../public/avatar-core.js';
// @ts-ignore
import { digits } from '../public/otp-core.js';

it('zips cards so that other tools can open them', async () => {
  const bytes = new TextEncoder().encode('123456789');
  expect(crc32(bytes)).toBe(0xcbf43926);
  const file = join(mkdtempSync(join(tmpdir(), 'zip-')), 'a.zip');
  writeFileSync(file, Buffer.from(await zip([{ name: '小明.png', bytes }, { name: 'b.png', bytes: new Uint8Array(3000) }]).arrayBuffer()));
  const out = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip(), [(i.filename,i.file_size) for i in z.infolist()])', file], { encoding: 'utf8' });
  expect(out.trim()).toBe("None [('小明.png', 9), ('b.png', 3000)]");
});
it('reads a code however it was typed or pasted', () => {
  expect(digits('123 456')).toBe('123456');
  expect(digits('１２３-４５６７')).toBe('123456');   // a Chinese keyboard
  expect(digits('a1')).toBe('1');
});
it('makes file names every system takes', () => { expect(fileName({ seat: 'M1-A1', name: 'a/b:c' })).toBe('ISEC camera M1-A1 a_b_c.png'); });

describe('latency test', () => {
  const picture = (on: boolean) => Uint8Array.from({ length: 100 }, (_, i) => i < 20 ? (on ? 200 : 40) : 90 + (i % 7));
  const samples = [false, true, false, true].map(on => ({ on, cells: picture(on) }));
  it('finds the box and tells bright from dark', () => {
    const picked = calibrate(samples);
    expect(picked.map((p: any) => p.i).sort((a: number, b: number) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(isBright(picked, picture(true))).toBe(true);
    expect(isBright(picked, picture(false))).toBe(false);
  });
  it('says so when the camera can’t see it', () => { expect(calibrate(samples.map(s => ({ ...s, cells: picture(false) })))).toBeNull(); });
  it('reports the middle and the slow end', () => { expect(summary([10, 20, 30, 40, 500])).toEqual({ median: 30, p95: 500 }); expect(summary([])).toBeNull(); });
});

it('shows on the board who waits for an admin', () => {
  expect(feedStatus(null, 0, 'review')).toMatchObject({ label: 'Needs a check', attention: true });
  expect(feedStatus(null, 0, 'needed', { state: 'on', country: 'SG' })).toMatchObject({ label: 'VPN on', attention: true });
  expect(feedStatus(null, 0, 'needed', 'allowed')).toMatchObject({ label: 'Offline', attention: false });
  expect(feedStatus(null, 0, 'needed')).toMatchObject({ label: 'Offline', attention: false });
});
describe('player avatars', () => {
  /** A cut-out: a head centred on `x`, on shoulders that fill the lower part. */
  const person = (w: number, h: number, x: number, hair: number) => {
    const a = new Uint8Array(w * h), size = Math.round((h - hair) / 2);
    const box = (bw: number, bh: number, left: number, top: number) => { for (let y = top; y < top + bh; y++) a.fill(255, y * w + left, y * w + left + bw); };
    box(Math.round(w * .36), size, Math.round(x - w * .18), hair);
    box(Math.round(w * .9), h - hair - size, Math.round(w * .05), hair + size);
    return a;
  };
  it('finds a head in the middle, or left or right of it', () => {
    for (const x of [80, 66, 87]) expect(headCentre(person(160, 200, x, 54), 160, 200)).toBeCloseTo(x / 160, 2);
  });
  it('measures narrow pictures in the 4:5 frame they are shown in', () => {
    expect(headCentre(person(160, 320, 64, 86), 160, 320)).toBeCloseTo(.5 - .1 * (.5 / .8), 2);
  });
  it('leaves an ordinary photo, or an empty one, alone', () => {
    expect(headCentre(new Uint8Array(160 * 200).fill(255), 160, 200)).toBeNull();
    expect(headCentre(new Uint8Array(160 * 200), 160, 200)).toBeNull();
  });
});

it('puts everything an admin has to act on in the row’s warnings, and leaves the time out of them', async () => {
  // @ts-expect-error plain JS
  const { warningsOf } = await import('../public/board-core.js');
  const test = { problems: ['upload', 'mic'], camera: 'OBS Virtual Camera' };
  expect(warningsOf({ test })).toEqual(['No mic', 'OBS Virtual Camera']);   // the first problem is the status itself
  expect(warningsOf({ test: { problems: [], camera: 'Snap Camera' } })).toEqual(['Virtual camera: Snap Camera']);
  expect(warningsOf({ test, live: {} })).toEqual([]);   // what it was before going live is over
  expect(warningsOf({ live: { camera: 'OBS Virtual Camera' } })).toEqual(['OBS Virtual Camera']);
  expect(warningsOf({})).toEqual([]);
});
it('names what a match still lacks in few words', async () => {
  // @ts-expect-error plain JS
  const { missingIn } = await import('../public/board-core.js');
  const m = { status: 'upcoming', ready: true, noPhoto: ['a', 'b'], unconfirmed: ['c'] };
  expect(missingIn(m)).toEqual([['2 without a photo', ['a', 'b']], ['1 photo to confirm on ISEC', ['c']]]);
  expect(missingIn({ ...m, noPhoto: [], unconfirmed: ['c', 'd'] })).toEqual([['2 photos to confirm on ISEC', ['c', 'd']]]);
  expect(missingIn({ ...m, status: 'completed' })).toEqual([]);
});

it('puts the players of a match together, team by team, and the others last', async () => {
  // @ts-expect-error plain JS
  const { sections } = await import('../public/board-core.js');
  const p = (id: string, seat: string | null, team: string | null) => ({ id, stream: id, name: id, seat, team });
  const players = [p('h', null, null), p('a', 'M1-A1', 'Lions'), p('a2', 'M1-A2', 'Lions'), p('b', 'M1-B1', 'Royals'), p('b2', 'M1-B2', 'Royals'), p('c', 'M2-A1', 'Foxes')], stations = [{ n: 1, match: {}, endsIn: null }, { n: 2, match: {}, endsIn: null }];
  const ids = (list: any[]) => list.map(s => [s.key, s.teams.map((t: any) => [t.team?.name ?? null, t.rows.map((r: any) => r.p.id)])]);
  const see = (...who: string[]) => players.filter(x => who.includes(x.id)).map(x => ({ p: x }));
  expect(ids(sections(players, see('h', 'a', 'b', 'c'), stations, false))).toEqual([['1', [['Lions', ['a']], ['Royals', ['b']]]], ['2', [[null, ['c']]]], ['others', [[null, ['h']]]]]);
  expect(ids(sections(players, see('b'), stations, true))).toEqual([['1', [['Royals', ['b']]]]]);   // a filter leaves out what has nobody
  expect(ids(sections(players, [], [{ n: 1, match: {}, endsIn: 60_000 }], true))).toEqual([['1', []]]);   // but never cameras that are about to stop
});
it('says a picture in one line', async () => {
  // @ts-expect-error plain JS
  const { pictureOf } = await import('../public/board-core.js');
  expect(pictureOf({ width: 854, height: 480, fps: 30, kbps: 3100 })).toBe('480p, 30 fps, 3.1 Mbps');
  expect(pictureOf({ width: 480, height: 854, fps: 24, kbps: 620 })).toBe('480p, 24 fps, 620 kbps');
  expect(pictureOf({})).toBe('');
});
it('shows a match on Matches with one state and one next step', async () => {
  // @ts-expect-error plain JS
  const { stepOf } = await import('../public/board-core.js');
  const m = { status: 'upcoming', station: null, ready: true, report: false };
  expect(stepOf(m)).toBe('seat'); expect(stepOf({ ...m, ready: false })).toBe('');
  expect(stepOf({ ...m, station: 2 })).toBe('menu'); expect(stepOf({ ...m, status: 'completed', station: 2 })).toBe('menu');
  expect(stepOf({ ...m, status: 'completed', report: true })).toBe('report'); expect(stepOf({ ...m, status: 'completed' })).toBe('');
});
