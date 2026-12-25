import { describe, it, expect } from 'vitest';
import { makeCtx } from '../src/app.js';
import { openDb } from '../src/db.js';
import { newToken } from '../src/tokens.js';
import { totpAt } from '../src/auth.js';
import { ipKey, createGate, createLimiter, createSplitLimiter } from '../src/ratelimit.js';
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

  it('floods of unknown callers cannot use up the room kept for real players', () => {
    const l = createSplitLimiter(5, 60_000, 10);
    for (let i = 0; i < 50; i++) l.hit(undefined, `10.0.0.${i}`);
    expect(l.hit(undefined, '10.0.1.1')).toBe(false);
    expect(l.hit('player', '10.0.1.1')).toBe(true);
  });

  it('a full limiter looks for expired entries at most once a second', () => {
    const l = createLimiter(5, 1000, 2);
    l.hit('a', 0); l.hit('b', 500);
    expect(l.hit('c', 900)).toBe(false);          // looked, found nothing
    expect(l.hit('c', 1100)).toBe(false);         // 'a' has expired, but the next look is not due
    expect(l.hit('c', 1900)).toBe(true);
    expect(l.hit('b', 1901)).toBe(true);
  });
});
