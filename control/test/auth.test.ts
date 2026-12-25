import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, totpAt, verifyTotp, base32Decode, newDevice, deviceId, DEVICE_MS } from '../src/auth.js';
import { setup, login, ORIGIN } from './helpers.js';

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN };

describe('password + totp primitives', () => {
  it('scrypt hash verifies only the right password', async () => {
    const h = await hashPassword('pw-1');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('pw-1', h)).toBe(true);
    expect(await verifyPassword('pw-2', h)).toBe(false);
    expect(await verifyPassword('pw-1', 'garbage')).toBe(false);
  });
  it('TOTP matches RFC 6238 SHA1 vectors (6-digit truncation)', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(totpAt(secret, 59_000)).toBe('287082');
    expect(totpAt(secret, 1111111109_000)).toBe('081804');
  });
  it('verifyTotp allows ±1 step and rejects replay of the same step', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const used = new Map<string, number>();
    const now = 1111111109_000;
    expect(verifyTotp(secret, totpAt(secret, now - 30_000), now, used, 'a')).toBe(true);
    expect(verifyTotp(secret, totpAt(secret, now - 30_000), now, used, 'a')).toBe(false);
    expect(verifyTotp(secret, '000000', now, used, 'b')).toBe(false);
    expect(verifyTotp(secret, 'abc', now, used, 'b')).toBe(false);
  });
});

