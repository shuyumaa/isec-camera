import { describe, it, expect } from 'vitest';
// @ts-ignore browser module (plain JS)
import { LADDER, pickRung, bitrateKbps, sortCodecs, acquire, explainLimit } from '../public/player-core.js';

describe('player-core', () => {
  it('pickRung chooses the highest rung the camera supports', () => {
    expect(pickRung({ width: { max: 3840 }, height: { max: 2160 } })).toEqual(LADDER[0]);
    expect(pickRung({ width: { max: 1920 }, height: { max: 1080 } })).toEqual(LADDER[2]);
    expect(pickRung({ width: { max: 640 }, height: { max: 480 } })).toEqual(LADDER[3]);
    expect(pickRung(undefined)).toEqual(LADDER[0]);
  });
  it('bitrate scales with resolution and frame rate', () => {
    expect(bitrateKbps(3840, 2160, 30)).toBe(25000);
    expect(bitrateKbps(3840, 2160, 60)).toBe(35000);
    expect(bitrateKbps(1920, 1080, 30)).toBe(8000);
    expect(bitrateKbps(1280, 720, 30)).toBe(4000);
    expect(bitrateKbps(640, 480, 30)).toBe(4000);
  });
  it('sortCodecs puts H264 packetization-mode=1 first and drops RTX-less junk order', () => {
    const c = [{ mimeType: 'video/VP8' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=0' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640034' }, { mimeType: 'video/rtx' }];
    const s = sortCodecs(c);
    expect(s[0].sdpFmtpLine).toContain('packetization-mode=1');
    expect(s[1].mimeType).toBe('video/H264');
    expect(s.map((x: any) => x.mimeType)).toContain('video/rtx');
  });
  it('acquire walks down the ladder on OverconstrainedError and ends with any camera', async () => {
    const tried: number[] = [];
    const gum = async (c: any) => {
      const h = c.video.height?.min;
      tried.push(h ?? 0);
      if (h && h > 720) { const e = new Error('x'); e.name = 'OverconstrainedError'; throw e; }
      if (h === 720) { const e = new Error('x'); e.name = 'OverconstrainedError'; throw e; }
      return { kind: 'stream', c };
    };
    const r = await acquire(gum, undefined);
    expect(tried).toEqual([2160, 1440, 1080, 720, 0]);
    expect(r.stream.kind).toBe('stream');
  });
  it('acquire rethrows permission errors instead of downgrading', async () => {
    const gum = async () => { const e = new Error('no'); e.name = 'NotAllowedError'; throw e; };
    await expect(acquire(gum, undefined)).rejects.toThrow('no');
  });
  it('sortCodecs prefers H264 High profile over Constrained Baseline', () => {
    const s = sortCodecs([{ mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=42e01f' }, { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640c1f' }]);
    expect(s[0].sdpFmtpLine).toContain('640c1f');
  });
  it('explainLimit gives a player-facing reason', () => {
    expect(explainLimit('cpu')).toMatch(/computer/i);
    expect(explainLimit('bandwidth')).toMatch(/upload/i);
    expect(explainLimit('none')).toBe('');
  });
});
