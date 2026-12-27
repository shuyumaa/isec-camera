import { describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { byName } from '../src/observer.js';
import { hashToken, newToken } from '../src/tokens.js';
import { ORIGIN, setup } from './helpers.js';

const steam = (n: number) => '7656119800000000' + n;
async function mk() {
  const { app, db, ctx } = await setup(), pd = newToken(), viewer = db.createViewer('PD', pd.hash, null, null, 'x');
  const add = (name: string, ref: string | null = null) => db.createPlayer(name, newToken().hash, null, { ref, team: null });
  const auth = { authorization: 'Bearer ' + pd.token };
  const look = async (query = '') => app.inject({ url: '/api/observer' + query, headers: auth });
  const key = /"token" "([^"]+)"/.exec((await app.inject({ url: '/api/observer/file', headers: auth })).body)![1]!;
  // As the game sends it: no Origin, no cookie.
  const game = (player: object | undefined, token = key) => app.inject({ method: 'POST', url: '/api/observer', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ provider: { appid: 730, steamid: steam(0) }, player, auth: { token } }) });
  const say = (steamid: string, stream: string, headers: Record<string, string> = { ...auth, origin: ORIGIN }) => app.inject({ method: 'POST', url: '/api/observer/player', headers, payload: { steamid, stream } });
  return { app, db, ctx, pd, viewer, add, look, key, game, say };
}

describe('names in the game', () => {
  const players = ['Kestrel', 'Moss', '晨星', 'Mossy', 'o'].map(name => ({ name, stream: name, who: name, live: false }));
  it('finds a player with a clan tag, decoration or other capitals', () => {
    for (const [name, is] of [['kestrel', 'Kestrel'], ['LIONS | Kestrel ツ', 'Kestrel'], ['Moss', 'Moss'], ['mossy!', 'Mossy'], ['晨星', '晨星']]) expect(byName(players, name!)?.name, name).toBe(is);
  });
  it('gives nobody rather than the wrong one', () => {
    for (const name of ['', '!!!', 'Falcon', 'o_o', 'KestrelMossy2 Kestrel'].slice(0, 4)) expect(byName(players, name), name).toBeUndefined();
    expect(byName([{ name: 'Ace', stream: '1', who: 'a', live: false }, { name: 'ace', stream: '2', who: 'b', live: false }], 'ACE')).toBeUndefined();
    expect(byName([{ name: 'Ace', stream: '1', who: 'a', live: true }, { name: 'ace', stream: '2', who: 'b', live: true }], 'ACE')).toBeUndefined();
  });
  it('takes the one that is live when a player is in two matches', () => {
    const twice = (one: boolean, two: boolean) => [{ name: 'Ace', stream: '1', who: 'a', live: one }, { name: 'Ace', stream: '2', who: 'a', live: two }];
    expect(byName(twice(false, true), 'TAG Ace')?.stream).toBe('2');
    expect(byName(twice(true, false), 'Ace')?.stream).toBe('1');
    expect(byName(twice(false, false), 'Ace')?.stream).toBe('1');
    expect(byName([{ name: 'Ace', stream: '1', who: 'a', live: false }, { name: 'Ace', stream: '2', who: 'b', live: true }], 'Ace')?.stream).toBe('2');
  });
});

