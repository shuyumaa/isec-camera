import { describe, expect, it, vi } from 'vitest';
// @ts-ignore plain browser module
import { createRecording, dayFolder, fileName, pickTypes, testFolder } from '../public/record-core.js';

const NOW = new Date(2026, 11, 26, 19, 5, 9);
/** A folder in memory that behaves like the browser's: a file appears complete when it is closed. */
function disk({ room = Infinity } = {}) {
  const files = new Map<string, Blob[] | null>(), dirs = new Map<string, any>(); let used = 0;
  const full = () => Object.assign(new Error('full'), { name: 'QuotaExceededError' });
  const dir: any = {
    files, dirs,
    async getDirectoryHandle(name: string) { if (!dirs.has(name)) dirs.set(name, disk({ room })); return dirs.get(name).dir; },
    async removeEntry(name: string) { files.delete(name); },
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name)) { if (!o?.create) throw Object.assign(new Error('none'), { name: 'NotFoundError' }); files.set(name, null); }
      return { async createWritable() { const parts: Blob[] = [];
        return { async write(b: Blob) { used += b.size ?? 1; if (used > room) throw full(); parts.push(b); }, async close() { files.set(name, parts); }, async abort() {} }; } };
    },
  };
  return { dir, files, dirs };
}
class FakeRecorder extends EventTarget {
  static all: FakeRecorder[] = []; static broken = new Set<string>();
  state = 'inactive'; mimeType: string;
  constructor(public media: any, public options: any) { super(); this.mimeType = options.mimeType; FakeRecorder.all.push(this); }
  start() { this.state = 'recording'; if (FakeRecorder.broken.has(this.mimeType)) queueMicrotask(() => { this.dispatchEvent(new Event('error')); this.stop(); }); }
  pause() { this.state = 'paused'; queueMicrotask(() => this.dispatchEvent(new Event('pause'))); }
  data(size: number) { this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([new Uint8Array(size)]) })); }
  stop() { if (this.state === 'inactive') return; this.state = 'inactive'; queueMicrotask(() => { if (!FakeRecorder.broken.has(this.mimeType)) this.data(10); this.dispatchEvent(new Event('stop')); }); }
}
const settle = () => new Promise(r => setTimeout(r, 5));
const make = (dir: any, over = {}) => {
  FakeRecorder.all = []; FakeRecorder.broken = new Set();
  const problems: string[] = [], rec = createRecording({ folder: dir, types: ['video/mp4;codecs=avc1,opus', 'video/webm;codecs=vp8,opus'], Recorder: FakeRecorder, now: () => NOW, onProblem: (p: string) => problems.push(p), ...over });
  return { rec, problems };
};
const media = () => ({ active: true });

describe('file names', () => {
  it('are safe on Windows, Mac and synced drives', () => {
    expect(fileName('M1-A1 Aust1N', NOW, 'video/mp4;codecs=avc1')).toBe('M1-A1 Aust1N 19-05-09.mp4');
    expect(fileName('../a\\b:c*?"<>|\u0000 .', NOW, 'video/webm')).toBe('a b c 19-05-09.webm');
    expect(fileName('...', NOW, 'video/webm')).toBe('Camera 19-05-09.webm');
    expect(fileName('选手一', NOW, 'video/webm')).toBe('选手一 19-05-09.webm');
    expect(dayFolder(NOW)).toBe('ISEC 2026-12-26');
  });
  it('MP4 comes first where the browser can make one', () => {
    expect(pickTypes((t: string) => t.includes('mp4') || t.includes('webm'))[0]).toMatch(/^video\/mp4;codecs=avc1/);
    expect(pickTypes((t: string) => t.includes('webm'))[0]).toMatch(/^video\/webm/);
    expect(pickTypes(() => false)).toEqual([]);
  });
});

