import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { totpAt } from '../src/auth.js';
import { ORIGIN, login, setup } from './helpers.js';

async function mk(ops?: string) {
  const m = await setup(ops ? { opsDir: ops } : {});
  const { cookie, csrf } = await login(m.app, m.secret);
  const admin = (method: 'GET' | 'POST', url: string, payload?: object) => m.app.inject({ method, url, headers: { cookie, 'x-csrf': csrf, origin: ORIGIN }, ...(payload ? { payload } : {}) });
  const post = (url: string, payload: object) => m.app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload });
  // Signing in used up one code; the one after it is accepted.
  const used = m.db.totpStep(m.db.adminByUsername('sean')!.id)!;
  const code = (after = 1) => totpAt(m.secret, (used + after) * 30_000);
  return { ...m, admin, post, code, cookie };
}

describe('hiding IP addresses', () => {
  it('is off at first, needs an admin, and reconnects open views when it changes', async () => {
    const m = await mk(), url = '/api/settings/addresses';
    const hidden = async () => (await m.admin('GET', '/api/settings')).json().hideIps;
    expect(await hidden()).toBe(false);
    expect((await m.post(url, { hide: true })).statusCode).toBe(401);
    expect((await m.admin('POST', url, { hide: 'yes' })).statusCode).toBe(400);
    const { stream, id } = m.db.createPlayer('a', 'h');
    m.ctx.direct.poll({ stream, player: id, tab: 't', start: true, have: [] });
    const view = m.ctx.direct.offer(stream, 'viewer', 'v=0').then(() => 0, e => e.code);
    expect((await m.admin('POST', url, { hide: true })).statusCode).toBe(200);
    expect(await view).toBe(403);
    expect(m.ctx.direct.online(stream)).toMatchObject({ views: 0 });
    expect(await hidden()).toBe(true);
    await m.admin('POST', url, { hide: false });
    expect(await hidden()).toBe(false);
  });
});

describe('admin accounts', () => {
  it('an invite lets someone choose their own password, once', async () => {
    const m = await mk();
    const { link } = (await m.admin('POST', '/api/admins', { username: 'pd-one', code: m.code() })).json();
    const token = link.split('/join/#')[1];
    const open = (await m.post('/api/join/open', { token })).json();
    expect(open.username).toBe('pd-one');
    const join = (over: object) => m.post('/api/join', { token, password: 'a long password', code: totpAt(open.secret, Date.now()), ...over });
    expect((await join({ password: 'short' })).statusCode).toBe(400);
    expect((await join({ code: '000000' })).statusCode).toBe(400);
    const at = Date.now();
    expect((await join({ code: totpAt(open.secret, at) })).statusCode).toBe(200);
    expect((await join({})).statusCode).toBe(404);
    const signIn = (code: string) => m.app.inject({ method: 'POST', url: '/login', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ username: 'pd-one', password: 'a long password', totp: code }).toString() });
    expect((await signIn(totpAt(open.secret, at))).statusCode).toBe(401);          // that code joined already
    expect((await signIn(totpAt(open.secret, at + 30_000))).statusCode).toBe(303);
  });
  it('needs a fresh code to add or remove, not just an open browser', async () => {
    const m = await mk();
    expect((await m.admin('POST', '/api/admins', { username: 'pd-one' })).statusCode).toBe(403);
    const used = m.code(0);
    expect((await m.admin('POST', '/api/admins', { username: 'pd-one', code: used })).statusCode).toBe(403);
    expect((await m.app.inject({ method: 'POST', url: '/api/admins', headers: { origin: ORIGIN }, payload: { username: 'x1', code: m.code() } })).statusCode).toBe(401);
    expect(m.db.listInvites()).toEqual([]);
  });
  it('removing an admin signs them out; you can’t remove yourself or the last one', async () => {
    const m = await mk(), other = m.db.createAdmin('pd-one', 'x', 'y'), me = m.db.adminByUsername('sean')!;
    m.db.createSession('h', other.id, 'c', Date.now() + 1e6);
    expect((await m.admin('POST', `/api/admins/${me.id}/remove`, { code: m.code() })).statusCode).toBe(400);
    expect((await m.admin('POST', `/api/admins/${other.id}/remove`, { code: m.code() })).statusCode).toBe(200);
    expect(m.db.sessionByIdHash('h')).toBeUndefined();
    expect(m.db.deleteAdmin(me.id)).toBe(false);
  });
  it('an admin removed while signing in stays out', async () => {
    const m = await mk(), secret = m.secret, pw = m.db.adminByUsername('sean')!.pwHash, other = m.db.createAdmin('pd-one', pw, secret);
    const run = m.ctx.login.run;
    m.ctx.login.run = async fn => { const ok = await run(fn); m.db.deleteAdmin(other.id); return ok; };
    const wait = m.app.inject({ method: 'POST', url: '/login', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ username: 'pd-one', password: 'correct horse battery', totp: totpAt(secret, Date.now()) }).toString() });
    const r = await wait;
    expect(r.statusCode).toBe(401);
    expect(r.headers['set-cookie']).toBeUndefined();
  });
  it('removing an admin cancels the invites they made, and only those', async () => {
    const m = await mk(), other = m.db.createAdmin('pd-one', 'x', 'y'), soon = Date.now() + 1e6;
    m.db.createInvite({ tokenHash: 'a', username: 'back-door', totpEnc: 'x', invitedBy: 'pd-one', expiresAt: soon });
    m.db.createInvite({ tokenHash: 'b', username: 'pd-two', totpEnc: 'x', invitedBy: 'sean', expiresAt: soon });
    m.db.deleteAdmin(other.id);
    expect(m.db.listInvites().map(i => i.username)).toEqual(['pd-two']);
  });
  it('stops guessing at codes', async () => {
    const m = await mk();
    for (let i = 0; i < 10; i++) await m.admin('POST', '/api/admins', { username: 'pd-one', code: '000000' });
    expect((await m.admin('POST', '/api/admins', { username: 'pd-one', code: m.code() })).json().error).toMatch(/15 minutes/);
  });
});