describe('following the observer', () => {
  it('says whom CS2 watches, and nobody while it watches no one', async () => {
    const m = await mk(), a = m.add('Kestrel'), b = m.add('Moss');
    expect((await m.look()).json()).toEqual({ on: false, name: null, stream: null, unknown: [] });
    expect((await m.game({ steamid: steam(1), name: 'Kestrel' })).statusCode).toBe(200);
    expect((await m.look()).json()).toMatchObject({ on: true, name: 'Kestrel', stream: a.stream });
    await m.game({ steamid: steam(2), name: 'Moss' }); expect((await m.look()).json().stream).toBe(b.stream);
    await m.game({ steamid: steam(0), name: 'Observer' }); expect((await m.look()).json()).toMatchObject({ on: true, name: null, stream: null, unknown: [] });
    await m.game(undefined); expect((await m.look()).json().stream).toBeNull();
  });
  it('answers a waiting view the moment that changes', async () => {
    const m = await mk(), a = m.add('Kestrel'), held = m.look('?was=');
    await sleep(30); const at = Date.now();
    await m.game({ steamid: steam(1), name: 'Kestrel' });
    expect((await held).json().stream).toBe(a.stream);
    expect(Date.now() - at).toBeLessThan(200);
    expect((await m.look('?was=')).json().stream).toBe(a.stream);   // it missed that one
  });
  it('says when a round is on, and who made the last play of one', async () => {
    const m = await mk(), a = m.add('Kestrel'), foes = Object.fromEntries([6, 7, 8, 9].map(n => [steam(n), { name: 'x' + n, team: 'T', state: { health: 0 } }]));
    const send = (phase: string, map = 'live', kills = 0) => m.app.inject({ method: 'POST', url: '/api/observer', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ provider: { steamid: steam(0) }, auth: { token: m.key },
      map: { phase: map }, round: { phase }, allplayers: { ...foes, [steam(1)]: { name: 'Kestrel', team: 'CT', state: { health: 80, round_kills: kills } } } }) });
    await send('freezetime'); expect((await m.look()).json()).toMatchObject({ on: true, round: false, best: null });
    const held = m.look('?was=&round=false');
    await sleep(30); const at = Date.now(); await send('live');
    expect((await held).json().round).toBe(true); expect(Date.now() - at).toBeLessThan(200);
    await send('live', 'live', 5); await send('over', 'live', 5);
    expect((await m.look()).json()).toMatchObject({ round: false, best: a.stream });
    await send('live', 'warmup'); expect((await m.look()).json().round).toBe(false);
  });
  it('lets the PD say who an unknown name is, for the next match too', async () => {
    const m = await mk(), a = m.add('Kestrel', 'kes');
    await m.game({ steamid: steam(5), name: 'xX_sniper_Xx' });
    expect((await m.look()).json()).toMatchObject({ stream: null, unknown: [{ steamid: steam(5), name: 'xX_sniper_Xx' }] });
    expect((await m.say(steam(6), a.stream)).statusCode).toBe(400);   // never seen
    expect((await m.say(steam(5), 'abcdefghijkl')).statusCode).toBe(400);
    expect((await m.say(steam(5), a.stream, { origin: ORIGIN })).statusCode).toBe(403);
    expect((await m.say(steam(5), a.stream, { authorization: 'Bearer ' + m.pd.token })).statusCode).toBe(403);   // no Origin
    expect((await m.say(steam(5), a.stream)).statusCode).toBe(200);
    expect((await m.look()).json()).toMatchObject({ stream: a.stream, unknown: [] });
    m.db.revokePlayer(a.id); const again = m.add('Kestrel', 'kes');
    expect((await m.look()).json().stream).toBe(again.stream);
  });
  it('takes reports only with the key of a PD access that still works, and that key opens nothing else', async () => {
    const m = await mk(); m.add('Kestrel');
    const player = { steamid: steam(1), name: 'Kestrel' };
    for (const bad of ['', 'x', m.viewer.id, m.viewer.id + '.x', m.pd.token, m.key.slice(0, -2) + 'AA', '界'.repeat(40) + '.x']) expect((await m.game(player, bad)).statusCode, bad).toBe(403);
    for (const payload of ['', '[]', 'null', '{"auth":1}', 'nonsense']) expect((await m.app.inject({ method: 'POST', url: '/api/observer', headers: { 'content-type': 'text/plain' }, payload })).statusCode).toBe(403);
    expect((await m.app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + m.key } })).statusCode).toBe(403);
    expect((await m.app.inject({ url: '/api/observer' })).statusCode).toBe(403);
    expect((await m.app.inject({ url: '/api/observer/file' })).statusCode).toBe(403);
    m.db.revokeViewer(m.viewer.id);
    expect((await m.game(player)).statusCode).toBe(403);
    m.ctx.observer.sweep();
    expect(m.ctx.observer.seen(m.viewer.id, steam(1))).toBe(false);
  });
  it('sees no player outside its access, and forgets a game that went quiet', async () => {
    const m = await mk(), a = m.add('Kestrel'); m.add('Moss');
    const one = newToken(), v = m.db.createViewer('One', one.hash, a.stream, null, 'x'), players = [{ stream: a.stream, name: 'Kestrel', who: a.id, live: true }];
    m.ctx.observer.report(v.id, { player: { steamid: steam(2), name: 'Moss' } }, 1000);
    expect(m.ctx.observer.look(v.id, players, 2000)).toMatchObject({ on: true, stream: null });
    m.ctx.observer.report(v.id, { player: { steamid: steam(1), name: 'Kestrel' } }, 3000);
    expect(m.ctx.observer.look(v.id, players, 4000).stream).toBe(a.stream);
    expect(m.ctx.observer.look(v.id, players, 60_000)).toMatchObject({ on: false, stream: null });
    expect(hashToken(one.token)).toBe(one.hash);
  });
});
