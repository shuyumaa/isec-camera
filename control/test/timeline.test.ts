import { expect, it, vi } from 'vitest';
// @ts-expect-error plain JS
import { timeline, timelineQueue, writeText } from '../public/timeline-core.js';

it('serializes checkpoint and final export, then retries failed XML', async () => {
  const finished: number[] = [];
  let attempt = 0, active = 0;
  const save = timelineQueue(async () => {
    ++attempt;
    expect(++active).toBe(1);
    await new Promise(resolve => setTimeout(resolve, 5));
    --active;
    if (attempt === 2) throw new Error('XML unavailable');
    finished.push(attempt);
  });
  expect(await Promise.all([save(), save()])).toEqual([true, false]);
  expect(await save()).toBe(true);
  expect(finished).toEqual([1, 3]);
});

const at = (s: number) => new Date(2026, 11, 26, 19, 5, 9).getTime() + s * 1000;
const of = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map(m => m[1]);

it('puts every camera on its own track, where it was at that moment, with the rounds marked', () => {
  const xml: string = timeline({ name: 'ISEC 19-05-09', marks: [{ at: at(4), name: 'Round 1' }, { at: at(-5), name: 'before' }, { at: at(20.5), name: 'Kestrel ace' }], clips: [
    { camera: 'b', file: 'M1-A2 Ben & Co 19-05-11.mp4', from: at(2), to: at(30) },
    { camera: 'a', file: 'M1-A1 Ana 19-05-09.mp4', from: at(0), to: at(11) }, { camera: 'a', file: 'M1-A1 Ana 19-05-19.mp4', from: at(10), to: at(30) }] });
  const video = xml.slice(0, xml.indexOf('</video>\n<audio>')), sound = xml.slice(xml.indexOf('</video>\n<audio>'));
  expect(video.match(/<track>/g)).toHaveLength(2); expect(sound.match(/<track>/g)).toHaveLength(2);
  // The second file starts a second before the first one ends: it takes over there.
  const cuts = video.slice(video.indexOf('<media>'));
  expect(['start', 'end', 'in', 'out'].map(t => of(cuts, t))).toEqual([['0', '300', '60'], ['300', '900', '900'], ['0', '0', '0'], ['300', '600', '840']]);
  expect(of(video.slice(0, video.indexOf('<media>')), 'in')).toEqual(['120', '615']);
  expect(of(sound, 'start')).toEqual(['0', '300', '60']);
  expect(xml).toContain('<string>19:05:09:00</string>');
  expect(xml).toContain('<name>M1-A2 Ben &amp; Co 19-05-11.mp4</name>');
  expect(xml).toContain('<pathurl>M1-A2%20Ben%20%26%20Co%2019-05-11.mp4</pathurl>');
  expect(xml).not.toContain('before');
});
it('is empty without a file', () => { expect(timeline({ name: 'x', clips: [], marks: [] })).toBe(''); });

it('allows a final export after a stalled checkpoint, even if abort hangs', async () => {
  vi.useFakeTimers();
  try {
    const stuck = new Promise<void>(() => {});
    const abort = vi.fn(() => stuck);
    const write = vi.fn().mockReturnValueOnce(stuck).mockResolvedValue(undefined);
    const close = vi.fn(async () => {});
    const folder = { getFileHandle: async () => ({ createWritable: async () => ({ write, close, abort }) }) };
    const save = timelineQueue(() => writeText(folder, 'Timeline.xml', 'body'));
    const result = Promise.all([save(), save()]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await result).toEqual([false, true]);
    expect(abort).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
