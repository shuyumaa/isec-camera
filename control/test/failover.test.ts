import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore browser module (plain JS)
import { createFailover } from '../public/failover.js';

const ALL = ['direct', 'relay', 'hls'];
const flush = () => vi.advanceTimersByTimeAsync(0);
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);

interface Try { path: string; at: number; signal: AbortSignal; frame(): Promise<void>; fail(): Promise<void> }
let tries: Try[], states: string[], feed: any, dead: Set<string>;
const open = () => tries.filter(t => !t.signal.aborted).map(t => t.path);
const since = (n: number) => tries.slice(n).map(t => t.path);
const last = () => tries.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  tries = []; states = []; dead = new Set();
  feed = createFailover({
    open: (path: string, { signal, onFail }: { signal: AbortSignal; onFail(): void }) => new Promise<void>((resolve, reject) => {
      // A dead path takes 8 s to be given up, as a blocked one does.
      if (dead.has(path)) setTimeout(() => reject(new Error('no picture')), 8000);
      tries.push({ path, at: Date.now(), signal, frame: async () => { resolve(); await flush(); }, fail: async () => { reject(new Error('failed')); onFail(); await flush(); } });
    }),
    onState: (state: string, path?: string) => states.push(path ? `${state} ${path}` : state),
  });
});
afterEach(() => { feed.stop(); vi.useRealTimers(); });

/** Plays `path` with everything above it dead. */
async function settleOn(path: string, paths = ALL) {
  for (const p of paths.slice(0, paths.indexOf(path))) dead.add(p);
  feed.update(paths);
  while (last().path !== path) await seconds(1);
  await last().frame();
  expect(states.at(-1)).toBe('playing ' + path);
}

