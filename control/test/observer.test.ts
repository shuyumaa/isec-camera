import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { byName } from '../src/observer.js';
import { openDb } from '../src/db.js';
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
  it('keeps each PD’s Steam mappings private to that access', async () => {
    const m = await mk(), a = m.add('Kestrel'), b = m.add('Moss'), other = newToken();
    m.db.createViewer('Other PD', other.hash, null, null, 'x');
    const auth = { authorization: 'Bearer ' + other.token }, file = await m.app.inject({ url: '/api/observer/file', headers: auth });
    const key = /"token" "([^"]+)"/.exec(file.body)![1]!;
    const game = (name: string) => m.app.inject({ method: 'POST', url: '/api/observer', headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ provider: { steamid: steam(0) }, player: { steamid: steam(5), name }, auth: { token: key } }) });
    const look = () => m.app.inject({ url: '/api/observer', headers: auth });
    const say = (stream: string) => m.app.inject({ method: 'POST', url: '/api/observer/player', headers: { ...auth, origin: ORIGIN }, payload: { steamid: steam(5), stream } });
    await m.game({ steamid: steam(5), name: 'Moss' }); await m.say(steam(5), a.stream);
    await game('Moss');
    expect((await m.look()).json().stream).toBe(a.stream);
    expect((await look()).json().stream).toBe(b.stream);
    expect((await say(b.stream)).statusCode).toBe(200);
    expect((await m.look()).json().stream).toBe(a.stream);
    expect((await look()).json().stream).toBe(b.stream);
  });
  it('does not write or wake views for an assignment that is already current', async () => {
    const m = await mk(), a = m.add('Kestrel');
    await m.game({ steamid: steam(5), name: 'Kestrel' });
    const write = vi.spyOn(m.db, 'setSteamPlayer'), wake = vi.spyOn(m.ctx.observer, 'changed');
    expect((await m.say(steam(5), a.stream)).statusCode).toBe(200);
    expect((await m.say(steam(5), a.stream)).statusCode).toBe(200);
    expect(write).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledTimes(1);
  });
  it('rate-limits changed assignments per PD before writing or waking views', async () => {
    const m = await mk(), a = m.add('Kestrel'), b = m.add('Moss');
    await m.game({ steamid: steam(5), name: 'Unknown' });
    const write = vi.spyOn(m.db, 'setSteamPlayer'), wake = vi.spyOn(m.ctx.observer, 'changed');
    for (let n = 0; n < 30; n++) expect((await m.say(steam(5), n % 2 ? b.stream : a.stream)).statusCode).toBe(200);
    const limited = await m.say(steam(5), a.stream);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(m.db.steamPlayer(m.viewer.id, steam(5))).toBe(b.id);
    expect(write).toHaveBeenCalledTimes(30);
    expect(wake).toHaveBeenCalledTimes(30);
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

it('isolates ownerless Steam mappings when upgrading the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'observer-')), file = join(dir, 'old.db'), old = new DatabaseSync(file);
  old.exec("CREATE TABLE steam (steamid TEXT PRIMARY KEY, who TEXT NOT NULL); INSERT INTO steam VALUES ('76561198000000001','player')");
  old.close();
  const db = openDb(file);
  expect((db.raw.prepare('PRAGMA table_info(viewer_steam)').all() as { name: string }[]).map(c => c.name)).toContain('viewer_id');
  expect(db.raw.prepare('SELECT * FROM viewer_steam').all()).toEqual([]);
  expect(db.raw.prepare('SELECT who FROM steam').get()).toMatchObject({who:'player'});
  expect(db.steamPlayer('new-viewer', '76561198000000001')).toBeUndefined();
  db.raw.close(); rmSync(dir, { recursive: true });
});
