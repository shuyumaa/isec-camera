import { describe, expect, it } from 'vitest';
import { matchday, result } from './fake-isec.js';
import { KEEP_MS } from '../src/history.js';
import { newToken } from '../src/tokens.js';

type M = Awaited<ReturnType<typeof matchday>>;
const lines = async (m: M, q = '') => (await m.admin('GET', '/api/history' + q)).json().entries as { id: number; at: number; who: string; text: string }[];
const texts = async (m: M) => (await lines(m)).map(e => e.text);

describe('what admins did', () => {
  it('says who did what to whom, newest first', async () => {
    const m = await matchday([]), kid = m.player('M1-A1'), own = (await m.admin('POST', '/api/players', { name: 'Guest' })).json().player;
    await m.admin('POST', `/api/players/${kid.id}/allow`);
    await m.admin('POST', `/api/players/${kid.id}/recheck`);
    await m.admin('POST', `/api/players/${kid.id}/vpn`, { allow: true });
    await m.admin('POST', '/api/players/air', { ids: [kid.id, own.id], muted: true });
    await m.admin('POST', '/api/players/air', { ids: [kid.id], hidden: true });
    await m.admin('POST', `/api/players/${own.id}/rotate`);
    await m.admin('POST', `/api/players/${own.id}/revoke`);
    await m.admin('POST', '/api/settings/vpn', { block: false });
    await m.admin('POST', '/api/stations/1', { action: 'end' });
    await m.admin('POST', '/api/stations/1', { action: 'clear' });
    const all = await lines(m);
    expect(all.every(e => e.who === 'sean' && Math.abs(Date.now() - e.at) < 10_000)).toBe(true);
    expect(all.map(e => e.text)).toEqual(['Cleared station 1 (m1)', 'Stopped the cameras on station 1', 'Allowed VPNs for everyone', 'Removed Guest', 'Replaced the camera link of Guest',
      'Hid the camera of M1-A1 A1', 'Muted M1-A1 A1, Guest', 'Allowed a VPN for M1-A1 A1', 'Asked M1-A1 A1 to check in again', 'Skipped the check of M1-A1 A1', 'Added Guest',
      'Put alpha High vs beta High on station 1 (empty to m1)', 'Signed in']);
  });
  it('keeps the answer to a check', async () => {
    const m = await matchday([result(.1), result(.1)]), token = await m.token('M1-A1'), d = newToken().token;
    for (const [action, said] of [['refuse', 'Refused M1-A1 A1'], ['retry', 'Gave M1-A1 A1 more tries']] as const) {
      await m.ask(token, d);
      const c = m.db.checks(m.player('M1-A1').id)[0]!;
      await m.admin('POST', `/api/checks/${c.id}`, { action });
      expect((await texts(m))[0]).toBe(said);
      if (action === 'refuse') await m.admin('POST', `/api/checks/${c.id}`, { action: 'retry' });
    }
    await m.ask(token, d);
    await m.admin('POST', `/api/checks/${m.db.checks(m.player('M1-A1').id)[0]!.id}`, { action: 'approve' });
    expect((await texts(m))[0]).toBe('Approved M1-A1 A1');
  });
  it('says who saw a camera link or a PD token, once every ten minutes, and never what it was', async () => {
    const m = await matchday(), kid = m.player('M1-B1'), before = (await lines(m)).length;
    const { viewer, token } = (await m.admin('POST', '/api/viewers', { name: 'Main PD' })).json();
    for (let i = 0; i < 3; i++) { await m.admin('GET', `/api/players/${kid.id}/link`); await m.admin('GET', `/api/viewers/${viewer.id}/token`); }
    await m.admin('POST', `/api/viewers/${viewer.id}/revoke`);
    const all = await texts(m);
    expect(all.slice(0, all.length - before)).toEqual(['Revoked the PD access Main PD', 'Copied a link of the PD access Main PD', 'Opened the camera link of M1-B1 B1', 'Created the PD access Main PD']);
    const link = (await m.admin('GET', `/api/players/${kid.id}/link`)).json().link.split('#')[1];
    expect(JSON.stringify(await lines(m))).not.toMatch(new RegExp(`${token}|${link}`));
  });
  it('leaves out what didn’t happen', async () => {
    const m = await matchday(), before = await texts(m), gone = '00000000-0000-0000-0000-000000000000';
    await m.admin('POST', `/api/players/${gone}/revoke`); await m.admin('GET', `/api/players/${gone}/link`); await m.admin('POST', `/api/checks/${gone}`, { action: 'approve' });
    await m.admin('POST', '/api/players', { name: '' }); await m.admin('POST', '/api/stations/2', { action: 'end' }); await m.admin('POST', '/api/players/air', { ids: [gone], muted: true });
    expect(await texts(m)).toEqual(before);
  });
  it('is for admins, in pages, and gone after 90 days', async () => {
    const m = await matchday();
    expect((await m.app.inject({ url: '/api/history' })).statusCode).toBe(401);
    expect((await m.admin('GET', '/api/history?before=x')).statusCode).toBe(400);
    for (let i = 0; i < 120; i++) m.ctx.history.add('sean', `Did ${i}`);
    const first = await lines(m), next = await lines(m, `?before=${first.at(-1)!.id}`);
    expect([first.length, first[0]!.text, next[0]!.text]).toEqual([50, 'Did 119', 'Did 69']);
    m.ctx.history.sweep(Date.now() + KEEP_MS + 1000);
    expect(await lines(m)).toEqual([]);
  });
});
