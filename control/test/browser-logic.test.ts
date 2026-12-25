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
  expect(feedStatus(null, 0, 'needed')).toMatchObject({ label: 'Offline', attention: false });
});
