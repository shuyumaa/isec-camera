import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
// @ts-ignore plain browser module
import { createClips, titleOf } from '../public/clips-core.js';

/** Records in seconds: each blob says when its data began. */
class FakeRecorder extends EventTarget {
  static on = 0;
  state = 'inactive'; timer: any; from = 0;
  constructor(public media: any, public options: any) { super(); }
  start(ms: number) { this.state = 'recording'; FakeRecorder.on++; this.from = Date.now(); this.timer = setInterval(() => this.data(), ms); }
  pause() { this.state = 'paused'; clearInterval(this.timer); queueMicrotask(() => this.dispatchEvent(new Event('pause'))); }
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
const make = (d = disk(), Recorder = FakeRecorder) => { const problems: string[] = [], saved: string[] = [], lines: any[] = []; return { ...d, problems, saved, lines, clips: createClips({ folder: d.dir, types: ['video/mp4'], Recorder, onProblem: (p: string) => problems.push(p), onSaved: (t: string) => saved.push(t), timeline: ({ name, clips, marks }: any) => { lines.push([name, clips.map((c: any) => [c.camera, (c.from - T0) / 1000, (c.to - T0) / 1000]), marks.map((m: any) => [m.name, (m.at - T0) / 1000])]); return ''; } }) }; };
function slowDisk() {
  const d = disk(), open = d.dir.getDirectoryHandle;
  const { promise, resolve } = Promise.withResolvers<void>();
  d.dir.getDirectoryHandle = async name => { await promise; return open(name); };
  return { ...make(d), release: resolve };
}
const s = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);

describe('clips of a moment', () => {
  beforeEach(() => { vi.useFakeTimers({ now: T0 }); FakeRecorder.on = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it('finishes Stop if a clip folder never responds and never writes a late clip', async () => {
    const c = slowDisk();
    c.clips.add('a', 'Ana', media('a'), 480);
    await s(5); c.clips.save('clip'); await s(9);
    const done = c.clips.stop();
    await s(91); await done;
    expect(c.problems).toEqual(['slow']);
    c.release(); await s(1);
    expect(c.saved).toEqual([]);
    expect(Object.values(c.dirs)).toEqual([{}]);
    expect(FakeRecorder.on).toBe(0);
  });
  it('keeps the other nine files when one of ten cameras hits the storage quota', async () => {
    const d = disk(), open = d.dir.getDirectoryHandle;
    d.dir.getDirectoryHandle = async name => {
      const folder = await open(name), original = folder.getFileHandle;
      folder.getFileHandle = async file => {
        if (file.startsWith('Player0 ')) throw new DOMException('full', 'QuotaExceededError');
        return original(file);
      };
      return folder;
    };
    const c = make(d);
    for (let i = 0; i < 10; i++) c.clips.add(String(i), 'Player' + i, media(String(i)), 480);
    await s(10); c.clips.save('clip'); await s(9); await c.clips.stop();
    expect(c.problems).toEqual(['full']);
    expect(c.saved).toEqual([]);
    expect(Object.keys(Object.values(c.dirs)[0]!)).toHaveLength(9);
    expect(FakeRecorder.on).toBe(0);
  });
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
  it('keeps the other camera without announcing a complete clip when one encoder fails at the cut', async () => {
    class FailedCut extends FakeRecorder {
      stop() { if (this.media.id === 'a') this.dispatchEvent(new Event('error')); super.stop(); }
    }
    const { clips, problems, saved, dirs } = make(disk(), FailedCut);
    clips.add('a', 'Ana', media('a'), 480); clips.add('b', 'Ben', media('b'), 480);
    await s(5); clips.save('clip'); await s(10);
    await clips.stop();
    expect(saved).toEqual([]);
    expect(problems).toEqual(['format']);
    expect(FakeRecorder.on).toBe(0);
    expect(await spans(dirs['19-05-05 clip'] ?? {})).toMatchObject({ 'Ben 19-05-00.mp4': [0, 13] });
  });
  it('stops capture immediately while the previous clip is still saving', async () => {
    const c = slowDisk();
    c.clips.add('a', 'Ana', media('a'), 480);
    await s(5); c.clips.save('first'); await s(9);
    c.clips.save('second'); await s(1);
    const stopped = c.clips.stop();
    c.clips.save('late');
    await s(4); c.release(); await stopped;
    expect(Object.values(await spans(Object.values(c.dirs)[1]!))).toEqual([[0, 13], [13, 15]]);
    expect(c.saved).toEqual(['19-05-05 first', '19-05-14 second']);
  });
  it('puts a mark during the cut into the next clip with its own reaction', async () => {
    class Delayed extends FakeRecorder {
      pause() { this.state = 'paused'; clearInterval(this.timer); setTimeout(() => this.dispatchEvent(new Event('pause')), 500); }
    }
    const c = make(disk(), Delayed);
    c.clips.add('a', 'Ana', media('a'), 480);
    await s(5); c.clips.save('first'); await s(8.2);
    c.clips.save('second'); await s(9);
    expect(c.lines).toEqual([
      ['19-05-05 first', [['a', 0, 13]], [['first', 5]]],
      ['19-05-13 second', [['a', 0, 13], ['a', 13, 21.2]], [['second', 13.2]]],
    ]);
    const stopped = c.clips.stop(); await s(1); await stopped;
  });
  it('cuts on time and keeps the pre-roll even if an older write outlasts the memory buffer', async () => {
    const c = slowDisk();
    c.clips.add('a', 'Ana', media('a'), 480);
    await s(5); c.clips.save('first'); await s(9); c.clips.save('second');
    await s(21); c.clips.resized('a', 720); await s(35); c.clips.resized('a', 480);
    await s(1); c.release(); await s(1); await c.clips.stop();
    expect(Object.values(await spans(c.dirs['19-05-14 second']!))).toEqual([[0, 13], [13, 22]]);
  });
  it('keeps available cameras if a delayed timer missed part of the pre-roll', async () => {
    const c = make();
    c.clips.add('a', 'Ana', media('a'), 480);
    await s(5); c.clips.remove('a'); await s(1);
    c.clips.add('b', 'Ben', media('b'), 480); c.clips.save('clip');
    // Wall time passed while timers were suspended. A resize closes another file first.
    vi.setSystemTime(T0 + 50_000); c.clips.resized('b', 720);
    await s(9); await c.clips.stop();
    expect(c.problems).toEqual(['format']);
    expect(c.saved).toEqual([]);
    expect(await spans(c.dirs['19-05-06 clip'] ?? {})).toMatchObject({ 'Ben 19-05-06.mp4': [6, 50] });
  });
  it('stops with a slow-folder error instead of queuing clips forever', async () => {
    const c = slowDisk();
    c.clips.add('a', 'Ana', media('a'), 480);
    for (let i = 0; i < 10; i++) { c.clips.save('clip'); await s(9); }
    expect(c.problems).toEqual(['slow']);
    expect(FakeRecorder.on).toBe(0);
    c.release(); await c.clips.stop();
    expect(Object.keys(c.dirs['19-05-00 clip']!)).toContain('Timeline.xml');
    expect(c.saved).toEqual([]);   // A late success must not overwrite the error.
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
