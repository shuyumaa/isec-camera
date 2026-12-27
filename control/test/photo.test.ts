import { describe, it, expect } from 'vitest';
import { newToken } from '../src/tokens.js';
import { matchday, result } from './fake-isec.js';
import { PHOTO_BYTES } from '../src/face-math.js';

type Day = Awaited<ReturnType<typeof matchday>>;
const device = () => newToken().token;
const add = async (m: Day, body: object = { name: 'Guest' }) => { const r = (await m.admin('POST', '/api/players', body)).json(); return { id: r.player.id as string, token: r.link.split('#')[1] as string, player: r.player }; };
const row = async (m: Day, id: string) => (await m.admin('GET', '/api/status')).json().players.find((p: any) => p.id === id);
const session = async (m: Day, token: string, d: string) => (await m.post('/api/player/session', { token, device: d })).json().check;

describe('an admin’s own photo of a player', () => {
  it('turns the face check on for a player added by hand, and is what they’re compared with', async () => {
    const m = await matchday([result(.8)]), { id, token } = await add(m), d = device();
    expect(await row(m, id)).toMatchObject({ photo: null, check: 'off' });
    expect((await m.upload(id)).statusCode).toBe(200);
    expect(await row(m, id)).toMatchObject({ photo: 'own', check: 'needed' });
    expect((await m.poll(token, d)).statusCode).toBe(403);
    expect((await m.check(token, d)).json()).toEqual({ state: 'passed' });
    expect(Buffer.from(m.asked[0]![0]!).equals(Buffer.alloc(PHOTO_BYTES, 9))).toBe(true);
    expect((await m.poll(token, d)).statusCode).toBe(200);
  });
  it('is shown to admins only, and stored sealed', async () => {
    const m = await matchday(), { id } = await add(m);
    await m.upload(id);
    const r = await m.admin('GET', `/api/players/${id}/photo`);
    expect(r.headers['content-type']).toBe('image/bmp');
    expect(r.rawPayload.length).toBe(54 + PHOTO_BYTES);
    expect((await m.app.inject({ url: `/api/players/${id}/photo` })).statusCode).toBe(401);
    expect(m.db.photo(id)!.includes(Buffer.alloc(32, 9))).toBe(false);
  });
  it('is taken from signed-in admins only, whole, and with their CSRF token', async () => {
    const m = await matchday(), { id } = await add(m);
    expect((await m.upload(id, undefined, {})).statusCode).toBe(401);
    expect((await m.upload(id, undefined, { cookie: m.cookie })).statusCode).toBe(403);
    expect((await m.upload(id, Buffer.alloc(100))).statusCode).toBe(400);
    expect((await m.upload(id, Buffer.alloc(PHOTO_BYTES + 1))).statusCode).toBe(413);
    expect((await m.upload('00000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
    expect((await row(m, id)).photo).toBe(null);
  });
  it('is refused when it couldn’t be used to recognise anyone', async () => {
    const m = await matchday([], false, [{ faces: 0 }, { faces: 2 }, { size: 20 }, { turn: .9 }, new Error('boom')]), { id } = await add(m);
    const said = [];
    for (let i = 0; i < 5; i++) { const r = await m.upload(id); said.push([r.statusCode, r.json().error]); }
    expect(said).toEqual([
      [422, 'No face found in this photo.'], [422, 'Use a photo with one person in it.'], [422, 'The face is too small. Crop the photo closer.'],
      [422, 'Use a photo where they look straight ahead.'], [503, 'Couldn’t check the photo. Try again.']]);
    expect((await row(m, id)).photo).toBe(null);
    const busy = await matchday([], true);
    expect((await busy.upload((await add(busy)).id)).statusCode).toBe(503);
  });
  it('a new photo ends an earlier pass and takes the camera off air', async () => {
    const m = await matchday([result(.8)]), { id, token } = await add(m), d = device();
    await m.upload(id); await m.check(token, d); await m.poll(token, d);
    expect((await row(m, id)).live).not.toBe(null);
    await m.upload(id);
    expect(await row(m, id)).toMatchObject({ live: null, check: 'needed' });
    expect((await m.poll(token, d)).statusCode).toBe(403);
  });
  it('a photo changed during a check settles nothing', async () => {
    const m = await matchday(), { id, token } = await add(m), d = device();
    await m.upload(id);
    m.ctx.faces.engine.compare = async () => { m.db.savePhoto(id, Buffer.from('x'), Date.now() + 5); return result(.9); };
    expect((await m.check(token, d)).statusCode).toBe(409);
    expect((await row(m, id)).check).toBe('needed');
  });
  it('can be removed: by hand means no check again, and ISEC players go back to their ISEC photo', async () => {
    const m = await matchday(), { id } = await add(m), seat = m.player('M1-A2').id;   // A2 has no ISEC photo
    for (const p of [id, seat]) { await m.upload(p); expect((await row(m, p)).photo).toBe('own'); expect((await m.admin('POST', `/api/players/${p}/photo/remove`)).statusCode).toBe(200); }
    expect(await row(m, id)).toMatchObject({ photo: null, check: 'off' });
    expect(await row(m, seat)).toMatchObject({ photo: null, check: 'needed' });
  });
  it('stands in for a missing or unconfirmed ISEC photo', async () => {
    const m = await matchday([result(.8)]);
    await m.upload(m.player('M1-A2').id);
    expect((await m.check(await m.token('M1-A2'), device())).json()).toEqual({ state: 'passed' });
  });
  it('is deleted with the player', async () => {
    const m = await matchday(), { id } = await add(m);
    await m.upload(id);
    await m.admin('POST', `/api/players/${id}/revoke`);
    expect(m.db.photo(id)).toBeUndefined();
  });
  it('asks about age when ISEC can’t say', async () => {
    const m = await matchday(), { id, token } = await add(m);
    await m.upload(id);
    expect((await session(m, token, device())).under14).toBe(null);
    expect((await session(m, await m.token('M1-A1'), device())).under14).toBe(false);
  });
});

describe('adding a player from ISEC by hand', () => {
  it('lists every ISEC player by team, substitutes last', async () => {
    const m = await matchday();
    m.isec.state.feed.teams.reverse(); m.isec.state.feed.version = 'v2'; await m.ctx.isec.sync();
    const { teams } = (await m.admin('GET', '/api/roster')).json();
    expect(teams.map((t: any) => [t.name, t.school])).toEqual([['alpha High', 'School'], ['beta High', 'School']]);
    expect(teams[0].players[0]).toEqual({ ref: 'a1', name: 'A1', photo: m.isec.state.feed.teams[1].players[0].photo, benched: false });
    expect(teams[0].players[1].photo).toBe(null);
    expect(teams[0].players.map((p: any) => p.ref)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a7', 'a6']);
    expect((await m.app.inject({ url: '/api/roster' })).statusCode).toBe(401);
  });
  it('shows their photos to admins only, and asks ISEC for each one once', async () => {
    const m = await matchday(), url = '/api/roster/a1/photo';
    const got = await Promise.all([m.admin('GET', url), m.admin('GET', url)]);
    expect(got.map(r => r.statusCode)).toEqual([200, 200]);
    expect(got[0]!.headers['content-type']).toBe('image/webp');
    expect(m.isec.state.calls.filter(c => c.url.includes('/photo/'))).toHaveLength(1);
    expect((await m.admin('GET', '/api/roster/a2/photo')).statusCode).toBe(404);
    expect((await m.app.inject({ url })).statusCode).toBe(401);
  });
  it('lets the browser keep a photo until it changes, and forget them all on signing out', async () => {
    const m = await matchday(), name = m.isec.state.feed.teams[0].players[0].photo, keep = 'private, max-age=31536000, immutable';
    const cache = async (url: string) => (await m.admin('GET', url)).headers['cache-control'];
    expect(await cache(`/api/roster/a1/photo?v=${name}`)).toBe(keep);
    for (const url of ['/api/roster/a1/photo', '/api/roster/a1/photo?v=old.png', '/api/roster/a2/photo?v=null']) expect(await cache(url)).toBe('no-store');
    const p = m.player('M1-A1'), version = async () => (await m.admin('GET', '/api/status')).json().players.find((x: any) => x.id === p.id).photoV;
    expect(await version()).toBe(name);
    expect(await cache(`/api/players/${p.id}/photo?v=${name}`)).toBe(keep);
    await m.upload(p.id);
    const own = await version();
    expect(own).not.toBe(name);
    expect(await cache(`/api/players/${p.id}/photo?v=${own}`)).toBe('private, max-age=43200, immutable');   // an admin's own photo only as long as a sign-in lasts
    expect(await cache(`/api/players/${p.id}/photo?v=${name}`)).toBe('no-store');
    expect((await m.app.inject({ url: `/api/roster/a1/photo?v=${name}` })).statusCode).toBe(401);
    expect((await m.admin('POST', '/logout')).headers['clear-site-data']).toBe('"cache"');
  });
  it('gives a player their own ISEC photo, never one an admin added', async () => {
    const m = await matchday(), token = await m.token('M1-A1'), p = m.player('M1-A1'), name = m.isec.state.feed.teams[0].players[0].photo;
    const session = async (t: string) => (await m.post('/api/player/session', { token: t })).json().photo;
    const get = (t: string, v = name) => m.app.inject({ url: `/api/player/photo?v=${v}`, headers: { authorization: `Bearer ${t}` } });
    expect(await session(token)).toBe(name);
    expect(await session(await m.token('M1-A2'))).toBe(null);
    const r = await get(token);
    expect([r.statusCode, r.headers['content-type'], r.headers['cache-control'], r.headers['vary']]).toEqual([200, 'image/webp', 'private, max-age=31536000, immutable', 'Authorization']);
    expect((await get(token, 'old.png')).headers['cache-control']).toBe('no-store');
    expect((await get(await m.token('M1-A2'))).statusCode).toBe(404);
    expect((await get('x'.repeat(43))).statusCode).toBe(404);
    await m.upload(p.id);
    expect(await session(token)).toBe(name);
    expect(Buffer.from((await get(token)).rawPayload)).toEqual(Buffer.from([1, 2, 3]));
  });
  it('adds several at once, in order, or none', async () => {
    const m = await matchday(), before = m.db.listPlayers().length, many = (refs: unknown) => m.admin('POST', '/api/players/many', { refs });
    const r = await many(['b3', 'a1', 'b3']);
    expect(r.statusCode).toBe(201);
    expect(r.json().ids.map((id: string) => m.db.playerById(id)!.name)).toEqual(['B3', 'A1']);
    expect((await m.admin('GET', `/api/players/${r.json().ids[0]}/link`)).json().link).toMatch(/\/p\/#/);
    for (const refs of [['a3', 'nobody'], [], 'a3', [5], Array(301).fill('a3')]) expect((await many(refs)).statusCode, JSON.stringify(refs).slice(0, 30)).toBe(400);
    expect(m.db.listPlayers()).toHaveLength(before + 2);
  });
  it('takes the name, team and photo from ISEC, without a match', async () => {
    const m = await matchday([result(.8)]), { id, token, player } = await add(m, { ref: 'b3' }), d = device();
    expect(player).toMatchObject({ name: 'B3', team: 'beta High', ref: 'b3', seat: null });
    expect(await row(m, id)).toMatchObject({ photo: 'isec', check: 'needed' });
    expect((await m.check(token, d)).json()).toEqual({ state: 'passed' });
    expect((await m.poll(token, d)).statusCode).toBe(200);
  });
  it('refuses someone ISEC doesn’t have', async () => {
    const m = await matchday();
    expect((await m.admin('POST', '/api/players', { ref: 'nobody' })).statusCode).toBe(400);
    expect((await m.admin('POST', '/api/players', { ref: 5, name: 'x' })).statusCode).toBe(400);
  });
});
