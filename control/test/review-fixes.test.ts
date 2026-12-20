import { describe, it, expect } from 'vitest';
import { buildInternal } from '../src/internal.js';
import { makeCtx } from '../src/app.js';
import { openDb } from '../src/db.js';
import { newToken } from '../src/tokens.js';
import { totpAt } from '../src/auth.js';
import { ipKey, createGate } from '../src/ratelimit.js';
import { createPackager } from '../src/packager.js';
import { pollOnce } from '../src/live.js';
import { setup, testConfig, ORIGIN } from './helpers.js';

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

describe('security review fixes', () => {
  it('#1 stats from many players behind one NAT IP never lock out the session endpoint', async () => {
    const { app, db } = await setup();
    const toks = [0, 1, 2].map(i => { const t = newToken(); db.createPlayer('p' + i, t.hash); return t.token; });
    for (let n = 0; n < 15; n++) for (const token of toks) {
      const r = await app.inject({ method: 'POST', url: '/api/player/stats', remoteAddress: '9.9.9.9', headers: { origin: ORIGIN }, payload: { token, width: 1920, height: 1080, fps: 30 } });
      expect(r.statusCode).toBe(204);
    }
    const s = await app.inject({ method: 'POST', url: '/api/player/session', remoteAddress: '9.9.9.9', headers: { origin: ORIGIN }, payload: { token: toks[0] } });
    expect(s.statusCode).toBe(200);
  });

  it('#2 junk WHIP attempts from a shared IP do not block a valid player token', async () => {
    const db = openDb(':memory:'); const ctx = makeCtx(db, testConfig()); const app = await buildInternal(ctx);
    const t = newToken(); const p = db.createPlayer('a', t.hash);
    const auth = (token: string) => app.inject({ method: 'POST', url: '/internal/mtx-auth', payload: { ip: '5.5.5.5', action: 'publish', path: `live/${p.stream}`, protocol: 'webrtc', token } });
    for (let i = 0; i < 30; i++) await auth(newToken().token);
    expect((await auth(t.token)).statusCode).toBe(200);
  });

  it('#3/#6 IPv6 clients are limited per /64 and IPv4 per address', () => {
    expect(ipKey('2001:db8:1:2:aaaa::1')).toBe(ipKey('2001:db8:1:2:ffff::9'));
    expect(ipKey('2001:db8:1:3::1')).not.toBe(ipKey('2001:db8:1:2::1'));
    expect(ipKey('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(ipKey('1.2.3.4')).toBe('1.2.3.4');
  });

  it('#6 login gate caps concurrent password hashing and sheds load past the queue', async () => {
    const g = createGate(2, 1);
    let release!: () => void; const hold = new Promise<void>(r => (release = r));
    const a = g.run(() => hold), b = g.run(() => hold), c = g.run(async () => 'queued');
    await expect(g.run(async () => 'x')).rejects.toThrow('busy');
    release(); await a; await b;
    expect(await c).toBe('queued');
  });

  it('#5 the per-username lock counts only failures and never blocks the right password + code', async () => {
    const { app, secret } = await setup();
    const tryLogin = (ip: string, password: string, totp = '000000') => app.inject({ method: 'POST', url: '/login', remoteAddress: ip,
      headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: form({ username: 'sean', password, totp }) });
    for (let i = 0; i < 12; i++) await tryLogin(`10.1.${i}.1`, 'wrong password!!');
    const ok = await tryLogin('10.2.0.1', 'correct horse battery', totpAt(secret, Date.now()));
    expect(ok.statusCode).toBe(303);
  }, 30_000);

  it('#11 a used TOTP step stays used across a restart (persisted per admin)', async () => {
    const db = openDb(':memory:');
    const a = makeCtx(db, testConfig()), b = makeCtx(db, testConfig());
    const adm = db.createAdmin('sean', 'x', 'y');
    a.totpUsed.set(adm.id, 123);
    expect(b.totpUsed.get(adm.id)).toBe(123);
  });

  it('#4 HLS numbering survives packager restarts and the libx264 fallback is capped at 1080p', () => {
    const pk = createPackager({ cfg: testConfig(), keyring: { keyInfoPath: () => '/k', rotate() {}, get: () => undefined, remove() {} } as any });
    const a = pk.args('abcdefghijkl', 'H264');
    expect(a.join(' ')).toMatch(/-hls_start_number_source epoch/);
    expect(a[a.indexOf('-hls_flags') + 1]).toMatch(/discont_start/);
    const v = pk.args('abcdefghijkl', 'VP9').join(' ');
    expect(v).toMatch(/scale=-2:'min\(1080,ih\)'/);
  });

  it('#7/#8 the poller kicks revoked, rotated-after-start and over-bitrate publishers', async () => {
    const db = openDb(':memory:'); const ctx = makeCtx(db, testConfig());
    const ok = db.createPlayer('ok', newToken().hash);
    const rotated = db.createPlayer('rot', newToken().hash);
    const hog = db.createPlayer('hog', newToken().hash);
    const kicked: string[] = [];
    let bytes = 0;
    const mtx = {
      livePaths: async () => [ok, rotated, hog].map(p => ({ stream: p.stream, since: 1000, bytesReceived: p === hog ? bytes : 0, codec: 'H264' })),
      kick: async (s: string) => { kicked.push(s); return true; },
    };
    const pk = { reconcile: async () => {}, running: () => true, playlistFresh: () => true, dirBytes: () => 0 };
    await pollOnce(ctx, mtx as any, pk as any, 2000);
    db.rotatePlayerToken(rotated.id, newToken().hash);         // rotated after the session began
    bytes = 10_000_000;                                        // 80 Mbit in one second
    await pollOnce(ctx, mtx as any, pk as any, 3000);
    bytes = 20_000_000;
    await pollOnce(ctx, mtx as any, pk as any, 4000);
    expect(kicked).toContain(rotated.stream);
    expect(kicked).toContain(hog.stream);
    expect(kicked).not.toContain(ok.stream);
  });

  it('#7 the poller kicks a stream whose HLS output grows past the cap (no keyframes)', async () => {
    const db = openDb(':memory:'); const ctx = makeCtx(db, testConfig());
    const p = db.createPlayer('p', newToken().hash);
    const kicked: string[] = [];
    const mtx = { livePaths: async () => [{ stream: p.stream, since: 1000, bytesReceived: 0, codec: 'H264' }], kick: async (s: string) => { kicked.push(s); return true; } };
    await pollOnce(ctx, mtx as any, { reconcile: async () => {}, running: () => true, playlistFresh: () => true, dirBytes: () => 400 * 1024 * 1024 } as any, 2000);
    expect(kicked).toEqual([p.stream]);
  });
});
