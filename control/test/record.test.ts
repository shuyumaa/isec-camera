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
