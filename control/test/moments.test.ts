import { describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { createMoments } from '../src/moments.js';
import { newToken } from '../src/tokens.js';
import { setup } from './helpers.js';

const id = (n: number) => '7656119800000000' + n;
/** Ten players, T are 0 to 4. `dead` and `kills` by number. In the shape Valve documents. */
const report = ({ dead = [] as number[], kills = {} as Record<number, number>, phase = 'live', win = undefined as string | undefined, map = 'live' } = {}) => ({
  map: { phase: map, round: 3 }, round: { phase, ...(win ? { win_team: win } : {}) },
  allplayers: Object.fromEntries(Array.from({ length: 10 }, (_, n) => [id(n), { name: 'P' + n, team: n < 5 ? 'T' : 'CT', state: { health: dead.includes(n) ? 0 : 100, round_kills: kills[n] ?? 0 } }])),
});
const play = (...reports: object[]) => { const m = createMoments(); return reports.flatMap(r => m.feed(r)); };

describe('moments in the game', () => {
  it('an ace is said once, at the fifth kill', () => {
    const m = createMoments();
    expect(m.feed(report({ kills: { 1: 4 }, dead: [5, 6, 7, 8] }))).toEqual([]);
    expect(m.feed(report({ kills: { 1: 5 }, dead: [5, 6, 7, 8, 9] }))).toEqual([{ kind: 'ace', steamid: id(1), name: 'P1' }]);
    expect(m.feed(report({ kills: { 1: 5 }, dead: [5, 6, 7, 8, 9], phase: 'over', win: 'T' }))).toEqual([]);
    m.feed(report({ phase: 'freezetime' }));
    expect(m.feed(report({ kills: { 1: 5 } }))).toHaveLength(1);   // another round
  });
  it('a clutch is said when the last one standing wins, with how many there were', () => {
    expect(play(report({ dead: [0, 1, 2, 3, 5] }), report({ dead: [0, 1, 2, 3, 5, 6, 7] }), report({ dead: [0, 1, 2, 3, 5, 6, 7, 8, 9], phase: 'over', win: 'T' })))
      .toEqual([{ kind: 'clutch', steamid: id(4), name: 'P4', versus: 4 }]);
    // They may die after planting: the round is still theirs.
    expect(play(report({ dead: [0, 1, 2, 3, 5, 6, 7] }), report({ dead: [0, 1, 2, 3, 4, 5, 6, 7], phase: 'over', win: 'T' }))).toMatchObject([{ versus: 2 }]);
  });
  it('not for a lost round, one against one, or somebody who began alone', () => {
    expect(play(report({ dead: [0, 1, 2, 3] }), report({ dead: [0, 1, 2, 3, 4], phase: 'over', win: 'CT' }))).toEqual([]);
    expect(play(report({ dead: [0, 1, 2, 3, 5, 6, 7, 8] }), report({ dead: [0, 1, 2, 3, 5, 6, 7, 8, 9], phase: 'over', win: 'T' }))).toEqual([]);
    const alone = (o = {}) => { const r = report(o); for (const n of [0, 1, 2, 3]) delete r.allplayers[id(n)]; return r; };
    expect(play(alone(), alone({ phase: 'over', win: 'T' }))).toEqual([]);
  });
  it('not from the round before, or in the warm-up', () => {
    expect(play(report({ dead: [0, 1, 2, 3] }), report({ phase: 'freezetime' }), report(), report({ phase: 'over', win: 'T' }))).toEqual([]);
    expect(play(report({ kills: { 1: 5 }, map: 'warmup' }))).toEqual([]);
  });
  it('and nonsense changes nothing', () => {
    for (const bad of [undefined, null, 'x', [], {}, { allplayers: 5 }, { allplayers: { x: null } }, { map: { phase: 'live' }, round: { phase: 'live' }, allplayers: { [id(1)]: { team: 'T', state: 'x' }, constructor: { state: { round_kills: 5 } } } }]) expect(play(bad as object), JSON.stringify(bad)).toEqual([]);
  });
});

describe('moments for the view that saves them', () => {
  async function mk() {
    const { app, db } = await setup(), pd = newToken(); db.createViewer('PD', pd.hash, null, null, 'x');
    const auth = { authorization: 'Bearer ' + pd.token }, get = (query = '', headers = auth) => app.inject({ url: '/api/observer/moments' + query, headers });
    const file = (await app.inject({ url: '/api/observer/file', headers: auth })).body, key = /"token" "([^"]+)"/.exec(file)![1]!;
    const game = (body: object) => app.inject({ method: 'POST', url: '/api/observer', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ ...body, auth: { token: key } }, null, '\t\t') });
    return { app, db, get, game, file };
  }
  it('asks CS2 for the rounds and everybody’s kills', async () => {
    const { file } = await mk();
    for (const k of ['provider', 'player_id', 'map', 'round', 'allplayers_id', 'allplayers_state']) expect(file).toContain(`"${k}" "1"`);
  });
  it('answers a waiting view at once, under the name of the player here', async () => {
    const m = await mk(), p = m.db.createPlayer('P1', newToken().hash);
    const { on, last } = (await m.get()).json(); expect(on).toBe(false);
    const held = m.get('?after=' + last); await sleep(30); const at = Date.now();
    expect((await m.game(report({ kills: { 1: 5 } }))).statusCode).toBe(200);
    const r = (await held).json();
    expect(Date.now() - at).toBeLessThan(200);
    expect(r).toMatchObject({ on: true, moments: [{ kind: 'ace', name: 'P1', stream: p.stream }] });
    expect(r.last).toBe(r.moments[0].id); expect(r.last).toBeGreaterThan(last);
    expect(JSON.stringify(r)).not.toContain(id(1));
    for (const q of ['', '?after=']) expect((await m.get(q)).json().moments).toEqual([]);   // a view that starts now has missed it
  });
  it('and the rounds, for a recording that marks them', async () => {
    const m = await mk(), last = (await m.get()).json().last, at = (phase: string, round: number, map = 'live') => m.game({ map: { phase: map, round }, round: { phase } });
    await at('live', 0, 'warmup'); await at('freezetime', 4);
    const held = m.get(`?after=${last}&rounds=1`); await sleep(30); await at('live', 4);
    const r = (await held).json();
    expect(r.moments).toEqual([{ id: expect.any(Number), kind: 'round', n: 5, ago: expect.any(Number) }]); expect(r.moments[0].ago).toBeLessThan(200);
    await at('live', 4); await at('over', 5); await at('live', 5);
    expect((await m.get(`?after=${r.last}&rounds=1`)).json().moments.map((x: any) => x.n)).toEqual([6]);
    await m.game(report({ kills: { 1: 5 } }));
    expect((await m.get(`?after=${last}`)).json().moments.map((x: any) => x.kind)).toEqual(['ace']);   // a view that didn't ask
  });
  it('and nobody without PD access', async () => {
    const m = await mk();
    expect((await m.app.inject({ url: '/api/observer/moments' })).statusCode).toBe(403);
    expect((await m.get('', { authorization: 'Bearer ' + newToken().token })).statusCode).toBe(403);
  });
});
