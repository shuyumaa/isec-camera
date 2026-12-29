import { describe, it, expect } from 'vitest';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { parseFeed } from '../src/isec-feed.js';
import { followPlayers } from '../src/stations.js';
import { matchday, SECRET, world } from './fake-isec.js';

// ISEC keeps the letters of a name in its ids, Chinese ones too. These names are made up.
const LONG = '长'.repeat(32);
function mixed() {
  const w = world() as any, [alpha, beta] = w.teams;
  ['甲乙', '丙1丁', LONG].forEach((id, i) => { alpha.players[i].slug = id; alpha.players[i].nickname = id; });
  alpha.players[5].slug = alpha.players[5].nickname = '替补';   // the benched one
  beta.slug = beta.name = '测试战队'; w.events[0].slug = w.events[0].name = '测试杯';
  Object.assign(w.matches[0], { teamB: '测试战队', event: '测试杯' });
  return w;
}
type Day = Awaited<ReturnType<typeof matchday>>;
const change = async (m: Day, feed: any, version: string) => { m.isec.state.feed = { ...feed, version }; await m.ctx.isec.sync(); followPlayers(m.ctx); };
const alphaOf = async (m: Day) => (await m.admin('GET', '/api/roster')).json().teams.find((t: any) => t.name === 'alpha High').players;
const shown = async (m: Day, id: string) => (await m.admin('GET', '/api/status')).json().players.find((p: any) => p.id === id);

describe('teams with Chinese names', () => {
  it('keeps every player, team, event and match', () => {
    const f = parseFeed(JSON.stringify(mixed()));
    expect(f.teams.map(t => [t.slug, t.players.length])).toEqual([['alpha', 7], ['测试战队', 7]]);
    expect(f.events.map(e => e.slug)).toEqual(['测试杯']);
    expect(f.matches[0]).toMatchObject({ teamA: 'alpha', teamB: '测试战队', event: '测试杯' });
  });
  it('still refuses an id that could change an address', () => {
    for (const bad of ['a/b', 'a\\b', 'a b', 'a?b', 'a#b', 'a%2fb', 'a\nb', '甲/乙', '']) {
      const w = world() as any; w.teams[0].players[0].slug = bad;
      expect(parseFeed(JSON.stringify(w)).teams[0]!.players, JSON.stringify(bad)).toHaveLength(6);
    }
  });
  it('lists, adds and seats them, and shows their photos', async () => {
    const m = await matchday();
    await change(m, mixed(), 'v2');
    expect(await alphaOf(m)).toHaveLength(7);
    expect((await m.admin('POST', '/api/players/many', { refs: ['甲乙', LONG] })).statusCode).toBe(201);
    for (const ref of ['甲乙', LONG]) expect((await m.admin('GET', `/api/roster/${encodeURIComponent(ref)}/photo`)).statusCode, ref).toBe(200);
    expect((await m.admin('POST', '/api/stations/1', { action: 'seat', match: 'm1' })).statusCode).toBe(200);
    expect(m.player('M1-A1')).toMatchObject({ ref: '甲乙', name: 'M1-A1 甲乙' });
    expect(m.player('M1-B1').team).toBe('测试战队');
  });
  it('takes a match that ISEC sends with them', async () => {
    const m = await matchday(), url = '/api/isec/v1/stations/2', ts = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString('base64url');
    const body = JSON.stringify({ revision: 0, match: '42', teams: { A: { name: '甲队' }, B: { name: 'Beta' } }, players: [{ ref: '甲乙', name: '甲乙', side: 'A', order: 1 }, { ref: 'b1', name: 'B1', side: 'B', order: 1 }] });
    const sig = createHmac('sha256', SECRET).update(['PUT', url, ts, nonce, createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
    const r = await m.app.inject({ method: 'PUT', url, payload: body, headers: { 'content-type': 'application/json', 'x-isec-timestamp': ts, 'x-isec-nonce': nonce, 'x-isec-signature': sig } });
    expect(r.statusCode).toBe(200);
    expect(r.json().seats.map((s: any) => s.ref)).toEqual(['甲乙', 'b1']);
  });
});

describe('players follow ISEC', () => {
  const add = async (m: Day, ref: string) => (await m.admin('POST', '/api/players', { ref })).json().player.id as string;
  it('says who is benched, when choosing and on the board', async () => {
    const m = await matchday(), id = await add(m, 'a6');
    expect((await alphaOf(m)).map((p: any) => p.benched)).toEqual([false, false, false, false, false, false, true]);
    expect((await shown(m, id)).roster).toBe('benched');
    const w = structuredClone(m.isec.state.feed); w.teams[0].players[5].benched = false;
    await change(m, w, 'v2');
    expect((await shown(m, id)).roster).toBe('active');
  });
  it('takes over a new name and a new team, and keeps the camera link', async () => {
    const m = await matchday(), id = await add(m, 'a3'), link = async () => (await m.admin('GET', `/api/players/${id}/link`)).json().link, before = await link();
    const w = structuredClone(m.isec.state.feed), [moved] = w.teams[0].players.splice(2, 1);
    w.teams[1].players.push({ ...moved, nickname: 'Renamed' });
    await change(m, w, 'v2');
    expect(await shown(m, id)).toMatchObject({ name: 'Renamed', team: 'beta High', roster: 'active' });
    expect(await link()).toBe(before);
    // In a match they stay on the side they are playing for.
    expect(m.db.listPlayers().find(p => p.seat && p.ref === 'a3')).toMatchObject({ name: 'M1-A3 Renamed', team: 'alpha High' });
  });
  it('says who has left their team, and leaves players from elsewhere alone', async () => {
    const m = await matchday(), id = await add(m, 'a3'), own = (await m.admin('POST', '/api/players', { name: 'Guest' })).json().player.id;
    const w = structuredClone(m.isec.state.feed); w.teams[0].players.splice(2, 1);
    await change(m, w, 'v2');
    expect(await shown(m, id)).toMatchObject({ name: 'A3', team: 'alpha High', roster: 'gone' });
    expect(await shown(m, own)).toMatchObject({ name: 'Guest', roster: null });
  });
});
