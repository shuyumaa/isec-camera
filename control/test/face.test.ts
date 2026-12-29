import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { newToken } from '../src/tokens.js';
import { matchday, result } from './fake-isec.js';
import { cropAround, FRAME, retake } from '../src/face-math.js';
import { netKey } from '../src/ratelimit.js';

const device = () => newToken().token;
it('expires consent, pending decisions and passes with their reference photo or age prompt', async () => {
  const m = await matchday([result(.9)]), token = await m.token('M1-A1'), d = device();
  const feed = m.isec.state.feed, person = feed.teams[0].players[0];
  const refresh = async () => { feed.version += 'x'; await m.ctx.isec.sync(); };
  const { id } = (await m.post('/api/player/check/begin', { token, device: d, consent: m.consent(token) })).json();
  person.under14 = true;
  await refresh();
  expect((await m.shoot(token, d, id)).statusCode).not.toBe(200);
  expect(m.asked).toHaveLength(0);
  await m.ask(token, d);
  const check = m.ctx.faces.pending()[0]!;
  person.photo = feed.teams[0].players[2].photo;
  await refresh();
  expect(m.ctx.faces.pending()).toHaveLength(0);
  expect(m.ctx.faces.decide(check.id, 'approve')).toBe(false);
  expect((await m.check(token, d)).json().state).toBe('passed');
  person.photoByTeam = true;
  await refresh();
  expect((await status(m, token, d)).state).toBe('needed');
});

const status = async (m: Awaited<ReturnType<typeof matchday>>, token: string, d: string) => (await m.post('/api/player/session', { token, device: d })).json().check;

