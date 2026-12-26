import { describe, it, expect } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import { createIsec, parseFeed } from '../src/isec-feed.js';
import { END_MS, endsIn, followMatches, stopEnded } from '../src/stations.js';
import { fakeIsec, matchday, SECRET, world } from './fake-isec.js';

const make = (isec = fakeIsec(), saved?: string) => { const kept: string[] = []; return { isec, kept, it: createIsec({ origin: 'https://isec.example.test', secret: SECRET, saved, save: r => kept.push(r), fetch: isec.get }) }; };

describe('reading ISEC', () => {
  it('signs its requests the way ISEC signs its own', async () => {
    const m = make(); await m.it.sync();
    const { url, headers: h } = m.isec.state.calls[0]!;
    const message = ['GET', new URL(url).pathname, h['x-isec-timestamp'], h['x-isec-nonce'], createHash('sha256').update('').digest('hex')].join('\n');
    expect(h['x-isec-signature']).toBe(createHmac('sha256', SECRET).update(message).digest('hex'));
  });
  it('keeps the last good copy through an outage, and across a restart', async () => {
    const m = make();
    expect(await m.it.sync()).toBe(true);
    expect(await m.it.sync()).toBe(false);          // 304
    expect(m.it.state.error).toBeNull();
    m.isec.state.down = true;
    expect(await m.it.sync()).toBe(false);
    expect(m.it.state.error).toMatch(/reach/);
    expect(m.it.match('m1')?.teamA).toBe('alpha');
    expect(make(m.isec, m.kept[0]).it.match('m1')?.teamA).toBe('alpha');
  });
  it('tries a dropped connection again at once, and shows a problem only once it lasts', async () => {
    let drops = 1;
    const isec = fakeIsec(), get = isec.get;
    isec.get = ((...a: Parameters<typeof fetch>) => { if (drops-- > 0) { throw new TypeError('fetch failed'); } return get(...a); }) as typeof fetch;
    const m = make(isec), now = Date.now();
    expect(await m.it.sync()).toBe(true);
    expect(m.it.state.error).toBeNull();
    isec.state.down = true; await m.it.sync();
    expect(m.it.state.error).toMatch(/reach/);
    expect(m.it.problem(now + 60_000)).toBeNull();
    expect(m.it.problem(now + 180_000)).toMatch(/reach/);
    const never = make(isec); await never.it.sync();
    expect(never.it.problem()).toMatch(/reach/);
  });
  it('says what to fix when the keys differ or ISEC is too old', async () => {
    const m = make();
    m.isec.state.status = 401; await m.it.sync(); expect(m.it.state.error).toMatch(/CAMERA_SECRET/);
    m.isec.state.status = 404; await m.it.sync(); expect(m.it.state.error).toMatch(/Update the ISEC site/);
  });
  it('drops records it can’t use and never builds a path from a strange photo name', () => {
    const w = world() as any;
    w.teams[0].players[0].photo = '../../secret'; w.teams[0].players[1].slug = 'a/b'; w.matches.push({ id: 'x', status: 'odd', start: 'never' });
    const f = parseFeed(JSON.stringify(w));
    expect(f.teams[0]!.players[0]!.photo).toBeNull();
    expect(f.teams[0]!.players).toHaveLength(6);
    expect(f.matches).toHaveLength(1);
    expect(() => parseFeed('{"teams":1}')).toThrow();
  });
  it('has every photo ready before anyone asks, and only the photos ISEC still shows', async () => {
    const { isec, it } = make(), photos = () => isec.state.calls.filter(c => c.url.includes('/photo/')).length;
    await it.sync(); await it.warm();
    expect(photos()).toBe(12);   // two teams of seven, one of each without a photo
    await it.sync(); await it.warm();
    await it.image('photo/' + isec.state.feed.teams[0].players[0].photo);
    expect(photos()).toBe(12);
    const gone = isec.state.feed.teams[0].players[0].photo;
    isec.state.feed.teams[0].players[0].photo = null; isec.state.feed.version = 'v2';
    await it.sync(); await it.warm();
    await it.image('photo/' + gone);
    expect(photos()).toBe(13);   // no longer kept here
  });
  it('doesn’t keep asking for a photo ISEC can’t send', async () => {
    const { isec, it } = make();
    await it.sync(); isec.state.status = 500;
    await it.warm(); await it.warm();
    expect(isec.state.calls.filter(c => c.url.includes('/photo/'))).toHaveLength(12);
  });
  it('fetches a picture once', async () => {
    const m = make(); await m.it.image('logo'); await m.it.image('photo/a'); await m.it.image('photo/a');
    expect(m.isec.state.calls.filter(c => c.url.endsWith('/photo/a'))).toHaveLength(1);
  });
});

