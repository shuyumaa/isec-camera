import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
// @ts-ignore plain browser module
import { createClips, titleOf } from '../public/clips-core.js';

/** Records in seconds: each blob says when its data began. */
class FakeRecorder extends EventTarget {
  static on = 0;
  state = 'inactive'; timer: any; from = 0;
  constructor(public media: any, public options: any) { super(); }
  start(ms: number) { this.state = 'recording'; FakeRecorder.on++; this.from = Date.now(); this.timer = setInterval(() => this.data(), ms); }
  data() { this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([`${this.media.id}:${(this.from - T0) / 1000}-${(Date.now() - T0) / 1000};`]) })); }
  stop() { if (this.state === 'inactive') return; this.state = 'inactive'; FakeRecorder.on--; clearInterval(this.timer); queueMicrotask(() => { this.data(); this.dispatchEvent(new Event('stop')); }); }
}
const T0 = new Date(2026, 11, 26, 19, 5, 0).getTime();
function disk(room = Infinity) {
  const dirs: Record<string, Record<string, Blob[]>> = {}; let used = 0;
  const dir = { async getDirectoryHandle(d: string) { const files = dirs[d] ??= {}; return { async getFileHandle(f: string) { return { async createWritable() { const parts: Blob[] = []; return { async write(b: Blob) { used += b.size; if (used > room) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); parts.push(b); }, async close() { files[f] = parts; } }; } }; } }; } };
  return { dir, dirs };
}
/** From second to second, of each file in a folder. */
const spans = async (files: Record<string, Blob[]>) => Object.fromEntries(await Promise.all(Object.entries(files).filter(([n]) => n.endsWith('.mp4')).map(async ([n, parts]) => { const all = (await new Blob(parts).text()).split(';').filter(Boolean).map(x => x.split(':')[1]!.split('-').map(Number)); return [n, [all[0]![0], all.at(-1)![1]]]; })));
const media = (id: string) => ({ id, active: true });
const make = (d = disk()) => { const problems: string[] = [], saved: string[] = [], lines: any[] = []; return { ...d, problems, saved, lines, clips: createClips({ folder: d.dir, types: ['video/mp4'], Recorder: FakeRecorder, onProblem: (p: string) => problems.push(p), onSaved: (t: string) => saved.push(t), timeline: ({ name, clips, marks }: any) => { lines.push([name, clips.map((c: any) => [c.camera, (c.from - T0) / 1000, (c.to - T0) / 1000]), marks.map((m: any) => [m.name, (m.at - T0) / 1000])]); return ''; } }) }; };
const s = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);

describe('clips of a moment', () => {
  beforeEach(() => { vi.useFakeTimers({ now: T0 }); FakeRecorder.on = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it('allows a failed XML close to be retried without rewriting the video', async () => {
    const writes: string[] = [], saved: string[] = [];
    let fail = true, retry: (() => Promise<boolean>) | undefined;
    const dir = { getFileHandle: (name: string) => ({ createWritable: () => ({
      write() {}, close() { writes.push(name); if (name === 'Timeline.xml' && fail) throw new Error('closed'); }
    }) }) };
    const c = createClips({ folder: { getDirectoryHandle: () => dir }, types: ['video/mp4'], Recorder: FakeRecorder,
      onProblem: () => { throw new Error('unexpected recorder error'); }, onSaved: (name: string) => saved.push(name),
      onTimelineFailure: (again: () => Promise<boolean>) => { retry = again; } });
    c.add('a', 'Player', media('a'), 480);
    await s(5); c.save('clip'); await s(10);
    expect(saved).toEqual([]);
    expect(retry).toBeTypeOf('function');
    fail = false;
    expect(await retry!()).toBe(true);
    expect(writes).toEqual(['Player 19-05-00.mp4','Timeline.xml','Timeline.xml']);
    expect(saved).toHaveLength(1);
    await c.stop();
  });
  it('show every camera before and after it, and nothing is written until then', async () => {
    const c = make(); c.clips.add('a', 'M1-A1 Kestrel', media('a'), 480); c.clips.add('b', 'M1-B1 Moss', media('b'), 480);
    await s(25); expect(c.dirs).toEqual({});
    c.clips.save('Kestrel ace'); await s(10);
    expect(Object.keys(c.dirs)).toEqual(['19-05-25 Kestrel ace']); expect(c.saved).toEqual(['19-05-25 Kestrel ace']);
    expect(await spans(c.dirs['19-05-25 Kestrel ace']!)).toEqual({ 'M1-A1 Kestrel 19-05-00.mp4': [0, 33], 'M1-B1 Moss 19-05-00.mp4': [0, 33] });
    expect(FakeRecorder.on).toBe(2);   // and it goes on
    expect(c.lines).toEqual([['19-05-25 Kestrel ace', [['a', 0, 33], ['b', 0, 33]], [['Kestrel ace', 25]]]]);
  });
  it('come with the file before when the moment is at the start of one, and are never cut at the moment', async () => {
    const c = make(); c.clips.add('a', 'Kestrel', media('a'), 480);
    await s(35); c.clips.save('one'); await s(10);
    expect(Object.values(await spans(c.dirs['19-05-35 one']!))).toEqual([[0, 31], [30, 43]]);
    const d = make(); d.clips.add('a', 'Kestrel', media('a'), 480);
    const from = Date.now(); await s(28); d.clips.save('two'); await s(10);   // a new file was due after 30 s
    expect(Object.values(await spans(Object.values(d.dirs)[0]!))).toEqual([[(from - T0) / 1000, (from - T0) / 1000 + 36]]);
  });
  it('that follow each other closely become one', async () => {
    const c = make(); c.clips.add('a', 'Kestrel', media('a'), 480);
    await s(20); c.clips.save('Kestrel ace'); await s(3); c.clips.save('Kestrel 1v3'); await s(3); c.clips.save('Kestrel ace'); await s(20);
    expect(Object.keys(c.dirs)).toEqual(['19-05-20 Kestrel ace, Kestrel 1v3']);
  });
  it('keep a camera that has gone since', async () => {
    const c = make(); c.clips.add('a', 'Kestrel', media('a'), 480);
    await s(20); c.clips.save('one'); await s(2); c.clips.remove('a'); await s(10);
    expect(Object.values(await spans(c.dirs['19-05-20 one']!))).toEqual([[0, 22]]);
    expect(c.clips.count()).toBe(0);
  });
  it('hold no more than the last minute or so in memory', async () => {
    const c = make(); c.clips.add('a', 'Kestrel', media('a'), 480);
    await s(600); expect(c.clips.kept()).toBeLessThanOrEqual(3);
  });
  it('stop and say so when the disk is full; stopping saves the one that is due', async () => {
    const c = make(disk(5)); c.clips.add('a', 'Kestrel', media('a'), 480);
    await s(20); c.clips.save('one'); await s(10);
    expect(c.problems).toEqual(['full']); expect(c.saved).toEqual([]); expect(FakeRecorder.on).toBe(0);
    const d = make(); d.clips.add('a', 'Kestrel', media('a'), 480);
    await s(20); d.clips.save('one'); await s(1); const over = d.clips.stop(); await s(1); await over;
    expect(d.saved).toHaveLength(1); expect(FakeRecorder.on).toBe(0);
  });
  it('are named after what happened', () => {
    expect(titleOf({ kind: 'ace', name: 'Kestrel' })).toBe('Kestrel ace');
    expect(titleOf({ kind: 'clutch', name: '晨星', versus: 3 })).toBe('晨星 1v3');
  });
});