describe('the chosen folder', () => {
  it('keeps an existing folder probe intact', async () => {
    const d = disk(), original = [new Blob(['mine'])];
    d.files.set('ISEC test.tmp', original);
    expect(await testFolder(d.dir)).toBe('');
    expect(d.files.get('ISEC test.tmp')).toBe(original);
  });
  it('reports a failed final chunk even after stop', async () => {
    const { rec } = make(disk({ room: 0 }).dir);
    rec.add('1', 'Player', media(), 720);
    expect(await rec.stop()).toBe('full');
  });
  it('is tried out first, and left as it was', async () => { const d = disk(); expect(await testFolder(d.dir)).toBe(''); expect(d.files.size).toBe(0); });
  it('says when it’s full or can’t be written', async () => {
    expect(await testFolder(disk({ room: 0 }).dir)).toBe('full');
    expect(await testFolder({ getFileHandle: async () => { throw Object.assign(new Error(), { name: 'NotAllowedError' }); } })).toBe('blocked');
  });
});

describe('recording', () => {
  it.each(['cut', 'remove', 'stop'])('keeps audio queued before %s without capturing later samples', async action => {
    const d = disk(); let t = 0;
    const { rec } = make(d.dir, { now: () => new Date(+NOW + t) });
    rec.add('a', 'Ana', media(), 480);
    const take = FakeRecorder.all[0]!;
    take.data(5);
    // Chromium drops encoder work still queued on the main thread at stop().
    queueMicrotask(() => { if (take.state !== 'inactive') take.data(22); });
    t = 9000;
    const end = action === 'cut' ? rec.cut() : action === 'remove' ? rec.remove('a') : rec.stop();
    if (take.state === 'recording') take.data(99);
    t += 500;
    await end;
    expect(await rec.stop()).toBe('');
    expect(d.files.get('Ana 19-05-09.mp4')?.map(b => b.size)).toEqual([5, 22, 10]);
    expect(rec.clips()[0].to).toBe(+NOW + 9000);
  });
  it('finishes a muted camera once even if the source ends during the drain', async () => {
    const d = disk(), { rec, problems } = make(d.dir);
    const source = { active: true, muted: true };
    rec.add('a', 'Ana', source, 480);
    const take = FakeRecorder.all[0]!;
    rec.remove('a');
    source.active = false; take.stop();
    expect(await rec.stop()).toBe('');
    expect(d.files.get('Ana 19-05-09.mp4')?.map(b => b.size)).toEqual([10]);
    expect(problems).toEqual([]);
  });
  it.each(['pause', 'stop'])('reports a missing %s event and ignores events after the file closed', async event => {
    vi.useFakeTimers();
    try {
      class StuckRecorder extends FakeRecorder {
        pause() { if (event === 'pause') this.state = 'paused'; else super.pause(); }
        stop() { if (event === 'stop') this.state = 'inactive'; else super.stop(); }
      }
      const d = disk(), { rec } = make(d.dir, { Recorder: StuckRecorder });
      rec.add('a', 'Ana', media(), 480);
      const take = FakeRecorder.all[0]!;
      take.data(5);
      const results: string[] = [];
      rec.stop().then((result: string) => results.push(result));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(results).toEqual(['format']);
      take.dispatchEvent(new Event('pause')); take.data(99); take.dispatchEvent(new Event('stop'));
      await vi.runAllTimersAsync();
      expect(d.files.get('Ana 19-05-09.mp4')?.map(b => b.size)).toEqual(event === 'stop' ? [5] : [5, 10]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('reports an encoder error at the end and still closes the partial file', async () => {
    const d = disk(), { rec } = make(d.dir);
    rec.add('a', 'Ana', media(), 480);
    const take = FakeRecorder.all[0]!;
    take.data(5);
    queueMicrotask(() => take.dispatchEvent(new Event('error')));
    expect(await rec.stop()).toBe('format');
    expect(d.files.get('Ana 19-05-09.mp4')?.map(b => b.size)).toEqual([5, 10]);
  });
  it('does not wait for a stop event from an encoder that could not start', async () => {
    class Refused extends FakeRecorder { start() { throw new DOMException('encoder unavailable', 'NotSupportedError'); } }
    const { rec, problems } = make(disk().dir, { Recorder: Refused });
    rec.add('a', 'Ana', media(), 480);
    expect(await rec.stop()).toBe('format');
    expect(problems).toEqual(['format']);
  });
  it('writes one file for each camera, and each is complete once it stops', async () => {
    const d = disk(), { rec } = make(d.dir);
    rec.add('a', 'Ana', media(), 480); rec.add('b', 'Ben', media(), 720);
    await settle(); for (const r of FakeRecorder.all) r.data(100);
    await rec.stop();
    expect([...d.files.keys()].sort()).toEqual(['Ana 19-05-09.mp4', 'Ben 19-05-09.mp4']);
    for (const parts of d.files.values()) expect(parts!.reduce((n, b) => n + b.size, 0)).toBe(110);
    expect(FakeRecorder.all[1]!.options.videoBitsPerSecond).toBeGreaterThan(FakeRecorder.all[0]!.options.videoBitsPerSecond);
  });
  it('knows which files there are, of whom, and from when to when', async () => {
    const d = disk(); let t = 0;
    const { rec } = make(d.dir, { now: () => new Date(+NOW + t) });
    rec.add('a', 'Ana', media(), 480); await settle(); FakeRecorder.all[0]!.data(5); await settle();
    t = 4000; expect(rec.clips()).toEqual([{ camera: 'a', file: 'Ana 19-05-09.mp4', from: +NOW, to: +NOW + 4000 }]);   // still going on
    t = 9000; rec.remove('a'); await settle(); t = 20_000;
    expect(rec.clips()).toEqual([{ camera: 'a', file: 'Ana 19-05-09.mp4', from: +NOW, to: +NOW + 9000 }]);
    rec.add('b', 'Ben', media(), 480); expect(rec.clips()).toHaveLength(1);   // nothing of Ben is there yet
  });
  it('starts a new file every few minutes without a gap', async () => {
    vi.useFakeTimers();
    try {
      const d = disk(), { rec } = make(d.dir, { segmentMs: 1000 });
      rec.add('a', 'Ana', media(), 480);
      await vi.advanceTimersByTimeAsync(1001);
      const [one, two] = FakeRecorder.all;
      expect(two!.state).toBe('recording');            // running before the first one stops
      await vi.advanceTimersByTimeAsync(1500);
      expect(one!.state).toBe('inactive');
      const done = rec.stop(); await vi.advanceTimersByTimeAsync(100); await done;
      expect(d.files.size).toBeGreaterThan(1);           // same second, so they need different names
      expect([...d.files.values()].every(Boolean)).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it('a new picture size or connection gets a new file; the same one doesn’t', async () => {
    const d = disk(), { rec } = make(d.dir), m = media();
    rec.add('a', 'Ana', m, 480); rec.add('a', 'Ana', m, 480); expect(FakeRecorder.all).toHaveLength(1);
    rec.add('a', 'Ana', media(), 480); expect(FakeRecorder.all).toHaveLength(2);
    rec.resized('a'); expect(FakeRecorder.all).toHaveLength(3);
    rec.remove('a'); await settle(); expect(FakeRecorder.all.every(r => r.state === 'inactive')).toBe(true);
    await rec.stop();
  });
  it('falls back to the next format when the first one fails', async () => {
    const d = disk(), { rec, problems } = make(d.dir);
    FakeRecorder.broken.add('video/mp4;codecs=avc1,opus');
    rec.add('a', 'Ana', media(), 480);
    await settle(); await settle();
    expect(FakeRecorder.all.at(-1)!.mimeType).toMatch(/webm/); expect(FakeRecorder.all.at(-1)!.state).toBe('recording');
    await rec.stop(); expect(problems).toEqual([]);
    expect([...d.files.keys()]).toEqual(['Ana 19-05-09.webm']);
  });
  it('stops everything and says so once when the disk is full', async () => {
    const d = disk({ room: 150 }), { rec, problems } = make(d.dir);
    rec.add('a', 'Ana', media(), 480); rec.add('b', 'Ben', media(), 480);
    await settle(); for (const r of FakeRecorder.all) { r.data(100); r.data(100); }
    await settle(); await settle();
    expect(problems).toEqual(['full']);
    expect(FakeRecorder.all.every(r => r.state === 'inactive')).toBe(true);
    rec.add('c', 'Cy', media(), 480); expect(FakeRecorder.all).toHaveLength(2);
  });
  it.each(['open', 'write', 'close'])('reports one slow-folder error if %s hangs and lets Stop finish', async stage => {
    vi.useFakeTimers();
    try {
      const d = disk();
      const stuck = Promise.withResolvers<void>();
      const abort = vi.fn(async () => {});
      const writer = { write: vi.fn(async () => { if (stage === 'write') await stuck.promise; }),
        close: vi.fn(async () => { if (stage === 'close') await stuck.promise; }), abort };
      const folder = { getFileHandle: async (name: string, opts?: { create?: boolean }) => {
        if (!name.startsWith('Slow ') || !opts?.create) return d.dir.getFileHandle(name, opts);
        return { createWritable: async () => { if (stage === 'open') await stuck.promise; return writer; } };
      } };
      const { rec, problems } = make(folder);
      rec.add('1', 'Slow', media(), 480);
      rec.add('2', 'Healthy', media(), 480);
      FakeRecorder.all[0]!.data(50);
      rec.remove('1');
      await vi.advanceTimersByTimeAsync(31_000);
      expect(problems).toEqual(['slow']);
      expect(await rec.stop()).toBe('slow');
      expect(d.files.get('Healthy 19-05-09.mp4')?.length).toBe(1);
      stuck.resolve();
      await vi.advanceTimersByTimeAsync(10);
      expect(problems).toEqual(['slow']);
      if (stage !== 'close') expect(abort).toHaveBeenCalledOnce();
      if (stage === 'open') expect(writer.write).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('says when the folder can’t keep up', async () => {
    const d = disk(), slow = { ...d.dir, getFileHandle: async (name: string, o?: { create?: boolean }) => (o?.create || await d.dir.getFileHandle(name)) && ({ createWritable: async () => ({ write: () => new Promise(() => {}), close: async () => {}, abort: async () => {} }) }) };
    const { rec, problems } = make(slow, { maxWaiting: 150 });
    rec.add('a', 'Ana', media(), 480); await settle();
    FakeRecorder.all[0]!.data(100); expect(problems).toEqual([]); FakeRecorder.all[0]!.data(100); expect(problems).toEqual(['slow']);
  });
});

describe('files that others decide on', () => {
  it('end when asked, and don’t while they are held', async () => {
    const d = disk(), { rec } = make(d.dir, { segmentMs: 40 });
    rec.add('a', 'Kestrel', media(), 480); FakeRecorder.all[0]!.data(10);
    rec.hold(true); await new Promise(r => setTimeout(r, 90));
    expect(FakeRecorder.all).toHaveLength(1);
    await rec.cut(); expect(FakeRecorder.all).toHaveLength(2);
    expect([...d.files.values()].filter(Boolean)).toHaveLength(1);
    rec.hold(false); await new Promise(r => setTimeout(r, 90)); expect(FakeRecorder.all.length).toBeGreaterThan(2);
    await rec.stop();
  });
});

it('reports a stalled folder check before starting any cameras', async () => {
  vi.useFakeTimers();
  try {
    const result = vi.fn();
    void testFolder({ getFileHandle: () => new Promise(() => {}) }).then(result);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(result).toHaveBeenCalledWith('slow');
  } finally { vi.useRealTimers(); }
});

describe('one capture per PD and camera', () => {
  it('keeps a healthy recording if a late join cannot start', async () => {
    class Busy extends FakeRecorder {
      start() {
        if (FakeRecorder.all.length > 1) throw new Error('busy');
        super.start();
      }
    }
    const pool = new Map(), a = make(disk().dir, { pool, Recorder: Busy }), b = make(disk().dir, { pool, Recorder: Busy });
    const stream = media();
    a.rec.add('a', 'Ana', stream, 480);
    const original = FakeRecorder.all[0]!;
    original.data(21);
    b.rec.add('a', 'Ana', stream, 480);
    expect(b.problems).toEqual(['format']);
    expect(original.state).toBe('recording');
    expect(a.rec.count()).toBe(1);
    original.data(32);
    expect(await a.rec.stop()).toBe('');
    expect(pool.size).toBe(0);
  });
  it('excludes time spent draining a short empty take from the missing data check', async () => {
    class Delayed extends FakeRecorder {
      pause() { this.state = 'paused'; }
      data(size: number) { super.data(this === FakeRecorder.all[0] ? 0 : size); }
    }
    let ms = 0;
    const { rec, problems } = make(disk().dir, { Recorder: Delayed, now: () => new Date(+NOW + ms) });
    rec.add('a', 'Ana', media(), 480);
    ms = 70;
    rec.resized('a', 720);
    ms += 2500;
    FakeRecorder.all[0]!.dispatchEvent(new Event('pause'));
    await settle();
    const remaining = rec.count(), done = rec.stop();
    FakeRecorder.all[1]!.dispatchEvent(new Event('pause'));
    expect(await done).toBe('');
    expect(problems).toEqual([]);
    expect(remaining).toBe(1);
  });
  function pair(room = Infinity) {
    const pool = new Map(), diskA = disk({ room }), diskB = disk();
    const a = make(diskA.dir, { pool }), b = make(diskB.dir, { pool });
    return { a: a.rec, b: b.rec, pool, diskA, diskB };
  }
  it('fans ten encoders out to twenty independent files and cuts both at a decodable boundary', async () => {
    const { a, b, pool, diskA, diskB } = pair();
    for (let i = 0; i < 10; i++) {
      const stream = media();
      for (const tape of [a,b]) tape.add(String(i), 'Seat' + i, stream, 480);
    }
    expect(FakeRecorder.all).toHaveLength(10);
    for (const r of FakeRecorder.all) r.data(32);
    await b.cut();
    expect(FakeRecorder.all.filter(r => r.state === 'recording')).toHaveLength(10);
    await Promise.all([a.stop(), b.stop()]);
    expect(pool.size).toBe(0);
    expect(FakeRecorder.all).toHaveLength(20);
    expect(diskA.files.size).toBe(20);
    expect(diskB.files).toEqual(diskA.files);
    for (const blobs of diskA.files.values()) expect(blobs?.at(-1)?.size).toBe(10);
  });
  it('never shares earlier bytes with a later joiner and keeps recording after one output stops', async () => {
    const { a,b,pool,diskA,diskB } = pair();
    const m = media();
    a.add('a','Ana',m,480);
    FakeRecorder.all[0]!.data(42);
    await settle();
    b.add('a','Ana',m,480);
    FakeRecorder.all.at(-1)!.data(23);
    await b.stop();
    expect(FakeRecorder.all.filter(r=>r.state === 'recording')).toHaveLength(1);
    FakeRecorder.all.at(-1)!.data(15);
    await a.stop();
    const sizes = (d: ReturnType<typeof disk>) => [...d.files.values()].flatMap(parts=>parts!.map(b=>b.size));
    expect(sizes(diskA)).toEqual([42,10,23,10,15,10]);
    expect(sizes(diskB)).toEqual([23,10]);
    expect(pool.size).toBe(0);
  });
  it('keeps the second destination going when one disk fills', async () => {
    const { a,b,pool,diskB } = pair(1);
    const m = media();
    for (const tape of [a,b]) tape.add('a','Ana',m,480);
    FakeRecorder.all[0]!.data(22);
    await settle();
    expect(await a.stop()).toBe('full');
    expect(FakeRecorder.all.at(-1)!.state).toBe('recording');
    expect(await b.stop()).toBe('');
    expect([...diskB.files.values()][0]?.[0]?.size).toBe(22);
    expect(pool.size).toBe(0);
  });
});

it('reports a native encoder that returns only empty chunks after several seconds', async () => {
  class Empty extends FakeRecorder {
    data() { super.data(0); }
  }
  let ms = 0;
  const { rec } = make(disk().dir, { Recorder: Empty, now: () => new Date(+NOW + ms) });
  rec.add('a','Ana',media(),480);
  ms = 8000;
  expect(await rec.stop()).toBe('format');
});

it('spreads the automatic clip rollovers instead of starting ten extra encoders at once', async () => {
  vi.useFakeTimers({ now: NOW });
  try {
    const pool = new Map(), a = make(disk().dir, { pool }), b = make(disk().dir, { pool, segmentMs: 30_000 });
    for (let i = 0; i < 10; i++) {
      const m = media();
      for (const tape of [a.rec,b.rec]) tape.add(String(i),'Test'+i,m,480);
    }
    let peak = 0;
    for (let i=0;i<320;i++) {
      await vi.advanceTimersByTimeAsync(100);
      peak = Math.max(peak, FakeRecorder.all.filter(r=>r.state==='recording').length);
    }
    expect(FakeRecorder.all).toHaveLength(20);
    await Promise.all([a.rec.stop(),b.rec.stop()]);
    expect(peak).toBe(11);
    expect(pool.size).toBe(0);
  } finally { vi.useRealTimers(); }
});
