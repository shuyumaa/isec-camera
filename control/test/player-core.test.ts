import { describe, it, expect } from 'vitest';
// @ts-ignore browser module (plain JS)
import { QUALITY, qualityFor, sending, createEaser, source, connectionWarning, sortCodecs, acquire, limitEncoding, limitSender, sendingAdvice } from '../public/player-core.js';

describe('player-core', () => {
  it('offers 360p, 480p and 720p, and 480p unless the player picks another', () => {
    expect(Object.values(QUALITY)).toEqual([
      { label: '360p', width: 640, height: 360, fps: 30, kbps: 700 },
      { label: '480p', width: 854, height: 480, fps: 30, kbps: 1200 },
      { label: '720p', width: 1280, height: 720, fps: 30, kbps: 2500 },
    ]);
    expect(qualityFor('low').label).toBe('360p');
    for (const gone of ['hd', 'uhd', 'bogus', undefined]) expect(qualityFor(gone).label).toBe('480p');
  });
  it('never sends more than the chosen quality, whatever the camera gives', () => {
    expect(sending({ width: 854, height: 480, frameRate: 30 }, 'ld')).toEqual({ w: 854, h: 480, kbps: 1200, fps: 30, scale: 1 });
    expect(sending({ width: 1920, height: 1080, frameRate: 60 }, 'sd')).toEqual({ w: 1280, h: 720, kbps: 2500, fps: 30, scale: 1.5 });
    expect(sending({ width: 1080, height: 1920, frameRate: 30 }, 'low')).toEqual({ w: 360, h: 640, kbps: 700, fps: 30, scale: 3 });   // upright phone
    expect(sending({ width: 640, height: 360, frameRate: 24 }, 'sd')).toEqual({ w: 640, h: 360, kbps: 700, fps: 24, scale: 1 });   // a small camera gets what its size needs
    expect(sending({}, 'ld')).toEqual({ w: 854, h: 480, kbps: 1200, fps: 30, scale: 1 });
  });
  it('limits a view and leaves shrinking the picture to createEaser', () => {
    const p = limitEncoding({ transactionId: 'x', encodings: [{ active: true }] }, { kbps: 1200, fps: 30, scale: 1.5 });
    expect(p).toEqual({ transactionId: 'x', degradationPreference: 'maintain-resolution', encodings: [{ active: true, networkPriority: 'high', maxBitrate: 1_200_000, maxFramerate: 30, scaleResolutionDownBy: 1.5 }] });
    expect(limitEncoding({}, { kbps: 1200, fps: 30, scale: 1 })).toEqual({ degradationPreference: 'maintain-resolution' });   // no encodings yet
  });
  it('keeps the limits that matter when a browser refuses the finer ones', async () => {
    const set: any[] = [], sender = { getParameters: () => ({ encodings: [{ active: true }] }), async setParameters(p: any) { if (p.degradationPreference) throw new Error('unknown'); set.push(p); } };
    await limitSender(sender, { kbps: 1200, fps: 30, scale: 2 });
    expect(set).toEqual([{ encodings: [{ active: true, maxBitrate: 1_200_000, scaleResolutionDownBy: 2 }] }]);
    await limitSender({ getParameters: () => ({}), setParameters: async () => { throw new Error('closed'); } }, { kbps: 1, fps: 1, scale: 1 });   // never throws
  });
  describe('easing a view that loses frames', () => {
    const s = (n: number, fps: number) => Array(n).fill(fps);
    // One second per entry: how many frames were encoded. Gives the scale after each.
    const run = (easer: any, seconds: number[], camera: number | undefined = 30) => seconds.map(n => { easer.add(n); easer.step({ frames: easer.total, camera, at: easer.at }); return easer.scale; });
    // Five smooth seconds first, which is past the start of a view.
    const make = () => { const e = createEaser(); const m = Object.assign(Object.create(null, { scale: { get: () => e.scale } }), { step: e.step, total: 0, at: 0, add(n: number) { this.total += n; this.at += 1000; } }); run(m, s(6, 30)); return m; };

    it('shrinks the picture within two seconds, and further only if that did not help', () => {
      const e = make();
      expect(run(e, [30, 30, 20])).toEqual([1, 1, 1.5]);
      expect(run(e, [20, 20, 20, 20])).toEqual([1.5, 2, 2, 2]);   // the first second after a change does not count
      expect(run(make(), [30, 30, 8])).toEqual([1, 1, 2]);   // most frames lost: all the way at once
    });
    it('brings the size back once it has been smooth for a while', () => {
      const e = make();
      run(e, [30, 20]);
      expect(run(e, s(8, 30)).at(-1)).toBe(1.5);
      expect(run(e, s(1, 30)).at(-1)).toBe(1);
    });
    it('waits longer each time the full size turns out to be too much', () => {
      const e = make();
      run(e, [30, 20, ...s(9, 30)]);
      expect(e.scale).toBe(1);
      expect(run(e, [30, 20]).at(-1)).toBe(1.5);
      expect(run(e, s(16, 30)).at(-1)).toBe(1.5);
      expect(run(e, s(1, 30)).at(-1)).toBe(1);
    });
    /** Looks every 400 ms, as the page does. The camera gives 12 frames in that time. */
    const quick = () => { const e = createEaser(); let taken = 0, frames = 0, at = 0;
      return { step: (kept: number) => { at += 400; taken += 12; frames += kept; e.step({ frames, taken, camera: 30, at }); return e.scale; } }; };
    it('notices within a second, but lets a single hiccup pass', () => {
      const q = quick();
      for (let i = 0; i < 20; i++) q.step(12);
      expect([q.step(3), q.step(12), q.step(6), q.step(12)]).toEqual([1, 1, 1, 1]);
      expect([q.step(3), q.step(3)]).toEqual([1, 2]);
    });
    it('a hiccup now and then doesn’t keep the picture small', () => {
      const q = quick();
      for (let i = 0; i < 20; i++) q.step(12);
      q.step(3); q.step(3);
      let scale = 2;
      for (let i = 0; i < 60; i++) scale = q.step(i % 12 ? 12 : 6);
      expect(scale).toBe(1);
    });
    it('is back at full size soon after a slow start, which says nothing about movement', () => {
      const q = quick();
      q.step(1); q.step(0); expect(q.step(0)).toBe(2);
      let scale = 2;
      for (let i = 0; i < 14; i++) scale = q.step(12);
      expect(scale).toBe(1);
    });
    it('counts what the camera really gave: a slow one loses nothing', () => {
      const e = createEaser(); let n = 0;
      for (let i = 0; i < 20; i++) expect(e.step({ frames: n += 5, taken: n, camera: 30, at: i * 400 })).toBe(false);
    });
    it('doesn’t judge the first moments, before anything was encoded', () => {
      const e = createEaser();
      for (let i = 0; i < 5; i++) expect(e.step({ frames: 0, taken: i * 12, camera: 30, at: i * 400 })).toBe(false);
    });
    it('leaves a camera alone that is slow itself, or whose rate is unknown', () => {
      expect(run(make(), s(6, 14), 15).at(-1)).toBe(1);
      const e = createEaser();
      for (let i = 0; i < 6; i++) expect(e.step({ frames: i * 5, camera: undefined, at: i * 1000 })).toBe(false);
      expect(e.scale).toBe(1);
    });
  });
  it('blames the upload only when it is slow, not when big movement fills the limit', () => {
    expect(sendingAdvice('bandwidth', 3000, 1200)).toBe('');
    expect(sendingAdvice('bandwidth', undefined, 1200)).toBe('');
    expect(sendingAdvice('bandwidth', 600, 1200)).toBe('bandwidth');
    expect(sendingAdvice('none', 600, 1200)).toBe('slow');
    expect(sendingAdvice('cpu', 3000, 1200)).toBe('cpu');
    expect(sendingAdvice(undefined, undefined, 1200)).toBe('');
  });
  it('source constraints: a picked device wins, otherwise front/back by facingMode', () => {
    expect(source({ deviceId: 'abc' })).toEqual({ deviceId: { exact: 'abc' } });
    expect(source({ facing: 'back' })).toEqual({ facingMode: { ideal: 'environment' } });
    expect(source({ facing: 'front' })).toEqual({ facingMode: { ideal: 'user' } });
    expect(source({})).toEqual({});
  });
  it('connectionWarning flags an uplink below the target bitrate', () => {
    expect(connectionWarning(4000, 6000)).toBe('slow');
    expect(connectionWarning(9000, 6000)).toBe('');
    expect(connectionWarning(undefined, 6000)).toBe('');
  });
  it('sortCodecs puts H264 packetization-mode=1 first and drops RTX-less junk order', () => {
    const c = [{ mimeType: 'video/VP8' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=0' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640034' }, { mimeType: 'video/rtx' }];
    const s = sortCodecs(c);
    expect(s[0].sdpFmtpLine).toContain('packetization-mode=1');
    expect(s[1].mimeType).toBe('video/H264');
    expect(s.map((x: any) => x.mimeType)).toContain('video/rtx');
  });
  it('acquire asks for the chosen quality, then takes any camera at 30 fps, keeping the chosen source', async () => {
    const tried: any[] = [];
    const gum = async (c: any) => {
      tried.push([c.video.height?.min ?? 0, c.video.frameRate, c.video.facingMode]);
      if (c.video.height?.min) { const e = new Error('x'); e.name = 'OverconstrainedError'; throw e; }
      return { kind: 'stream', c };
    };
    const r = await acquire(gum, { facing: 'back' }, 'sd');
    expect(tried.map(t => t[0])).toEqual([720, 0]);
    expect(tried[0][1]).toEqual({ ideal: 30, max: 30 });
    expect(tried.every(t => t[2]?.ideal === 'environment')).toBe(true);
    expect(r.stream.kind).toBe('stream');
  });
  it('asks for the camera and the mic in one question', async () => {
    const asked: any[] = [];
    const r = await acquire(async (c: any) => { asked.push(c); return 'both'; }, {}, 'ld', 'mic-1');
    expect(r).toEqual({ stream: 'both', noMic: '' });
    expect(asked).toHaveLength(1);
    expect(asked[0].audio).toMatchObject({ deviceId: 'mic-1', echoCancellation: true });
  });
  it.each(['NotAllowedError', 'NotFoundError'])('takes the camera alone when the mic can’t be had (%s), and says why', async name => {
    const r = await acquire(async (c: any) => { if (c.audio) throw Object.assign(new Error('no'), { name }); return 'camera'; }, {}, 'ld');
    expect(r).toEqual({ stream: 'camera', noMic: name });
  });
  it('acquire rethrows permission errors instead of downgrading', async () => {
    const gum = async () => { const e = new Error('no'); e.name = 'NotAllowedError'; throw e; };
    await expect(acquire(gum, {}, 'sd')).rejects.toThrow('no');
  });
  it('sortCodecs prefers H264 High profile over Constrained Baseline', () => {
    const s = sortCodecs([{ mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=42e01f' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640c1f' }]);
    expect(s[0].sdpFmtpLine).toContain('640c1f');
  });
});

// @ts-ignore browser module (plain JS)
import { STRINGS } from '../public/player-i18n.js';
import { playerPage } from '../src/views/pages.js';
describe('player page words', () => {
  it('has words for everything on the page', () => {
    const keys = [...playerPage().v.matchAll(/data-t="([^"]+)"/g)].map(m => m[1]!);
    expect(keys.length).toBeGreaterThan(10);
    expect(keys.filter(k => !(k in STRINGS))).toEqual([]);
  });
});