describe('checking that it’s the player', () => {
  it('keeps an unchecked device off air without disturbing the one that is live', async () => {
    const m = await matchday([result(.7)]), token = await m.token('M1-A1'), own = device();
    expect((await m.poll(token, own)).statusCode).toBe(403);
    expect((await m.check(token, own)).json()).toEqual({ state: 'passed' });
    expect((await m.poll(token, own)).statusCode).toBe(200);
    expect((await m.poll(token, device(), { tab: 'thief' })).statusCode).toBe(403);
    expect((await m.poll(token, undefined, { tab: 'thief' })).statusCode).toBe(403);
    expect((await m.poll(token, own, { start: false, have: ['x'] })).statusCode).toBe(200);   // still theirs
  });
  it('gives three tries across all browsers, then waits for an admin', async () => {
    const m = await matchday([result(.1), result(.2), result(.1)]), token = await m.token('M1-A1'), d = device(), other = device();
    expect((await m.check(token, d)).json()).toEqual({ state: 'needed', left: 2 });
    expect((await m.check(token, other)).json()).toEqual({ state: 'needed', left: 1 });
    expect((await m.check(token, d)).json()).toEqual({ state: 'review' });
    expect((await status(m, token, device())).left).toBe(0);
    const [c] = (await m.admin('GET', '/api/status')).json().checks;
    expect(c).toMatchObject({ note: 'tries', picture: true });
    const bmp = await m.admin('GET', `/api/checks/${c.id}/picture`);
    expect(bmp.headers['content-type']).toBe('image/bmp');
    expect(bmp.rawPayload.length).toBe(54 + FRAME * FRAME * 3);
    await m.admin('POST', `/api/checks/${c.id}`, { action: 'approve' });
    expect((await m.poll(token, d)).statusCode).toBe(200);
    expect((await m.admin('GET', `/api/checks/${c.id}/picture`)).statusCode).toBe(404);   // gone once decided
  });
  it('asking for an admin from more browsers doesn’t give the tries back', async () => {
    const m = await matchday([result(.1), result(.1), result(.1), result(.9)]), token = await m.token('M1-A1');
    for (let i = 0; i < 3; i++) await m.check(token, device());
    for (let i = 0; i < 6; i++) await m.ask(token, device());
    expect((await status(m, token, device())).left).toBe(0);
    expect((await m.check(token, device())).json()).toEqual({ state: 'review' });
    expect(m.asked).toHaveLength(3);
  });
  it('leaves it to an admin when the team chose the photo itself, or ISEC doesn’t say who did', async () => {
    for (const photoByTeam of [true, undefined]) {
      const m = await matchday([result(.9)]);
      m.isec.state.feed.teams[0].players[0].photoByTeam = photoByTeam; m.isec.state.feed.version = 'v2';
      await m.ctx.isec.sync();
      expect((await m.check(await m.token('M1-A1'), device())).json()).toEqual({ state: 'review' });
      expect(m.ctx.faces.pending()[0]).toMatchObject({ note: 'teamphoto', picture: true });
      expect(m.asked).toHaveLength(0);
    }
  });
  it('doesn’t count a poor picture as a try', async () => {
    const none = { faces: 0, size: 0, turn: 0 };
    const m = await matchday([result(0, { front: none }), result(.9, { side: { faces: 1, size: 150, turn: 0 } }), result(.9, { front: { faces: 2, size: 150, turn: 0 } }), result(.9, { front: { faces: 1, size: 20, turn: 0 } })]);
    const token = await m.token('M1-A1'), d = device();
    for (const retake of ['noface', 'turn', 'many', 'small']) expect((await m.check(token, d)).json()).toEqual({ state: 'needed', left: 3, retake });
  });
  it('refuses a side view that is someone else', async () => {
    const m = await matchday([result(.7, { same: .1 })]);
    expect((await m.check(await m.token('M1-A1'), device())).json()).toEqual({ state: 'needed', left: 2 });
  });
  it('hands over to an admin when it can’t decide: no photo, a failure, too busy, or manual mode', async () => {
    const note = async (m: Awaited<ReturnType<typeof matchday>>, seat = 'M1-A1') => { expect((await m.check(await m.token(seat), device())).json()).toEqual({ state: 'review' }); return m.ctx.faces.pending()[0]!.note; };
    expect(await note(await matchday(), 'M1-A2')).toBe('nophoto');
    expect(await note(await matchday([new Error('boom')]))).toBe('engine');
    expect(await note(await matchday([], true))).toBe('busy');
    const m = await matchday(); await m.admin('POST', '/api/settings/face', { mode: 'manual' });
    expect(await note(m)).toBe('manual');
    expect(m.asked).toHaveLength(0);
  });
  it('sends an admin both pictures when a player asks for one, and never uses face recognition for it', async () => {
    const m = await matchday(), token = await m.token('M1-A1'), d = device();
    expect((await m.ask(token, d)).json()).toEqual({ state: 'review' });
    const [c] = m.ctx.faces.pending();
    expect(c).toMatchObject({ note: 'asked', picture: true });
    expect(['left', 'right']).toContain(c!.side);
    for (const url of ['picture', 'picture/turned']) expect((await m.admin('GET', `/api/checks/${c!.id}/${url}`)).rawPayload.length).toBe(54 + FRAME * FRAME * 3);
    expect((await m.app.inject({ url: `/api/checks/${c!.id}/picture/turned` })).statusCode).toBe(401);
    expect(m.asked).toHaveLength(0);
    expect((await m.check(token, device(), Buffer.alloc(FRAME * FRAME * 3), { 'x-ask': '1' })).statusCode).toBe(409);   // one picture can't show that they moved
    expect((await m.post('/api/player/check/ask', { token, device: device() })).statusCode).toBe(404);   // no way to ask without one
  });
  it('takes a new picture when the old one is gone, after a restart or two hours, and keeps the tries used', async () => {
    const m = await matchday([result(.1)]), token = await m.token('M1-A1'), d = device();
    await m.check(token, d); await m.ask(token, d);
    expect((await status(m, token, d)).state).toBe('review');
    m.ctx.faces.sweep(Date.now() + 3 * 3600_000);
    expect(m.ctx.faces.pending()).toEqual([]);
    expect(await status(m, token, d)).toMatchObject({ state: 'needed', left: 2 });
    expect(m.ctx.faces.summary(m.player('M1-A1'))).toBe('needed');
    await m.ask(token, d);
    expect(m.ctx.faces.pending()).toHaveLength(1);
  });
  it('a refusal takes the camera off air and leaves no tries for another browser; more tries undo it', async () => {
    const m = await matchday([result(.9)]), token = await m.token('M1-A1'), d = device();
    await m.ask(token, d);
    await m.admin('POST', `/api/checks/${m.ctx.faces.pending()[0]!.id}`, { action: 'refuse' });
    expect((await status(m, token, d)).state).toBe('refused');
    expect((await status(m, token, device())).left).toBe(0);
    await m.admin('POST', `/api/checks/${m.db.checks()[0]!.id}`, { action: 'retry' });
    expect(await status(m, token, d)).toMatchObject({ state: 'needed', left: 3 });
  });
  it('an admin’s go-ahead goes to the first device that uses it', async () => {
    const m = await matchday(), token = await m.token('M1-A1'), d = device();
    await m.admin('POST', `/api/players/${m.player('M1-A1').id}/allow`);
    expect((await m.poll(token, d)).statusCode).toBe(200);
    expect((await m.poll(token, device(), { tab: 't2' })).statusCode).toBe(403);
  });
  it('an admin can take a pass back, which stops the camera until the next one', async () => {
    const m = await matchday(), token = await m.token('M1-A1'), d = device(), p = m.player('M1-A1');
    await m.admin('POST', `/api/players/${p.id}/allow`);
    expect((await m.poll(token, d)).statusCode).toBe(200);
    expect((await m.post(`/api/players/${p.id}/recheck`, {})).statusCode).toBe(401);
    expect((await m.admin('POST', `/api/players/${p.id}/recheck`)).statusCode).toBe(200);
    expect(m.ctx.direct.online(p.stream)).toBeFalsy();
    expect((await m.poll(token, d)).statusCode).toBe(403);
    expect(await status(m, token, d)).toMatchObject({ state: 'needed', left: 3 });
  });
  it('uses each request to turn once, and takes only two whole pictures', async () => {
    const m = await matchday([result(.1), result(.9)]), token = await m.token('M1-A1'), d = device();
    expect((await m.check(token, d, Buffer.alloc(10))).statusCode).toBe(409);
    expect((await m.check(token, d, Buffer.alloc(2 * FRAME * FRAME * 3 + 1))).statusCode).toBe(413);
    const { id } = (await m.post('/api/player/check/begin', { token, device: d, consent: m.consent(token) })).json();
    const send = () => m.app.inject({ method: 'POST', url: '/api/player/check', headers: { origin: 'https://cam.example.test', 'content-type': 'application/octet-stream', authorization: `Bearer ${token}`, 'x-device': d, 'x-check': id }, payload: Buffer.alloc(2 * FRAME * FRAME * 3) });
    expect((await send()).statusCode).toBe(200);
    expect((await send()).statusCode).toBe(409);
  });
  it('starts again for the next match and after the link is replaced', async () => {
    const m = await matchday([result(.9)]), token = await m.token('M1-A1'), d = device(), p = m.player('M1-A1');
    await m.check(token, d);
    m.db.saveStation({ ...m.db.station(1)!, match: 'm2' });
    expect((await status(m, token, d)).state).toBe('needed');
    m.db.saveStation({ ...m.db.station(1)!, match: 'm1' });
    expect((await status(m, token, d)).state).toBe('passed');
    await m.admin('POST', `/api/players/${p.id}/rotate`);
    expect(m.db.checks(p.id)).toEqual([]);
  });
  it('leaves players added by hand alone, and off means off', async () => {
    const m = await matchday();
    const made = (await m.admin('POST', '/api/players', { name: 'Guest' })).json();
    expect((await m.poll(made.link.split('#')[1])).statusCode).toBe(200);
    await m.admin('POST', '/api/settings/face', { mode: 'off' });
    expect((await m.poll(await m.token('M1-A1'))).statusCode).toBe(200);
  });
  it('shows pictures and photos to admins only', async () => {
    const m = await matchday(), p = m.player('M1-A1');
    expect((await m.admin('GET', `/api/players/${p.id}/photo`)).statusCode).toBe(200);
    for (const url of [`/api/players/${p.id}/photo`, `/api/checks/${p.id}/picture`, '/api/isec-logo']) expect((await m.app.inject({ url })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url: `/api/checks/${p.id}`, headers: { cookie: m.cookie, origin: 'https://cam.example.test' }, payload: { action: 'approve' } })).statusCode).toBe(403);   // no CSRF token
  });
});

