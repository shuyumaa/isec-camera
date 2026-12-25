import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore browser module (plain JS)
import { createFeed } from '../public/feed.js';

const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
const flush = () => vi.advanceTimersByTimeAsync(0);
interface Try { signal: AbortSignal; at: number; frame(): Promise<void>; fail(why?: string): Promise<void> }
let tries: Try[], states: string[], feed: any;
const last = () => tries.at(-1)!;
const open = () => tries.filter(t => !t.signal.aborted).length;

beforeEach(() => {
  vi.useFakeTimers();
  tries = []; states = [];
  feed = createFeed({
    open: ({ signal, onFail }: { signal: AbortSignal; onFail(e: Error): void }) => new Promise<void>((resolve, reject) => {
      tries.push({ signal, at: Date.now(), frame: async () => { resolve(); await flush(); },
        fail: async (why = 'x') => { reject(new Error(why)); onFail(new Error(why)); await flush(); } });
    }),
    onState: (state: string, why?: Error) => states.push(why ? `${state}: ${why.message}` : state),
  });
});
afterEach(() => { feed.stop(); vi.useRealTimers(); });

describe('one camera in the live view', () => {
  it('connects as soon as the camera is live, and says it is offline before that', async () => {
    feed.update({ live: false, version: '1' });
    expect(states).toEqual(['offline']);
    feed.update({ live: true, version: '1' });
    expect(tries).toHaveLength(1);
    await last().frame();
    expect(states).toEqual(['offline', 'connecting', 'playing']);
    expect(feed.playing()).toBe(true);
  });

  it('retries with growing pauses, keeps the reason on screen, and never has two attempts open', async () => {
    feed.update({ live: true, version: '1' });
    for (const wait of [1, 2, 4, 5, 5]) {
      const n = tries.length;
      await last().fail('no route');
      expect(states.at(-1)).toBe('retrying: no route');
      expect(open()).toBe(0);
      feed.update({ live: true, version: '1' });           // the 4 s lineup refresh must not cut the pause short
      await vi.advanceTimersByTimeAsync(wait * 1000 - 1);
      expect(tries).toHaveLength(n);
      await vi.advanceTimersByTimeAsync(1);
      expect(tries).toHaveLength(n + 1);
      expect(states.at(-1)).toBe('connecting: no route');
    }
  });

  it('stays under the 20 offers a minute the server allows, even when refused at once', async () => {
    feed.update({ live: true, version: '1' });
    for (let ms = 0; ms < 60_000; ms += 100) { if (open()) await last().fail(); await vi.advanceTimersByTimeAsync(100); }
    expect(tries.length).toBeLessThan(18);
  });

  it('reconnects at once after a picture that lasted', async () => {
    feed.update({ live: true, version: '1' });
    await last().frame();
    await seconds(10);
    await last().fail();
    expect(tries).toHaveLength(2);
    await last().frame();
    await seconds(9);
    await last().fail();
    expect(tries).toHaveLength(2);
    await seconds(1);
    expect(tries).toHaveLength(3);
  });

  it('keeps a picture that still plays when the camera is no longer listed as live', async () => {
    feed.update({ live: true, version: '1' });
    await last().frame();
    feed.update({ live: false, version: '1' });
    expect(open()).toBe(1);
    await last().fail();
    expect(states.at(-1)).toBe('offline');
    expect(tries).toHaveLength(1);
    feed.update({ live: true, version: '1' });
    expect(tries).toHaveLength(2);
  });

  it('closes everything when the camera link or its player changes, playing or not', async () => {
    feed.update({ live: true, version: '1' });
    await last().frame();
    feed.update({ live: false, version: '2' });
    expect(open()).toBe(0);
    expect(states.at(-1)).toBe('offline');
    feed.update({ live: true, version: '2' });
    const connecting = last();
    feed.update({ live: true, version: '3' });
    expect(connecting.signal.aborted).toBe(true);
    expect(open()).toBe(1);
    await connecting.frame();                              // too late to count
    expect(feed.playing()).toBe(false);
    await last().fail();
    feed.update({ live: true, version: '4' });             // and during a pause, it starts afresh
    expect(states.at(-1)).toBe('connecting');
    expect(open()).toBe(1);
  });

  it('leaves nothing behind when stopped', async () => {
    feed.update({ live: true, version: '1' });
    await last().fail();
    feed.stop();
    await seconds(30);
    expect(tries).toHaveLength(1);
  });
});