describe('admin login', () => {
  it('rejects wrong password with 401 and no cookie', async () => {
    const { app, secret } = await setup();
    const res = await app.inject({ method: 'POST', url: '/login', headers: FORM,
      payload: form({ username: 'sean', password: 'nope', totp: totpAt(secret, Date.now()) }) });
    expect(res.statusCode).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
  it('rejects correct password with wrong TOTP', async () => {
    const { app } = await setup();
    const res = await app.inject({ method: 'POST', url: '/login', headers: FORM,
      payload: form({ username: 'sean', password: 'correct horse battery', totp: '000000' }) });
    expect(res.statusCode).toBe(401);
  });
  it('rejects cross-origin login POST', async () => {
    const { app, secret } = await setup();
    const res = await app.inject({ method: 'POST', url: '/login', headers: { ...FORM, origin: 'https://evil.test' },
      payload: form({ username: 'sean', password: 'correct horse battery', totp: totpAt(secret, Date.now()) }) });
    expect(res.statusCode).toBe(403);
  });
  it('valid login sets a __Host- HttpOnly Secure SameSite=Strict cookie and grants the dashboard', async () => {
    const { app, secret } = await setup();
    const { res, cookie } = await login(app, secret);
    expect(res.statusCode).toBe(303);
    const sc = String(res.headers['set-cookie']);
    expect(sc).toMatch(/^__Host-isec=/);
    expect(sc).toMatch(/HttpOnly/); expect(sc).toMatch(/Secure/); expect(sc).toMatch(/SameSite=Strict/); expect(sc).toMatch(/Path=\//);
    const dash = await app.inject({ url: '/', headers: { cookie } });
    expect(dash.statusCode).toBe(200);
  });
  it('Referrer-Policy keeps same-origin Origin headers (no-referrer makes Chrome send Origin: null on form POST)', async () => {
    const { app } = await setup();
    expect((await app.inject({ url: '/login' })).headers['referrer-policy']).toBe('same-origin');
  });
  it('admin pages without a session redirect to /login; API returns 401', async () => {
    const { app } = await setup();
    for (const url of ['/matches', '/settings', '/latency']) expect((await app.inject({ url })).headers.location, url).toBe('/login');
    expect((await app.inject({ url: '/api/status' })).statusCode).toBe(401);
  });
  it('state-changing admin request without CSRF token is 403', async () => {
    const { app, secret } = await setup();
    const { cookie, csrf } = await login(app, secret);
    expect(csrf.length).toBeGreaterThan(20);
    const bad = await app.inject({ method: 'POST', url: '/api/players', headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' }, payload: { name: 'x' } });
    expect(bad.statusCode).toBe(403);
    const good = await app.inject({ method: 'POST', url: '/api/players', headers: { cookie, origin: ORIGIN, 'content-type': 'application/json', 'x-csrf': csrf }, payload: { name: 'x' } });
    expect(good.statusCode).toBe(201);
  });
  it('logout invalidates the session server-side', async () => {
    const { app, secret } = await setup();
    const { cookie, csrf } = await login(app, secret);
    await app.inject({ method: 'POST', url: '/logout', headers: { ...FORM, cookie }, payload: form({ csrf }) });
    expect((await app.inject({ url: '/api/status', headers: { cookie } })).statusCode).toBe(401);
  });
  it('rate-limits login to 5 attempts per minute per IP', async () => {
    const { app } = await setup();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await app.inject({ method: 'POST', url: '/login', remoteAddress: '10.9.9.9', headers: FORM, payload: form({ username: 'sean', password: 'x', totp: '1' }) });
      codes.push(r.statusCode);
    }
    expect(codes.slice(0, 5).every(c => c === 401)).toBe(true);
    expect(codes[5]).toBe(429);
  });
  it('strangers cannot keep out a browser that has signed in before: not from the same address, not by filling the queue', async () => {
    const { app, db, secret } = await setup();
    const { res } = await login(app, secret, '10.9.9.9');
    const set = (res.headers['set-cookie'] as string[]).find(c => c.startsWith('__Host-isec-device='))!;
    expect(set).toMatch(/HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
    const device = set.split(';')[0]!, id = db.adminByUsername('sean')!.id;
    const attempt = (cookie: string, password: string) => {
      db.setTotpStep(id, 0);
      return app.inject({ method: 'POST', url: '/login', remoteAddress: '10.9.9.9', headers: { ...FORM, cookie }, payload: form({ username: 'sean', password, totp: totpAt(secret, Date.now()) }) }).then(r => r.statusCode);
    };
    for (let i = 0; i < 6; i++) await attempt('', 'x');
    expect(await attempt('', 'correct horse battery')).toBe(429);
    const free: (() => void)[] = [];
    for (let i = 0; i < 20; i++) app.ctx.login.run(() => new Promise<void>(r => free.push(r)));   // strangers fill the queue
    expect(await attempt(device, 'correct horse battery')).toBe(303);
    const flip = device.slice(0, -1) + (device.endsWith('A') ? 'B' : 'A');
    for (const forged of [flip, device.replace(/=\d+/, '=9999999999999'), '__Host-isec-device=x']) expect(await attempt(forged, 'correct horse battery')).toBe(429);
    for (let i = 0; i < 5; i++) expect(await attempt(device, 'x')).not.toBe(303);
    expect(await attempt(device, 'correct horse battery')).toBe(429);   // the device has a limit of its own
    free.forEach(f => f());
  }, 20_000);
  it('a device cookie counts only for its own admin, and only until it expires', () => {
    const now = Date.now(), cookie = newDevice('k', 'a1', now);
    expect(deviceId('k', cookie, 'a1', now)).toBeTruthy();
    expect(deviceId('k', cookie, 'a2', now)).toBeUndefined();
    expect(deviceId('other', cookie, 'a1', now)).toBeUndefined();
    expect(deviceId('k', cookie, 'a1', now + DEVICE_MS)).toBeUndefined();
    for (const bad of [undefined, '', '.', '..', cookie + 'x']) expect(deviceId('k', bad, 'a1', now)).toBeUndefined();
  });
});

describe('PD access token retrieval', () => {
  it('admin can fetch a PD token later (stored encrypted at rest, never in plaintext)', async () => {
    const { app, secret, db } = await setup();
    const { cookie, csrf } = await login(app, secret);
    const h = { cookie, origin: ORIGIN, 'content-type': 'application/json', 'x-csrf': csrf };
    const made = (await app.inject({ method: 'POST', url: '/api/viewers', headers: h, payload: { name: 'PD' } })).json();
    const raw = JSON.stringify(db.raw.prepare('SELECT * FROM viewers').all());
    expect(raw).not.toContain(made.token);
    const got = await app.inject({ url: `/api/viewers/${made.viewer.id}/token`, headers: { cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.json()).toEqual({ token: made.token, base: made.base });
    expect(got.headers['cache-control']).toBe('no-store');
    expect((await app.inject({ url: `/api/viewers/${made.viewer.id}/token` })).statusCode).toBe(401);
  });
  it('signs in whichever way the username is capitalised, and shows it with a capital', async () => {
    const { app, secret, db } = await setup();
    const r = await app.inject({ method: 'POST', url: '/login', headers: FORM, payload: form({ username: 'Sean', password: 'correct horse battery', totp: totpAt(secret, Date.now()) }) });
    expect(r.statusCode).toBe(303);
    const page = await app.inject({ url: '/', headers: { cookie: String(r.headers['set-cookie']).split(';')[0]! } });
    expect(page.body).toContain('<span>Sean</span>');
    db.createAdmin('SEAN', 'x', 'y');   // two that differ only in case, from before: each still gets their own
    expect([db.adminByUsername('sean')!.username, db.adminByUsername('SEAN')!.username]).toEqual(['sean', 'SEAN']);
  });
});
