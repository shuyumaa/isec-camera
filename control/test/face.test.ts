import { describe, it, expect } from 'vitest';
import { newToken } from '../src/tokens.js';
import { matchday, result } from './fake-isec.js';
import { FRAME } from '../src/face-math.js';

const device = () => newToken().token;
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
  it('sends an admin one picture when a player asks for one, and never uses face recognition for it', async () => {
    const m = await matchday(), token = await m.token('M1-A1'), d = device();
    expect((await m.ask(token, d)).json()).toEqual({ state: 'review' });
    const [c] = m.ctx.faces.pending();
    expect(c).toMatchObject({ note: 'asked', picture: true });
    expect(m.ctx.faces.picture(c!.id)!.length).toBe(54 + FRAME * FRAME * 3);
    expect(m.asked).toHaveLength(0);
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
    const { id } = (await m.post('/api/player/check/begin', { token, device: d })).json();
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