describe('a match on a station', () => {
  it('seats the active players of both teams, at most six a side', async () => {
    const m = await matchday();
    expect(m.db.listPlayers().map(p => p.seat).sort()).toEqual(['M1-A1', 'M1-A2', 'M1-A3', 'M1-A4', 'M1-A5', 'M1-A6', 'M1-B1', 'M1-B2', 'M1-B3', 'M1-B4', 'M1-B5', 'M1-B6']);
    expect(m.player('M1-A6').name).toBe('M1-A6 A7');   // A6 is benched
  });
  it('won’t put one match on two stations, or seat a match without players', async () => {
    const m = await matchday();
    expect((await m.admin('POST', '/api/stations/2', { action: 'seat', match: 'm1' })).statusCode).toBe(409);
    m.isec.state.feed.teams[1].players = []; m.isec.state.feed.version = 'v2'; await m.ctx.isec.sync();
    expect((await m.admin('POST', '/api/stations/1', { action: 'seat', match: 'm1' })).statusCode).toBe(400);
    expect((await m.admin('POST', '/api/stations/0', { action: 'seat', match: 'm1' })).statusCode).toBe(404);
  });
  it('lists matches with what’s missing', async () => {
    const m = await matchday(), r = (await m.admin('GET', '/api/matches')).json();
    expect(r.matches[0]).toMatchObject({ id: 'm1', station: 1, ready: true, players: [6, 6], noPhoto: ['A2', 'B2'], unconfirmed: [], event: 'Winter Cup' });
    expect((await m.app.inject({ url: '/api/matches' })).statusCode).toBe(401);
  });

  const finish = async (m: Awaited<ReturnType<typeof matchday>>, status: string, version: string, now: number) => { m.isec.state.feed.matches[0].status = status; m.isec.state.feed.version = version; await m.ctx.isec.sync(); followMatches(m.ctx, now); };
  it('stops both sides one minute after ISEC marks it finished, and not before', async () => {
    const m = await matchday(); m.ctx.faces.setMode('off');
    const token = await m.token('M1-A1'), p = m.player('M1-A1');
    expect((await m.poll(token)).json().endsIn).toBeNull();
    const now = Date.now();
    await finish(m, 'completed', 'v2', now);
    expect(endsIn(m.db.station(1), now)).toBe(END_MS);
    expect((await m.poll(token)).json().endsIn).toBeGreaterThan(END_MS - 5000);
    stopEnded(m.ctx, now + END_MS - 1);
    expect(m.ctx.direct.online(p.stream)).toBeTruthy();
    m.db.saveStation({ ...m.db.station(1)!, endsAt: Date.now() - 1 });
    stopEnded(m.ctx);
    expect(m.ctx.direct.online(p.stream)).toBeFalsy();
    expect((await m.poll(token)).statusCode).toBe(410);
  });
  it('gives the cameras back when the match is reopened or an admin keeps them on', async () => {
    const m = await matchday(); m.ctx.faces.setMode('off');
    const token = await m.token('M1-A1'), now = Date.now();
    await finish(m, 'completed', 'v2', now - 2 * END_MS);
    expect((await m.poll(token)).statusCode).toBe(410);
    await finish(m, 'live', 'v3', now);
    expect((await m.poll(token)).statusCode).toBe(200);
    expect((await m.admin('POST', '/api/stations/1', { action: 'keep' })).statusCode).toBe(200);
    await finish(m, 'completed', 'v4', now - 2 * END_MS);
    expect((await m.poll(token)).statusCode).toBe(200);
    await m.admin('POST', '/api/stations/1', { action: 'end' });
    expect((await m.poll(token)).statusCode).toBe(410);
  });
  it('tells a player whose page is waiting straight away', async () => {
    const m = await matchday(); m.ctx.faces.setMode('off');
    const token = await m.token('M1-A1'); await m.poll(token);
    const held = m.poll(token, undefined, { start: false, have: [] });
    await new Promise(r => setTimeout(r, 50));
    await finish(m, 'completed', 'v2', Date.now());
    expect((await held).json().endsIn).toBeGreaterThan(0);
  });
  it('clearing a station ends its links', async () => {
    const m = await matchday(), token = await m.token('M1-A1');
    await m.admin('POST', '/api/stations/1', { action: 'clear' });
    expect((await m.poll(token)).statusCode).toBe(404);
    expect(m.db.stations()).toEqual([]);
  });
});
