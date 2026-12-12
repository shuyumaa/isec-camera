import { describe, it, expect } from 'vitest';
// @ts-ignore browser module (plain JS)
import { QUALITY, ladderFor, bitrateKbps, source, connectionWarning, sortCodecs, acquire, explainLimit } from '../public/player-core.js';

describe('player-core', () => {
  it('quality presets: 1080p30 ~6 Mbps default, 720p ~2.5 Mbps fallback, 4K opt-in', () => {
    expect(QUALITY.hd).toEqual({ label: '1080p', width: 1920, height: 1080, fps: 30, kbps: 6000 });
    expect(QUALITY.sd).toEqual({ label: '720p', width: 1280, height: 720, fps: 30, kbps: 2500 });
    expect(QUALITY.uhd.height).toBe(2160);
    expect(ladderFor('hd').map((r: any) => r.label)).toEqual(['1080p', '720p']);
    expect(ladderFor('uhd').map((r: any) => r.label)).toEqual(['4K', '1080p', '720p']);
    expect(ladderFor('bogus').map((r: any) => r.label)).toEqual(['1080p', '720p']);
  });
  it('bitrate follows the delivered resolution, not the requested one', () => {
    expect(bitrateKbps(1920, 1080, 30)).toBe(6000);
    expect(bitrateKbps(1080, 1920, 30)).toBe(6000);   // portrait phone
    expect(bitrateKbps(1280, 720, 30)).toBe(2500);
    expect(bitrateKbps(640, 480, 30)).toBe(2500);
    expect(bitrateKbps(3840, 2160, 30)).toBe(20000);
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
  it('acquire walks 1080p → 720p → any camera at 30 fps, keeping the chosen source', async () => {
    const tried: any[] = [];
    const gum = async (c: any) => {
      tried.push([c.video.height?.min ?? 0, c.video.frameRate, c.video.facingMode]);
      if (c.video.height?.min) { const e = new Error('x'); e.name = 'OverconstrainedError'; throw e; }
      return { kind: 'stream', c };
    };
    const r = await acquire(gum, { facing: 'back' }, 'hd');
    expect(tried.map(t => t[0])).toEqual([1080, 720, 0]);
    expect(tried[0][1]).toEqual({ ideal: 30, max: 30 });
    expect(tried.every(t => t[2]?.ideal === 'environment')).toBe(true);
    expect(r.stream.kind).toBe('stream');
    expect(r.rung).toBeNull();
  });
  it('acquire rethrows permission errors instead of downgrading', async () => {
    const gum = async () => { const e = new Error('no'); e.name = 'NotAllowedError'; throw e; };
    await expect(acquire(gum, {}, 'hd')).rejects.toThrow('no');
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

// @ts-ignore browser module (plain JS)
import { STRINGS, pickLang } from '../public/player-i18n.js';
describe('player-i18n', () => {
  it('every English string has a Simplified Chinese counterpart', () => {
    expect(Object.keys(STRINGS['zh-CN']).sort()).toEqual(Object.keys(STRINGS.en).sort());
  });
  it('picks Chinese for zh browsers unless the player chose otherwise', () => {
    expect(pickLang(null, ['zh-CN', 'en'])).toBe('zh-CN');
    expect(pickLang(null, ['zh-TW'])).toBe('zh-CN');
    expect(pickLang(null, ['en-US'])).toBe('en');
    expect(pickLang('en', ['zh-CN'])).toBe('en');
    expect(pickLang('xx', ['en'])).toBe('en');
  });
});