describe('failover', () => {
  it('tries the paths in order, the next one at once, and pauses only after all have failed', async () => {
    feed.update(ALL);
    const t0 = Date.now();
    for (const p of ALL) { expect(last().path).toBe(p); await last().fail(); }
    expect(tries.map(t => [t.path, t.at - t0])).toEqual([['direct', 0], ['relay', 0], ['hls', 0]]);
    expect(states.at(-1)).toBe('retrying');
    for (const wait of [1, 2, 4, 5, 5]) {
      const n = tries.length;
      await vi.advanceTimersByTimeAsync(wait * 1000 - 1);
      expect(tries).toHaveLength(n);
      await vi.advanceTimersByTimeAsync(1);
      for (const p of ALL) { expect(last().path).toBe(p); await last().fail(); }
      expect(tries).toHaveLength(n + 3);
    }
    expect(open()).toEqual([]);
  });
  it('is offline without paths, keeps a view whose path is no longer listed, and starts at once when one appears', async () => {
    feed.update([]);
    expect(states).toEqual(['offline']);
    feed.update(['relay']);
    await last().frame();
    expect(feed.playing()).toBe(true);
    feed.update([]);
    expect(open()).toEqual(['relay']);
    expect(states.at(-1)).toBe('playing relay');
    await last().fail();
    expect(states.at(-1)).toBe('offline');
    expect(feed.playing()).toBe(false);
  });
  it('a path that appears during the pause is tried at once', async () => {
    feed.update(['relay']);
    await last().fail();
    expect(states.at(-1)).toBe('retrying');
    feed.update(['direct', 'relay']);
    expect(last().path).toBe('direct');
  });

  it('after a fault, goes back to the path that held before trying the dead ones', async () => {
    await settleOn('hls');
    await seconds(60);
    const n = tries.length, t0 = Date.now();
    await tries.findLast(t => t.path === 'hls')!.fail();
    const again = tries.slice(n).find(t => t.path === 'hls')!;
    expect(again.at - t0).toBe(0);
    // The stall lasts 3 s more, then HLS plays.
    await seconds(3);
    await again.frame();
    expect(states.at(-1)).toBe('playing hls');
    expect(since(n).filter(p => p === 'hls')).toHaveLength(1);
  });
  it('tries the others when the held path does not come back, and the held one first again after the pause', async () => {
    await settleOn('hls');
    await seconds(12);
    const n = tries.length;
    dead.clear();
    await last().fail();
    for (const p of ['hls', 'direct', 'relay']) { expect(last().path).toBe(p); await last().fail(); }
    expect(since(n)).toEqual(['hls', 'direct', 'relay']);
    await seconds(1);
    expect(last().path).toBe('hls');
  });
  it('a path that broke before it held is not retried first', async () => {
    feed.update(['relay', 'hls']);
    await last().frame();
    await seconds(9);
    await last().fail();
    expect(last().path).toBe('hls');
  });

  it('upgrades in the background and swaps only once the new picture shows', async () => {
    await settleOn('relay');
    const relay = last(), n = tries.length, shown = states.length;
    dead.clear();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(tries).toHaveLength(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(last().path).toBe('direct');
    await seconds(3);
    expect(open()).toEqual(['relay', 'direct']);
    expect(states).toHaveLength(shown);
    await last().frame();
    expect(relay.signal.aborted).toBe(true);
    expect(open()).toEqual(['direct']);
    expect(states.slice(shown)).toEqual(['playing direct']);
    await seconds(600);
    expect(tries).toHaveLength(n + 1);
  });
  it('a failed probe changes nothing, and probes back off to 2 min, one at a time', async () => {
    await settleOn('hls');
    const n = tries.length, shown = states.length, hls = last();
    let most = 0;
    for (let i = 0; i < 450; i++) { await seconds(1); most = Math.max(most, open().length); }
    expect(most).toBe(2);
    expect(hls.signal.aborted).toBe(false);
    expect(states).toHaveLength(shown);
    const rounds = tries.slice(n).filter(t => t.path === 'direct').map(t => t.at);
    expect(since(n).slice(0, 4)).toEqual(['direct', 'relay', 'direct', 'relay']);
    // Each round takes 16 s: two dead paths.
    expect(rounds.slice(1).map((at, i) => (at - rounds[i]!) / 1000 - 16)).toEqual([30, 60, 120, 120]);
  });
  it('an upgrade that breaks at once falls back to the held path and does not flap', async () => {
    await settleOn('relay');
    dead.clear();
    await seconds(15);
    await last().frame();
    await seconds(2);
    await last().fail();
    expect(last().path).toBe('relay');
    await last().frame();
    const n = tries.length;
    await seconds(29);
    expect(tries).toHaveLength(n);
    await seconds(1);
    expect(last().path).toBe('direct');
  });
  it('probes at once when a better path appears, also right after a connection and during another probe', async () => {
    feed.update(['relay', 'hls']);
    await last().frame();
    await seconds(3);
    feed.update(ALL); await flush();
    expect(last().path).toBe('direct');
    await last().fail();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(tries).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(tries).toHaveLength(3);
    await last().fail();
    // The regular updates in between do not restart the clock.
    for (let i = 0; i < 7; i++) { await seconds(4); feed.update(ALL); }
    expect(tries).toHaveLength(3);
    await seconds(2);
    expect(tries).toHaveLength(4);
  });
  it('never overlaps probes when a better path appears during one', async () => {
    feed.update(['hls']);
    await last().frame();
    feed.update(['relay', 'hls']); await flush();
    const relay = last();
    feed.update(ALL); await flush();
    expect(open()).toEqual(['hls', 'relay']);
    await relay.fail();
    expect(open()).toEqual(['hls', 'direct']);
  });
  it('a better path that appears while a lower one connects is probed as soon as that plays', async () => {
    feed.update(['relay']);
    feed.update(['direct', 'relay']);
    expect(open()).toEqual(['relay']);
    await last().frame();
    expect(open()).toEqual(['relay', 'direct']);
  });

  it('when the picture fails during a probe, whichever plays first is shown', async () => {
    await settleOn('relay');
    dead.clear();
    await seconds(15);
    const probe = last(), relay = tries.at(-2)!;
    await relay.fail();
    expect(relay.signal.aborted).toBe(true);
    expect(open()).toEqual(['direct', 'relay']);   // the probe goes on while the held path is retried
    const retry = last();
    await probe.frame();
    expect(retry.signal.aborted).toBe(true);
    expect(open()).toEqual(['direct']);
    expect(states.at(-1)).toBe('playing direct');
  });
  it('waits for the running probe instead of opening its path twice', async () => {
    await settleOn('relay', ['direct', 'relay']);
    dead.clear();
    await seconds(15);
    const probe = last();
    await tries.at(-2)!.fail();
    await last().fail();
    expect(open()).toEqual(['direct']);
    expect(states.at(-1)).toBe('connecting');
    await probe.fail();
    expect(open()).toEqual([]);
    expect(states.at(-1)).toBe('retrying');
  });
  it('drops a probe that ends up no better than what plays', async () => {
    feed.update(['hls']);
    await last().frame();
    feed.update(['relay', 'hls']); await flush();
    const probe = last();
    feed.update(ALL);
    await tries[0]!.fail();       // HLS breaks; it never held, so direct is next
    expect(last().path).toBe('direct');
    const direct = last();
    await direct.frame();
    await probe.frame();
    expect(open()).toEqual(['direct']);
    expect(states.at(-1)).toBe('playing direct');
  });
  it('stop ends the view, a running probe and every timer', async () => {
    await settleOn('relay');
    dead.clear();
    await seconds(15);
    expect(open()).toEqual(['relay', 'direct']);
    const n = tries.length, shown = states.length, probe = last();
    feed.stop();
    expect(open()).toEqual([]);
    await probe.frame();
    await seconds(300);
    expect(tries).toHaveLength(n);
    expect(states).toHaveLength(shown);
  });
});