describe('the server panel', () => {
  it('leaves one known word for the host and reads what it reports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-')); mkdirSync(join(dir, 'request')); mkdirSync(join(dir, 'status'));
    const m = await mk(dir);
    expect((await m.admin('POST', '/api/server', { action: 'update; rm -rf /' })).statusCode).toBe(400);
    expect(readdirSync(join(dir, 'request'))).toEqual([]);
    expect((await m.admin('POST', '/api/server', { action: 'update' })).statusCode).toBe(200);
    expect(readFileSync(join(dir, 'request/action'), 'utf8')).toBe('update\n');
    expect((await m.admin('GET', '/api/settings')).json().server.installed).toBe(false);
    writeFileSync(join(dir, 'status/state'), `seen=${Math.floor(Date.now() / 1000)}\nauto=on\nversion=abc1234\nmessage=a=b\nbackup=1766700000\n`);
    writeFileSync(join(dir, 'status/changes'), 'One\nTwo\n');
    expect((await m.admin('GET', '/api/settings')).json().server).toMatchObject({ installed: true, alive: true, auto: true, version: 'abc1234', message: 'a=b', backup: 1766700000000, changes: ['One', 'Two'] });
  });
  it('says when the updater isn’t there', async () => {
    const m = await mk();
    expect((await m.admin('POST', '/api/server', { action: 'update' })).statusCode).toBe(503);
  });
  it('tells only the server itself whether now is a bad moment', async () => {
    const m = await mk(), ask = (remoteAddress: string) => m.app.inject({ url: '/healthz', remoteAddress });
    expect((await ask('127.0.0.1')).body).toBe('free');
    expect((await ask('203.0.113.9')).statusCode).toBe(404);
  });
  it('serves the new pages to admins only', async () => {
    const m = await mk();
    for (const url of ['/matches', '/settings', '/latency']) {
      expect((await m.admin('GET', url)).statusCode).toBe(200);
      expect((await m.app.inject({ url })).statusCode).toBe(303);
    }
    expect((await m.app.inject({ url: '/join/' })).statusCode).toBe(200);
  });
});
