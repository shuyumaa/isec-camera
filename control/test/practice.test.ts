import { describe, expect, it } from 'vitest';
import { sweep } from '../src/sweep.js';
import { seatLineup, seatName } from '../src/stations.js';
import { hashToken, newToken } from '../src/tokens.js';
import { ORIGIN, login, setup } from './helpers.js';
// @ts-expect-error plain JS
import { createTrouble } from '../public/practice-core.js';

async function mk() {
  const s = await setup(), { cookie, csrf } = await login(s.app, s.secret), headers = { cookie, origin: ORIGIN, 'x-csrf': csrf };
  return { ...s, headers, practice: (payload: object, h: object = headers) => s.app.inject({ method: 'POST', url: '/api/practice', headers: h as any, payload }) };
}

describe('practice players', () => {
  it('sit on a free station as two teams, and need no consent, check or photo', async () => {
    const m = await mk(), r = await m.practice({ station: 2 });
    expect(r.statusCode).toBe(200);
    const { players } = r.json();
    expect(players.map((p: any) => p.seat)).toEqual(['A', 'B'].flatMap(s => [1, 2, 3, 4, 5].map(n => `M2-${s}${n}`)));
    expect(new Set(players.map((p: any) => p.name)).size).toBe(10);
    const p = m.db.playerByTokenHash(hashToken(players[0].token))!;
    expect(p).toMatchObject({ seat: 'M2-A1', ref: null, team: 'Practice A', vpnOk: true });
    const poll = await m.app.inject({ method: 'POST', url: '/api/player/direct', headers: { origin: ORIGIN }, payload: { token: players[0].token, device: newToken().token, tab: 'tab-1', start: true, have: ['start'], renews: true } });
    expect(poll.statusCode).toBe(200);
    expect((await m.app.inject({ url: '/api/status', headers: m.headers })).json().stations).toEqual([expect.objectContaining({ n: 2, match: null, practice: true })]);
  });
  it('never take a station from a match, and leave when one comes', async () => {
    const m = await mk(), seat = { seat: seatName(3, 'A', 1), ref: 'ana', name: 'Ana', team: 'Lions' };
    seatLineup(m.ctx, 3, 'm1', [seat]);
    expect((await m.practice({ station: 3 })).statusCode).toBe(409);
    expect((await m.practice({ station: 3, end: true })).statusCode).toBe(200);
    expect(m.db.seatPlayers('M3-')).toHaveLength(1);                             // that match is not ours to end
    expect((await m.practice({ station: 4 })).statusCode).toBe(200);
    seatLineup(m.ctx, 4, 'm2', [{ ...seat, seat: 'M4-A1' }]);
    expect(m.db.seatPlayers('M4-').map(p => p.ref)).toEqual(['ana']);
  });
  it('move when it starts again elsewhere, end with it, and are cleared after a few hours', async () => {
    const m = await mk();
    await m.practice({ station: 1 }); await m.practice({ station: 2 });
    expect(m.db.stations().map(s => s.n)).toEqual([2]); expect(m.db.listPlayers()).toHaveLength(10);
    await m.practice({ station: 2, end: true });
    expect(m.db.stations()).toEqual([]); expect(m.db.listPlayers()).toEqual([]);
    await m.practice({ station: 5 }); sweep(m.ctx, Date.now() + 3 * 3600_000); expect(m.db.stations()).toHaveLength(1);
    sweep(m.ctx, Date.now() + 5 * 3600_000); expect(m.db.stations()).toEqual([]);
  });
  it('are left out of the match reports', async () => {
    const m = await mk(), { players } = (await m.practice({ station: 1 })).json(), p = m.db.playerByTokenHash(hashToken(players[0].token))!;
    m.ctx.direct.poll({ stream: p.stream, player: p.id, tab: 't', start: true, have: ['start'] });
    m.ctx.reports.tick(1000); m.ctx.reports.tick(2000); m.ctx.reports.flush();
    expect([...m.ctx.reports.has()]).toEqual([]);
  });
  it('are for signed-in admins, on a station that exists', async () => {
    const m = await mk();
    expect((await m.practice({ station: 1 }, { origin: ORIGIN })).statusCode).toBe(401);
    for (const bad of [{}, { station: 0 }, { station: 10 }, { station: '1' }]) expect((await m.practice(bad)).statusCode).toBe(400);
    expect((await m.app.inject({ url: '/practice' })).statusCode).toBe(303);
    expect((await m.app.inject({ url: '/practice', headers: m.headers })).body).toContain('Start practice');
  });
});

describe('random trouble', () => {
  it('hits somebody new now and then, never more than two at once, and passes by itself', () => {
    const next = createTrouble(['a', 'b', 'c', 'd']), now = new Map<string, string>(); let most = 0, started = 0; const kinds = new Set<string>();
    for (let t = 0; t < 600; t++) {
      for (const { who, what } of next(t * 1000)) { if (what) { expect(now.has(who)).toBe(false); started++; kinds.add(what); now.set(who, what); } else now.delete(who); }
      most = Math.max(most, now.size);
    }
    expect(most).toBeLessThanOrEqual(2); expect(started).toBeGreaterThan(12); expect([...kinds].sort()).toEqual(['off', 'slow']);
  });
});
