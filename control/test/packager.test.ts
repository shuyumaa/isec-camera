import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKeyring } from '../src/keys.js';
import { createPackager } from '../src/packager.js';
import { testConfig } from './helpers.js';

const MTX = process.env.MEDIAMTX_BIN;
const procs: ChildProcess[] = [];
afterAll(() => procs.forEach(p => p.kill('SIGKILL')));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await sleep(200); }
}

describe.skipIf(!MTX)('packager (ffmpeg -c copy → AES-128 HLS) against a real MediaMTX', () => {
  it('produces an encrypted playlist whose segments decrypt with the served key, and cleans up on stop', async () => {
    const port = 18554 + Math.floor(Math.random() * 500);
    const dir = mkdtempSync(join(tmpdir(), 'mtx-'));
    writeFileSync(join(dir, 'm.yml'), `logLevel: error\nrtspAddress: 127.0.0.1:${port}\nrtspTransports: [tcp]\nrtmp: no\nhls: no\nwebrtc: no\nsrt: no\napi: no\n` +
      `authInternalUsers:\n  - user: any\n    permissions: [{action: publish}]\n  - user: packager\n    pass: pw\n    permissions: [{action: read}]\npaths:\n  "~^live/[a-z0-9]{12}$": {}\n`);
    procs.push(spawn(MTX!, [join(dir, 'm.yml')], { stdio: 'ignore' }));
    await sleep(800);
    const stream = 'abcdefghijkl';
    procs.push(spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-f', 'rtsp', '-rtsp_transport', 'tcp', `rtsp://127.0.0.1:${port}/live/${stream}`], { stdio: 'ignore' }));
    await sleep(1500);

    const cfg = testConfig({ mtxRtsp: `rtsp://127.0.0.1:${port}`, readUser: 'packager', readPass: 'pw' });
    const keyring = createKeyring(cfg.keysDir);
    const pk = createPackager({ cfg, keyring });
    pk.start(stream);
    expect(pk.running(stream)).toBe(true);

    const pl = join(cfg.hlsDir, stream, 'index.m3u8');
    const text = await until(() => existsSync(pl) && (readFileSync(pl, 'utf8').match(/seg_\d+\.ts/g)?.length ?? 0) >= 2 && readFileSync(pl, 'utf8'));
    const keyLine = /#EXT-X-KEY:METHOD=AES-128,URI="key\/([a-f0-9]{32})"/.exec(text);
    expect(keyLine).not.toBeNull();

    const seq = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)![1]);
    const firstSeg = /(seg_\d+\.ts)/.exec(text)![1]!;
    const enc = readFileSync(join(cfg.hlsDir, stream, firstSeg));
    expect(enc[0] === 0x47 && enc[188] === 0x47).toBe(false); // not plaintext TS
    const key = keyring.get(stream, keyLine![1]!)!;
    const ivHex = /#EXT-X-KEY:[^\n]*IV=0x([0-9a-fA-F]{32})/.exec(text)?.[1];
    const iv = ivHex ? Buffer.from(ivHex, 'hex') : Buffer.alloc(16);
    if (!ivHex) iv.writeBigUInt64BE(BigInt(seq), 8); // HLS default IV = media sequence number
    const d = createDecipheriv('aes-128-cbc', key, iv);
    const plain = Buffer.concat([d.update(enc), d.final()]);
    expect(plain[0]).toBe(0x47); expect(plain[188]).toBe(0x47);

    const stopped = pk.stop(stream);
    expect(pk.stop(stream)).toBe(stopped);
    pk.start(stream);
    await stopped;
    expect(pk.running(stream)).toBe(false);
    expect(existsSync(join(cfg.hlsDir, stream))).toBe(false);
    expect(existsSync(join(cfg.keysDir, stream))).toBe(false);
  }, 40_000);
});

describe('packager args', () => {
  it('only repackages, and never puts creds outside the rtsp url', () => {
    const cfg = testConfig({ mtxRtsp: 'rtsp://mediamtx:8554', readUser: 'packager', readPass: 'p@ss/word' });
    const pk = createPackager({ cfg, keyring: createKeyring(cfg.keysDir) });
    const a = pk.args('abcdefghijkl');
    expect(a[a.indexOf('-c:v') + 1]).toBe('copy');
    expect(a).toContain('-an');
    expect(a[a.indexOf('-i') + 1]).toBe('rtsp://packager:p%40ss%2Fword@mediamtx:8554/live/abcdefghijkl');
    expect(a.join(' ')).toMatch(/delete_segments/);
    expect(a.join(' ')).toMatch(/periodic_rekey/);
    expect(() => pk.args('../etc')).toThrow();
  });

  it('never starts for a codec it would have to decode, and stops when a camera changes to one', async () => {
    const cfg = testConfig();
    const pk = createPackager({ cfg, keyring: createKeyring(cfg.keysDir), ffmpeg: '/bin/cat' });
    const a = 'aaaaaaaaaaaa', b = 'bbbbbbbbbbbb';
    await pk.reconcile([{ stream: a, codec: 'H264' }, { stream: b, codec: 'VP8' }]);
    expect(existsSync(join(cfg.hlsDir, a))).toBe(true);
    expect(existsSync(join(cfg.hlsDir, b))).toBe(false);
    await pk.reconcile([{ stream: a, codec: 'VP9' }]);
    expect(existsSync(join(cfg.hlsDir, a))).toBe(false);
    await pk.stopAll();
  });
});
