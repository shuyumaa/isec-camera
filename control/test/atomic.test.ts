import { describe, it, expect } from 'vitest';
import { matchday } from './fake-isec.js';
import { openDb } from '../src/db.js';

type M = Awaited<ReturnType<typeof matchday>>;
/** A disk that fills up while this player is being saved. */
const failOn = (m: M, name: string) => m.db.raw.exec(`CREATE TRIGGER boom BEFORE INSERT ON players WHEN NEW.name='${name}' BEGIN SELECT RAISE(ABORT,'disk full'); END`);
const heal = (m: M) => m.db.raw.exec('DROP TRIGGER boom');
const board = (m: M) => m.db.listPlayers().map(p => `${p.name}|${p.id}`);

describe('saves happen whole or not at all', () => {
  it('adding several players leaves none behind when one fails', async () => {
    const m = await matchday(), before = board(m);
    failOn(m, 'A3');
    expect((await m.admin('POST', '/api/players/many', { refs: ['a1', 'a2', 'a3', 'a4'] })).statusCode).toBe(500);
    expect(board(m)).toEqual(before);
    heal(m);
    expect((await m.admin('POST', '/api/players/many', { refs: ['a1', 'a2', 'a3', 'a4'] })).json().ids).toHaveLength(4);
  });
  it('a lineup that fails half-way keeps the old one, its links and its live cameras', async () => {
    const m = await matchday();
    await m.admin('POST', '/api/settings/face', { mode: 'off' });
    const before = board(m), token = await m.token('M1-A1');
    expect((await m.poll(token)).statusCode).toBe(200);
    const [a] = m.isec.state.feed.teams; [a.players[0], a.players[6]] = [a.players[6], a.players[0]]; m.isec.state.feed.version = 'v2';
    await m.ctx.isec.sync();
    failOn(m, 'M1-A1 A7');
    expect((await m.admin('POST', '/api/stations/1', { action: 'seat', match: 'm1' })).statusCode).toBe(500);
    expect(board(m)).toEqual(before);
    expect(m.ctx.direct.online(m.player('M1-A1').stream)).toBeTruthy();
    heal(m);
    expect((await m.admin('POST', '/api/stations/1', { action: 'seat', match: 'm1' })).statusCode).toBe(200);
    expect(m.player('M1-A1').name).toBe('M1-A1 A7');
  });
  it('clearing a station that fails half-way clears nothing', async () => {
    const m = await matchday(), before = board(m);
    m.db.raw.exec("CREATE TRIGGER boom BEFORE DELETE ON stations BEGIN SELECT RAISE(ABORT,'disk full'); END");
    expect((await m.admin('POST', '/api/stations/1', { action: 'clear' })).statusCode).toBe(500);
    expect(board(m)).toEqual(before);
  });
  it('a transaction inside another belongs to the outer one', () => {
    const db = openDb(':memory:');
    expect(() => db.tx(() => { db.tx(() => db.setSetting('a', '1')); throw new Error('no'); })).toThrow('no');
    expect(db.setting('a')).toBeUndefined();
    expect(db.tx(() => { db.setSetting('a', '2'); return 7; })).toBe(7);
    expect(db.setting('a')).toBe('2');
  });
});
