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

describe('Direct only', () => {
  it('cannot be enabled over Hide IP and cannot be bypassed by a stale settings page', async () => {
    const m = await mk(), url = '/api/settings/addresses';
    const set = (payload: object) => m.admin('POST', url, payload);
    const state = async () => (await m.admin('GET', '/api/settings')).json();
    expect(await state()).toMatchObject({ directOnly: false, hideIps: false });
    expect((await set({ hide: true })).statusCode).toBe(200);
    expect((await set({ directOnly: true })).statusCode).toBe(409);
    expect((await set({ hide: false, directOnly: true })).statusCode).toBe(400);
    expect(await state()).toMatchObject({ directOnly: false, hideIps: true });
    await set({ hide: false });
    expect((await set({ directOnly: true })).statusCode).toBe(200);
    expect((await set({ hide: true })).statusCode).toBe(409);
    expect(await state()).toMatchObject({ directOnly: true, hideIps: false });
    expect((await set({ directOnly: false })).statusCode).toBe(200);
    expect(await state()).toMatchObject({ directOnly: false, hideIps: false });
  });
});

describe('names of removed players', () => {
  const DAY = 24 * 3600_000;
  it('stay unless an admin sets a time, and then go with everything that names them', async () => {
    const m = await mk(), url = '/api/settings/forget', now = Date.now();
    const kept = m.db.createPlayer('Kept', 'h1'), gone = m.db.createPlayer('Gone', 'h2', null, { ref: 'gone', team: null }), late = m.db.createPlayer('Late', 'h3');
    const old = m.db.createViewer('Old PD', 'v1', null, now - 100 * DAY), current = m.db.createViewer('PD', 'v2', null, null);
    for (const p of [kept, gone, late]) m.db.saveConsent({ player: p.id, name: p.name, ref: p.ref, match: '', who: 'self', to: 'face', wording: '1', at: now - 200 * DAY }, 'd');
    for (const [id, who] of [['s1', kept.id], ['s2', 'gone'], ['s3', late.id]] as const) m.db.setSteamPlayer(current.id, id, who);
    m.db.revokePlayer(gone.id); m.db.revokePlayer(late.id);
    m.db.raw.prepare('UPDATE players SET revoked_at=? WHERE id=?').run(now - 100 * DAY, gone.id);
    const names = () => [(m.db.raw.prepare('SELECT name FROM players ORDER BY name').all() as any[]).map(r => r.name), m.db.consents().map(c => c.name).sort(), ['s1', 's2', 's3'].filter(s => m.db.steamPlayer(current.id, s)),
      (m.db.raw.prepare('SELECT id FROM viewers').all() as any[]).map(r => r.id)];
    const all = names();
    m.ctx.history.sweep(now + 2 * 3600_000);
    expect(names()).toEqual(all);
    expect((await m.admin('GET', '/api/settings')).json().forget).toBe(0);
    expect((await m.post(url, { days: 90 })).statusCode).toBe(401);
    for (const days of [-1, 1, '90', null]) expect((await m.admin('POST', url, { days })).statusCode, String(days)).toBe(400);
    expect((await m.admin('POST', url, { days: 90 })).statusCode).toBe(200);
    expect((await m.admin('GET', '/api/settings')).json().forget).toBe(90);
    m.ctx.history.sweep(now + 4 * 3600_000);
    expect(names()).toEqual([['Kept', 'Late'], ['Kept', 'Late'], ['s1', 's3'], [current.id]]);
    expect(old.id).not.toBe(current.id);
    expect((await m.admin('GET', '/api/history')).json().entries[0].text).toBe('Set removed players to be deleted after 90 days');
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
  const signIn = (m: Awaited<ReturnType<typeof mk>>, username: string, password: string, totp: string) => m.app.inject({ method: 'POST', url: '/login', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ username, password, totp }).toString() });
  it('an admin changes their own password, which signs them out everywhere else', async () => {
    const m = await mk(), url = '/api/me/password', me = m.db.adminByUsername('sean')!, next = 'a much newer password';
    m.db.createSession('elsewhere', me.id, 'c', Date.now() + 1e6);
    const change = (over: object = {}) => m.admin('POST', url, { password: 'correct horse battery', next, code: m.code(), ...over });
    expect((await m.post(url, {})).statusCode).toBe(401);
    expect((await change({ next: 'short' })).statusCode).toBe(400);
    expect((await change({ password: 'wrong horse battery' })).json().error).toMatch(/current password/i);
    expect((await change({ code: '000000' })).json().error).toMatch(/code/i);
    expect(m.db.sessionByIdHash('elsewhere')).toBeDefined();
    expect((await change()).statusCode).toBe(200);   // a wrong password didn’t use up the code
    expect(m.db.sessionByIdHash('elsewhere')).toBeUndefined();
    expect((await m.admin('GET', '/api/settings')).statusCode).toBe(200);
    expect((await signIn(m, 'sean', 'correct horse battery', m.code(2))).statusCode).toBe(401);
    expect((await m.admin('GET', '/api/history')).json().entries[0]).toMatchObject({ who: 'sean', text: 'Changed their password' });
  });
  it('a lost authenticator is replaced with a link that sets both up again', async () => {
    const m = await mk(), secret = m.secret, other = m.db.createAdmin('pd-one', m.db.adminByUsername('sean')!.pwHash, secret), url = `/api/admins/${other.id}/reset`;
    m.db.createSession('old', other.id, 'c', Date.now() + 1e6);
    expect((await m.admin('POST', url, {})).statusCode).toBe(403);
    expect((await m.admin('POST', '/api/admins/nobody/reset', { code: m.code() })).statusCode).toBe(404);
    const token = (await m.admin('POST', url, { code: m.code() })).json().link.split('/join/#')[1];
    expect((await m.admin('GET', '/api/settings')).json()).toMatchObject({ admins: [{ username: 'pd-one' }, { username: 'sean' }], invites: [{ username: 'pd-one', again: true }] });
    expect(m.db.sessionByIdHash('old')).toBeDefined();   // nothing changes until it is used
    const open = (await m.post('/api/join/open', { token })).json();
    expect(open).toMatchObject({ username: 'pd-one', again: true });
    const at = Date.now();
    expect((await m.post('/api/join', { token, password: 'another long one', code: totpAt(open.secret, at) })).statusCode).toBe(200);
    expect(m.db.sessionByIdHash('old')).toBeUndefined();
    expect(m.db.listAdmins()).toHaveLength(2);
    expect(m.db.adminByUsername('pd-one')!.id).toBe(other.id);
    expect((await m.post('/api/join/open', { token })).statusCode).toBe(404);
    expect((await signIn(m, 'pd-one', 'correct horse battery', totpAt(secret, at + 30_000))).statusCode).toBe(401);
    expect((await signIn(m, 'pd-one', 'another long one', totpAt(open.secret, at + 30_000))).statusCode).toBe(303);
  });
  it('a removed admin can’t come back through such a link', async () => {
    const m = await mk(), other = m.db.createAdmin('pd-one', 'x', 'y');
    m.db.createInvite({ tokenHash: 'a', username: 'pd-one', totpEnc: 'x', invitedBy: 'sean', expiresAt: Date.now() + 1e6, admin: other.id });
    m.db.deleteAdmin(other.id);
    expect(m.db.listInvites()).toEqual([]);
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
