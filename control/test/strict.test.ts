import { describe, expect, it } from 'vitest';
// @ts-ignore plain browser modules
import { blocked, createWatchdog, screenshotting } from '../public/protect-core.js';
// @ts-ignore
import { STRINGS } from '../public/player-i18n.js';

const key = (code: string, mods = '') => ({ code, key: code, ctrlKey: mods.includes('c'), shiftKey: mods.includes('s'), altKey: mods.includes('a'), metaKey: mods.includes('m') });

describe('shortcuts', () => {
  it.each([['F12', ''], ['KeyI', 'cs'], ['KeyJ', 'cs'], ['KeyC', 'cs'], ['KeyK', 'cs'], ['KeyE', 'cs'], ['KeyI', 'ma'], ['KeyJ', 'ma'], ['KeyC', 'ma'], ['KeyU', 'c'], ['KeyU', 'ma'], ['KeyS', 'c'], ['KeyS', 'm'], ['KeyP', 'c'], ['KeyP', 'm'], ['KeyP', 'cs'], ['PrintScreen', '']])(
    '%s with %s is blocked', (code, mods) => expect(blocked(key(code, mods))).toBe(true));
  it.each([['KeyC', 'c'], ['KeyV', 'c'], ['KeyR', 'c'], ['KeyR', 'cs'], ['KeyI', ''], ['KeyS', 's'], ['Tab', ''], ['Enter', ''], ['F5', ''], ['KeyT', 'c'], ['KeyP', 'a']])(
    '%s with %s still works', (code, mods) => expect(blocked(key(code, mods))).toBe(false));
  it('sees the keys that start a screenshot', () => {
    expect(screenshotting(key('PrintScreen'))).toBe(true);
    expect(screenshotting({ ...key('ShiftLeft', 'sm') })).toBe(true);   // Win+Shift+S, Cmd+Shift+3 to 5
    expect(screenshotting({ ...key('MetaLeft', 'sm') })).toBe(true);
    expect(screenshotting(key('ShiftLeft', 's'))).toBe(false);
    expect(screenshotting(key('MetaLeft', 'm'))).toBe(false);
  });
});

/** Workers whose `debugger` line stops them while `tools` is true. */
function bench(open = false) {
  let at = 0, hear = (_: string) => {}; const jobs: { at: number; run(): void }[] = [], seen: boolean[] = [], w = { tools: false, dead: false, stuck: false, asks: 0 };
  const dog = createWatchdog({ open,
    ask: () => { if (w.stuck || w.dead) return; w.asks++; hear('before'); if (w.tools) w.stuck = true; else hear('after'); },
    renew: () => { w.stuck = false; }, onChange: (open: boolean) => seen.push(open), later: (run: () => void, ms: number) => jobs.push({ at: at + ms, run }),
  });
  hear = dog.hear;
  dog.start();
  return { w, seen, hear: (x: string) => hear(x),
    pass(ms: number) { const end = at + ms; for (;;) { jobs.sort((a, b) => a.at - b.at); if (!jobs.length || jobs[0]!.at > end) break; const j = jobs.shift()!; at = j.at; j.run(); } at = end; } };
}
describe('developer tools', () => {
  it('leaves everyone else alone', () => { const b = bench(); b.pass(60_000); expect(b.seen).toEqual([]); expect(b.w.asks).toBeGreaterThan(20); expect(b.w.asks).toBeLessThan(40); });
  it('notices them within a few seconds, and the page goes on once they are closed', () => {
    const b = bench(); b.pass(5000); b.w.tools = true; b.pass(5000);
    expect(b.seen).toEqual([true]);
    b.pass(60_000); expect(b.seen).toEqual([true]);
    b.w.tools = false; b.pass(3000); expect(b.seen).toEqual([true, false]);
  });
  it('doesn’t take "resume" for closing them', () => {
    const b = bench(); b.w.tools = true; b.pass(5000);
    for (let i = 0; i < 20; i++) { if (b.w.stuck) { b.w.stuck = false; b.hear('after'); } b.pass(700); }
    expect(b.seen).toEqual([true]);
  });
  it('lets the closed page go back once they are gone, also if they were gone before it loaded', () => {
    const b = bench(true); b.pass(3000); expect(b.seen).toEqual([false]);
    const c = bench(true); c.w.tools = true; c.pass(20_000); expect(c.seen).toEqual([]); c.w.tools = false; c.pass(3000); expect(c.seen).toEqual([false]);
  });
  it('isn’t fooled by a computer that is slow for a moment', () => {
    const b = bench(); b.pass(500); b.w.tools = true; b.pass(1900); b.w.tools = false; b.pass(20_000);
    expect(b.seen).toEqual([]);
  });
  it('keeps trying when the worker can’t load', () => { const b = bench(); b.w.dead = true; b.pass(30_000); expect(b.seen).toEqual([]); b.w.dead = false; b.w.tools = true; b.pass(15_000); expect(b.seen).toEqual([true]); });
});

it('tells players what to do about a VPN, and that they may be heard and recorded', () => {
  expect(STRINGS['su-vpn']).toBe('Turn off your VPN');
  expect(STRINGS['su-vpn-p']).toMatch(/iCloud Private Relay/);
  expect(STRINGS['su-ready-p']).toMatch(/hear/);
  expect(STRINGS['su-ready-p']).toMatch(/record/);
});

it('covers every page but the live view, an admin’s too', async () => {
  const { readFileSync } = await import('node:fs'), code = readFileSync(new URL('../public/protect.js', import.meta.url), 'utf8');
  expect(code).not.toMatch(/csrf[^\n]*strict\(\)/);
  expect(readFileSync(new URL('../public/style.css', import.meta.url), 'utf8')).toMatch(/@media print \{ html \{ display: none; \} \}/);
});