describe('making sure someone is really there', () => {
  it('hands what looks like a photo or a screen to an admin, however well it matches', async () => {
    const m = await matchday([result(.9, { live: .2 }), result(.9)]), token = await m.token('M1-A1'), d = device();
    expect((await m.check(token, d)).json()).toEqual({ state: 'review' });
    expect(m.ctx.faces.pending()[0]).toMatchObject({ note: 'live', picture: true });
    expect((await m.poll(token, d)).statusCode).toBe(403);
    expect((await m.check(token, d)).json()).toEqual({ state: 'review' });   // no second go at fooling it
    expect((await status(m, token, device())).left).toBe(0);
    expect((await m.check(token, device())).json()).toEqual({ state: 'review' });   // not in another browser either
    expect(m.asked).toHaveLength(1);
  });
  it('turning the other way costs a try, so a recording can’t wait for its turn', async () => {
    const wrong = () => result(.9, { side: { faces: 1, size: 150, turn: -.8 } });
    const m = await matchday([wrong(), wrong(), wrong()]), token = await m.token('M1-A1'), d = device();
    expect((await m.check(token, d)).json()).toEqual({ state: 'needed', left: 2, retake: 'way' });
    expect((await m.check(token, d)).json()).toEqual({ state: 'needed', left: 1, retake: 'way' });
    expect((await m.check(token, d)).json()).toEqual({ state: 'review' });
  });
  it('judges a pose', () => {
    const f = (turn = 0, faces = 1, size = 150) => ({ faces, size, turn });
    expect(retake(f(), f(.8), 'left')).toBeUndefined();
    expect(retake(f(), f(-.8), 'right')).toBeUndefined();
    expect(retake(f(), f(-.8), 'left')).toBe('way');
    expect(retake(f(), f(.1), 'left')).toBe('turn');
    expect(retake(f(.6), f(.8), 'left')).toBe('front');
    expect(retake(f(0, 0), f(.8), 'left')).toBe('noface');
    expect(retake(f(), f(.8, 2), 'left')).toBe('many');
    expect(retake(f(0, 1, 20), f(.8), 'left')).toBe('small');
  });
  it('cuts out the face with room around it, in blue, green, red order, and stays inside the picture', () => {
    const n = 100, rgb = new Uint8Array(n * n * 3);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) rgb.set([x, y, 200], (y * n + x) * 3);
    const cut = (x: number, y: number, w: number) => cropAround(rgb, n, { score: 1, x, y, w, h: w, points: [] });
    const c = cut(40, 40, 20), px = 80 * 80, mid = 40 * 80 + 40;
    expect(c.length).toBe(3 * px);
    expect(c[mid]).toBe(200);
    expect(c[px + mid]).toBeCloseTo(50, -.5); expect(c[2 * px + mid]).toBeCloseTo(50, -.5);
    expect(c[2 * px]).toBeCloseTo(23, -.5);   // 2.7 times as wide as the face
    for (const corner of [cut(0, 0, 60), cut(70, 70, 60), cut(-30, -30, 200)]) for (const v of corner) if (!(v >= 0 && v <= 200)) throw new Error(`outside: ${v}`);
  });
});

