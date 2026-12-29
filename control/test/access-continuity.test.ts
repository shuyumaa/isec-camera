import { expect, it, vi } from 'vitest';
import { totpAt } from '../src/auth.js';
import { newToken } from '../src/tokens.js';
import { matchday } from './fake-isec.js';
import { login, ORIGIN, setup } from './helpers.js';

it('does not issue a session from credentials superseded while sign-in was queued', async () => {
  const { app, ctx, db, secret } = await setup();
  const admin = db.adminByUsername('sean')!, run = ctx.login.run;
  ctx.login.run = async fn => {
    const result = await run(fn);
    db.setPassword(admin.id, 'replacement');
    return result;
  };
  const { res } = await login(app, secret);
  expect(res.statusCode).toBe(401);
  expect(res.headers['set-cookie']).toBeUndefined();
  expect(db.totpStep(admin.id)).toBeUndefined();
  expect(db.raw.prepare('SELECT * FROM sessions').all()).toHaveLength(0);
});

it.each([1, 2])('abandons a password change after sign-out during hashing pass %i', async pass => {
  const m = await matchday(), admin = m.db.adminByUsername('sean')!, run = m.ctx.loginKnown.run;
  let count = 0;
  m.ctx.loginKnown.run = async fn => {
    const result = await run(fn);
    if (++count === pass) await m.admin('POST', '/logout');
    return result;
  };
  const code = totpAt(m.secret, Date.now() + 30_000);
  const res = await m.admin('POST', '/api/me/password', { password: 'correct horse battery', next: 'replacement pass', code });
  expect(res.statusCode).toBe(401);
  expect(m.db.adminById(admin.id)?.pwHash).toBe(admin.pwHash);
  expect(count).toBe(pass);
});

it('does not store a photo when the admin session expires during processing', async () => {
  const m = await matchday(), p = m.player('M1-A1');
  m.ctx.faces.engine.look = async () => {
    m.db.raw.prepare('UPDATE sessions SET expires_at=?').run(Date.now());
    return { faces: 1, size: 150, turn: 0 };
  };
  expect((await m.upload(p.id)).statusCode).toBe(401);
  expect(m.db.photo(p.id)).toBeUndefined();
  expect((await m.admin('POST', '/api/stations/1', { action: 'clear' })).statusCode).toBe(401);
  expect(m.db.station(1)?.match).toBe('m1');
});

it('allows just one concurrent station edit and excludes viewer, player and signed-out requests', async () => {
  const m = await matchday(), viewer = newToken(), revision = m.db.stationRevision(1);
  m.db.createViewer('PD', viewer.hash, 'M1', null);
  const url = '/api/stations/1', payload = { action: 'end', revision };
  for (const token of [viewer.token, await m.token('M1-A1')]) {
    const headers = { origin: ORIGIN, authorization: 'Bearer ' + token };
    expect((await m.app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(401);
  }
  const writes = await Promise.all([m.admin('POST', url, payload), m.admin('POST', url, payload)]);
  expect(writes.map(r => r.statusCode).sort()).toEqual([200, 409]);
  expect(m.db.stationRevision(1)).toBe(revision + 1);
  expect((await m.admin('POST', '/logout')).statusCode).toBe(303);
  expect((await m.admin('POST', url, { action: 'clear' })).statusCode).toBe(401);
  expect(m.db.station(1)?.stopped).toBe(true);
});

it('ends both held observer requests when the PD loses access', async () => {
  const m = await matchday(), t = newToken(), v = m.db.createViewer('PD', t.hash, 'M1', null);
  const wait = vi.spyOn(m.ctx.observer, 'wait');
  const pending = ['/api/observer?was=', '/api/observer/moments?after=1'].map(url =>
    m.app.inject({ url, headers: { authorization: 'Bearer ' + t.token } }).then(r => r.statusCode));
  await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(2));
  m.db.revokeViewer(v.id);
  m.ctx.observer.sweep();
  expect(await Promise.all(pending)).toEqual([403, 403]);
});

it('checks station scope before loading a photo and again after waiting for it', async () => {
  const m = await matchday(), t = newToken(), v = m.db.createViewer('PD', t.hash, 'M1', null);
  const other = m.db.createSeatPlayer({ seat: 'M2-A1', name: 'Other', team: 'B', ref: 'a1', tokenHash: newToken().hash, tokenEnc: 'x' });
  const read = vi.spyOn(m.ctx.isec, 'image').mockImplementation(async () => {
    m.db.revokeViewer(v.id);
    return Buffer.from([1, 2, 3]);
  });
  const photo = (stream: string) => m.app.inject({ url: '/api/grid/' + stream + '/photo', headers: { authorization: 'Bearer ' + t.token } });
  expect((await photo(other.stream)).statusCode).toBe(403);
  expect(read).not.toHaveBeenCalled();
  expect((await photo(m.player('M1-A1').stream)).statusCode).toBe(403);
  expect(read).toHaveBeenCalledTimes(1);
});

it('reads one station per lineup and limits repeated grid refreshes independently of other PD links', async () => {
  const m = await matchday(), t = newToken(), other = newToken();
  for (const v of [t, other]) m.db.createViewer('PD', v.hash, 'M1', null);
  const read = vi.spyOn(m.db, 'station'), all = vi.spyOn(m.db, 'stations');
  const grid = (token: string) => m.app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + token } });
  expect((await grid(t.token)).json().feeds).toHaveLength(12);
  expect(read.mock.calls.length + all.mock.calls.length).toBe(1);
  for (let i = 1; i < 1200; i++) expect(m.ctx.limit.grid.hit(t.hash, '')).toBe(true);
  expect((await grid(t.token)).statusCode).toBe(429);
  expect((await grid(other.token)).statusCode).toBe(200);
});

it('abandons manual sync when its only requester signs out before the feed comes back', async () => {
  const m = await matchday(), original = m.ctx.isec.sync;
  m.isec.state.feed.version = 'v2';
  m.isec.state.feed.matches[0].status = 'completed';
  m.ctx.isec.sync = async (...args) => {
    await m.admin('POST', '/logout');
    return original(...args);
  };
  const res = await m.admin('POST', '/api/matches/sync');
  expect(res.statusCode).toBe(401);
  expect(m.ctx.isec.feed.version).toBe('v1');
  expect(m.db.station(1)?.status).toBe('live');
  // A background refresh sharing the read still has authority to save.
  await Promise.all([original(() => false), original()]);
  expect(m.ctx.isec.feed.version).toBe('v2');
});
