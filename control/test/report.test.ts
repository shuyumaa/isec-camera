import { describe, expect, it } from 'vitest';
import { matchday } from './fake-isec.js';

type M = Awaited<ReturnType<typeof matchday>>;
const MIN = 60_000;
/** A match on station 1, and a clock that the report goes by. */
async function mk() {
  const m = await matchday([]), kid = m.player('M1-A1'), other = m.player('M1-B1');
  let now = Date.now();
  const live = (p = kid) => { void m.ctx.direct.poll({ stream: p.stream, player: p.id, tab: 't', start: true, have: [] }); };
  const pass = (ms: number) => { for (const end = now + ms; now < end;) { now += 1000; m.ctx.reports.tick(now); } };
  m.ctx.reports.tick(now);
  return { ...m, kid, other, live, pass, off: (p = kid) => m.ctx.direct.leave(p.stream, 't'),
    sent: (over: object = {}, p = kid) => m.ctx.reports.sent(p, { width: 1280, height: 720, fps: 30, kbps: 2400, relay: false, ...over }) };
}
const report = async (m: M, id = 'm1') => (await m.admin('GET', `/api/matches/${id}/report`)).json().players as any[];

describe('the report on a match', () => {
  it('says how long each camera was on air, how often it went off and for how long', async () => {
    const m = await mk();
    m.pass(5 * MIN);                       // nobody is live yet: that is no dropout
    m.live(); m.live(m.other); m.pass(10 * MIN);
    m.off(); m.pass(2 * MIN); m.live(); m.pass(5 * MIN);
    m.off(); m.pass(5000); m.live(); m.pass(MIN);    // a page that was reloaded
    m.off(); m.off(m.other); m.pass(30 * MIN);       // over, and never back
    const [first, second] = await report(m);
    expect(first).toMatchObject({ name: 'A1', seat: 'M1-A1', team: 'alpha High', live: 16 * MIN, offs: 1, off: 2 * MIN, trouble: ['off'] });
    expect(second).toMatchObject({ name: 'B1', seat: 'M1-B1', live: 18 * MIN + 5000, offs: 0, off: 0, trouble: [] });
    expect(await report(m)).toHaveLength(2);
  });
  it('sums up what was sent and what held it back, and leaves out the time nobody watched', async () => {
    const m = await mk();
    m.live(); m.pass(1000);
    for (let i = 0; i < 8; i++) m.sent();
    for (let i = 0; i < 2; i++) m.sent({ fps: 10, kbps: 400, width: 640, height: 360, why: 'upload', relay: true });
    m.sent({ kbps: 0, fps: 30 });
    for (let i = 0; i < 3; i++) m.ctx.reports.repaired(m.kid.stream);
    expect((await report(m))[0]).toMatchObject({ fps: 26, slow: .2, kbps: 2000, width: 1280, height: 720, relay: .2, why: { upload: .2 }, repairs: 3, trouble: ['breaks', 'slow', 'upload'] });
  });
  it('points out who was gone long before the others', async () => {
    const m = await mk();
    m.live(); m.live(m.other); m.pass(MIN); m.off(); m.pass(4 * MIN);
    expect((await report(m))[0]).toMatchObject({ early: 4 * MIN, trouble: [] });
    m.pass(2 * MIN);
    expect((await report(m))[0]).toMatchObject({ offs: 0, early: 6 * MIN, trouble: ['gone'] });
  });
  it('has no numbers for a camera nobody watched', async () => {
    const m = await mk();
    m.live(); m.pass(MIN);
    expect((await report(m))[0]).toMatchObject({ live: MIN, fps: null, kbps: null, relay: null, trouble: [] });
  });
  it('goes on after a restart, and says when a player had the same trouble before', async () => {
    const m = await mk();
    m.live(); m.pass(MIN); m.off(); m.pass(MIN); m.live(); m.pass(MIN);
    m.ctx.reports.flush();
    const row = m.db.reports('m1')[0]!;
    m.db.saveReport('m0', row.who, row.at - 1, row.report);
    m.db.saveReport('m00', 'someone', row.at - 1, row.report);
    expect((await report(m))[0]).toMatchObject({ offs: 1, again: 1 });
  });
  it('is there for admins only, and listed with the match', async () => {
    const m = await mk(), listed = async () => (await m.admin('GET', '/api/matches')).json().matches.find((x: any) => x.id === 'm1').report;
    expect(await listed()).toBe(false);
    m.live(); m.pass(MIN);
    expect(await listed()).toBe(true);
    expect((await m.app.inject({ url: '/api/matches/m1/report' })).statusCode).toBe(401);
    expect((await m.admin('GET', '/api/matches/nothing/report')).statusCode).toBe(404);
  });
  it('is deleted after 90 days', async () => {
    const m = await mk();
    m.live(); m.pass(MIN); m.ctx.reports.flush();
    m.ctx.history.sweep(Date.now() + 91 * 24 * 60 * MIN);
    expect(m.db.reports('m1')).toEqual([]);
  });
});