describe('staying on the device that was checked', () => {
  it('turns away every other device until an admin asks for a new check', async () => {
    const m = await matchday([result(.9), result(.9), result(.9)]), token = await m.token('M1-A1'), own = device(), other = device(), p = m.player('M1-A1');
    await m.check(token, own);
    expect((await status(m, token, other)).state).toBe('taken');
    expect((await m.check(token, other)).json()).toEqual({ state: 'taken' });   // even with the right face
    expect((await m.ask(token, other)).json()).toEqual({ state: 'taken' });
    expect(m.asked).toHaveLength(1);
    expect(m.ctx.faces.pending()).toEqual([]);
    expect((await m.poll(token, other, { tab: 't2' })).statusCode).toBe(403);
    expect((await m.poll(token, own)).statusCode).toBe(200);
    await m.admin('POST', `/api/players/${p.id}/recheck`);
    expect((await m.check(token, other)).json()).toEqual({ state: 'passed' });
    expect((await status(m, token, own)).state).toBe('taken');
  });
  it('a pass ends what other devices had going, and so does an admin’s go-ahead', async () => {
    const m = await matchday([result(.9)]), token = await m.token('M1-A1'), own = device(), other = device();
    await m.ask(token, other);
    await m.check(token, own);
    expect(m.ctx.faces.pending()).toEqual([]);
    expect((await status(m, token, other)).state).toBe('taken');
    const n = await matchday(), t = await n.token('M1-A1'), a = device(), b = device();
    await n.ask(t, a); await n.ask(t, b);
    const mine = n.db.checks().find(c => n.ctx.faces.pending().some(x => x.id === c.id))!;
    await n.admin('POST', `/api/checks/${mine.id}`, { action: 'approve' });
    expect([(await status(n, t, a)).state, (await status(n, t, b)).state].sort()).toEqual(['passed', 'taken']);
  });
  it('an admin’s go-ahead reaches a device that was already waiting', async () => {
    const m = await matchday(), token = await m.token('M1-A1'), d = device();
    await m.ask(token, d);
    await m.admin('POST', `/api/players/${m.player('M1-A1').id}/allow`);
    expect((await status(m, token, d)).state).toBe('passed');
    expect(m.ctx.faces.pending()).toEqual([]);
  });
  it('asks again on another network, still only on that device', async () => {
    const m = await matchday([result(.9), result(.9)]), token = await m.token('M1-A1'), own = device();
    await m.check(token, own);
    m.at.ip = '203.0.113.99';   // same provider pool
    expect((await status(m, token, own)).state).toBe('passed');
    m.at.ip = '198.51.100.4';
    expect((await status(m, token, own)).state).toBe('needed');
    expect((await status(m, token, device())).state).toBe('taken');
    expect((await m.poll(token, own)).statusCode).toBe(403);
    expect((await m.poll(token, own, { start: false, have: [] })).statusCode).toBe(403);   // claiming to be on air already changes nothing
    expect((await m.check(token, own)).json()).toEqual({ state: 'passed' });
    expect((await m.poll(token, own)).statusCode).toBe(200);
  });
  it('keeps a camera on air when its phone changes network, until it goes live again', async () => {
    const m = await matchday([result(.9)]), token = await m.token('M1-A1'), own = device();
    await m.check(token, own);
    expect((await m.poll(token, own)).statusCode).toBe(200);
    m.at.ip = '198.51.100.4';
    expect((await m.poll(token, own, { start: false, have: ['x'] })).statusCode).toBe(200);
    expect((await m.poll(token, own, { tab: 't2', start: false, have: ['x'] })).statusCode).toBe(403);
    expect((await m.poll(token, own)).statusCode).toBe(403);
  });
  it('stores no address, only a keyed mark of the network', async () => {
    const m = await matchday([result(.9)]), token = await m.token('M1-A1');
    await m.check(token, device());
    const row = JSON.stringify(m.db.checks());
    expect(row).not.toContain('203.0.113');
    expect(m.db.checks()[0]!.net).toMatch(/^[\w-]{22}$/);
    expect(netKey('203.0.113.7')).toBe(netKey('::ffff:203.0.113.200'));
    expect(netKey('203.0.113.7')).not.toBe(netKey('203.0.114.7'));
    expect(netKey('2001:db8:1:2::3')).toBe(netKey('2001:db8:1:9::3'));
    expect(netKey('2001:db8:1::3')).not.toBe(netKey('2001:db8:2::3'));
  });
});

it('keeps a pass from before networks were noted, on any network', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cam-')), file = join(dir, 'old.db'), now = Date.now();
  openDb(file).raw.close();
  const old = new DatabaseSync(file);
  old.exec('ALTER TABLE checks DROP COLUMN net');
  old.prepare("INSERT INTO checks (id,player_id,device,match_id,state,at) VALUES ('c','p','d','m','passed',?)").run(now);
  old.close();
  const db = openDb(file);
  expect(db.check('p', 'd')).toMatchObject({ state: 'passed', net: null, at: now });
  db.raw.close(); rmSync(dir, { recursive: true });
});
