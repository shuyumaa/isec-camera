import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { newToken } from '../src/tokens.js';
import { matchday, result } from './fake-isec.js';
// @ts-ignore plain browser modules
import { feedStatus, filterPlayers, testedOf } from '../public/board-core.js';
// @ts-ignore
import { problemsIn } from '../public/rehearse.js';
// @ts-ignore
import { virtualCamera } from '../public/player-core.js';

const fine = { problems: [], width: 854, height: 480, fps: 30, kbps: 2400 };
async function kid() {
  const m = await matchday([result(.7)]), token = await m.token('M1-A1'), device = newToken().token;
  const begin = (d = device) => m.post('/api/player/test/begin', { token, device: d }), send = (report: unknown, d = device) => m.post('/api/player/test', { token, device: d, report });
  const board = async () => (await m.admin('GET', '/api/status')).json().players.find((p: any) => p.seat === 'M1-A1');
  return { ...m, link: token, device, begin, send, board };
}

describe('trying the setup before the match', () => {
  it('lends the relay to a player who has passed the check, and to nobody else', async () => {
    const m = await kid();
    expect((await m.begin()).statusCode).toBe(403);
    expect((await m.send(fine)).statusCode).toBe(403);
    await m.check(m.link, m.device);
    const { ice } = (await m.begin()).json();
    expect(ice).toHaveLength(1);
    expect(ice[0]).toMatchObject({ urls: m.cfg.turn, credential: expect.any(String) });
    expect((await m.begin(newToken().token)).statusCode).toBe(403);
    expect((await m.post('/api/player/test/begin', { token: newToken().token, device: m.device })).statusCode).toBe(404);
  });
  it('never gives the relay to a direct-only player or counts a relay test in that mode', async () => {
    const m = await kid(); await m.check(m.link, m.device);
    await m.send(fine);
    m.db.setSetting('direct-only', 'on');
    expect((await m.begin()).json()).toEqual({ directOnly: true, ice: [] });
    expect((await m.send(fine)).statusCode).toBe(409);
    expect((await m.board()).test).toBeNull();
  });
  it('tells the board how it went', async () => {
    const m = await kid(); await m.check(m.link, m.device);
    expect((await m.board()).test).toBeNull();
    expect((await m.send({ ...fine, problems: ['upload', 'mic'], camera: 'OBS Virtual Camera' })).statusCode).toBe(204);
    expect((await m.board()).test).toEqual({ ...fine, problems: ['upload', 'mic'], camera: 'OBS Virtual Camera', at: expect.any(Number) });
    await m.send(fine);
    expect((await m.board()).test).toEqual({ ...fine, at: expect.any(Number) });
  });
  it('refuses a report that makes no sense', async () => {
    const m = await kid(); await m.check(m.link, m.device);
    for (const bad of [null, {}, [], { ...fine, problems: 'none' }, { ...fine, problems: ['<b>'] }, { ...fine, problems: Array(9).fill('mic') }, { ...fine, width: -1 }, { ...fine, kbps: 'fast' }, { ...fine, camera: 'x'.repeat(500) }])
      expect((await m.send(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    expect((await m.board()).test).toBeNull();
    expect((await m.send({ problems: ['relay'], width: 640, height: 360 })).statusCode).toBe(204);   // nothing could be measured
  });
  it('forgets it after two days, and with the link', async () => {
    const m = await kid(); await m.check(m.link, m.device); await m.send(fine);
    const { id } = m.player('M1-A1');
    m.db.saveTest(id, JSON.stringify(fine), Date.now() - 49 * 3600_000);
    expect((await m.board()).test).toBeNull();
    m.db.saveTest(id, JSON.stringify(fine)); expect((await m.board()).test).not.toBeNull();
    await m.admin('POST', `/api/players/${id}/rotate`);   // the new link may go to someone else
    expect((await m.board()).test).toBeNull();
  });
  it('is still there after a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'isec-')), file = join(dir, 'a.db');
    try {
      const db = openDb(file), p = db.createPlayer('a', 'h'); db.saveTest(p.id, '{"a":1}'); db.raw.close();
      const again = openDb(file); expect(again.test(p.id)).toMatchObject({ report: '{"a":1}' }); again.raw.close();
    } finally { rmSync(dir, { recursive: true }); }
  });
});

describe('what the test finds', () => {
  const good = { fps: 30, light: '', mic: true, relay: true, available: 3000, target: 1200, loss: 0 };
  it('is happy with a good setup, and where a browser doesn’t tell', () => {
    expect(problemsIn(good)).toEqual([]);
    expect(problemsIn({ ...good, available: undefined, fps: undefined })).toEqual([]);
  });
  it.each([[{ available: 900 }, ['upload']], [{ loss: .05 }, ['network']], [{ fps: 12 }, ['camera']], [{ light: 'dark' }, ['light']], [{ mic: false }, ['mic']],
    [{ relay: false, available: undefined, loss: undefined }, ['relay']], [{ mic: false, available: 500, loss: .2 }, ['upload', 'network', 'mic']]])('%j', (over, found) => expect(problemsIn({ ...good, ...over })).toEqual(found));
});

describe('on the board', () => {
  const now = 1e12, test = { ...fine, at: now - 1000 }, bad = { ...test, problems: ['upload', 'mic'] };
  it('says before the match whose setup works', () => {
    expect(feedStatus(null, now, 'passed', null, test)).toEqual({ label: 'Tested', kind: 'offline', attention: false, done: true });
    expect(feedStatus(null, now, 'passed', null, bad)).toEqual({ label: 'Slow upload', kind: 'offline', attention: true, warn: true });
    expect(feedStatus(null, now, 'passed', null, null).label).toBe('Offline');
    expect(feedStatus(null, now, 'review', null, test).label).toBe('Needs a check');   // that comes first
    expect(feedStatus({ since: now, width: 854, height: 480, fps: 30 }, now, 'passed', null, bad).label).toBe('Live');   // what is on air counts, not yesterday's test
  });
  it('counts the ones on a station', () => {
    const p = (seat: string, over = {}) => ({ id: seat, name: seat, seat, live: null, check: 'passed', test: null, ...over });
    const all = [p('M1-A1', { test }), p('M1-A2', { test: bad }), p('M1-A3'), p('M1-B1', { live: { since: now } }), p('M2-A1', { test })];
    expect(testedOf(all, 1)).toEqual({ ok: 2, of: 4 });
    expect(filterPlayers(all, now, '', '', 'attention').visible.map((v: any) => v.p.id)).toEqual(['M1-A2']);
  });
});

describe('a camera that is a program', () => {
  it.each(['OBS Virtual Camera', 'OBS-Camera', 'ManyCam Virtual Webcam', 'Snap Camera', 'XSplit VCam', 'NDI Webcam Video 1', 'DroidCam Source 3', 'mmhmm Camera', 'v4l2loopback'])('%s is named', label => expect(virtualCamera(label)).toBe(label));
  it.each(['FaceTime HD Camera', 'HD Pro Webcam C920 (046d:082d)', 'Integrated Camera', 'camera2 1, facing front', 'Back Camera', 'Sean’s iPhone Camera', 'Logitech BRIO', 'Mobs Cam', '', undefined])('%s isn’t', label => expect(virtualCamera(label)).toBe(''));
  it('is shown to an admin while live, and beside the pictures of a check', async () => {
    const m = await matchday([]), token = await m.token('M1-A1'), device = newToken().token;
    const status = async () => (await m.admin('GET', '/api/status')).json();
    await m.post('/api/player/check/begin', { token, device, consent: m.consent(token, 'admin'), camera: 'OBS Virtual\u202e Camera' }).then(r => m.shoot(token, device, r.json().id, { 'x-ask': '1' }));
    const [c] = (await status()).checks;
    expect(c.camera).toBe('OBS Virtual Camera');
    await m.admin('POST', `/api/checks/${c.id}`, { action: 'approve' });
    void m.poll(token, device);
    const stats = { token, width: 854, height: 480, fps: 30 };
    expect((await m.post('/api/player/stats', { ...stats, camera: 7 })).statusCode).toBe(400);
    expect((await m.post('/api/player/stats', { ...stats, camera: 'OBS Virtual Camera' })).statusCode).toBe(204);
    expect((await status()).players.find((p: any) => p.seat === 'M1-A1').live.camera).toBe('OBS Virtual Camera');
    await m.post('/api/player/stats', stats);
    expect((await status()).players.find((p: any) => p.seat === 'M1-A1').live.camera).toBeUndefined();
  });
  it('shows an admin who has developer tools open while live, and keeps it in the history', async () => {
    const m = await matchday([]), token = await m.token('M1-A1'), device = newToken().token, stats = { token, width: 854, height: 480, fps: 30 };
    m.ctx.faces.setMode('off');
    void m.poll(token, device);
    const live = async () => (await m.admin('GET', '/api/status')).json().players.find((p: any) => p.seat === 'M1-A1').live;
    const noted = async () => (await m.admin('GET', '/api/history')).json().entries.filter((e: any) => /developer tools/i.test(e.text));
    expect((await m.post('/api/player/stats', { ...stats, tools: 'yes' })).statusCode).toBe(400);
    for (let i = 0; i < 3; i++) expect((await m.post('/api/player/stats', { ...stats, tools: true })).statusCode).toBe(204);
    expect((await live()).tools).toBe(true);
    expect(await noted()).toMatchObject([{ who: m.db.playerByStream(m.db.seatStream('M1-A1'))!.name, text: 'Opened developer tools while live' }]);
    await m.post('/api/player/stats', stats);
    expect((await live()).tools).toBeUndefined();
    expect(await noted()).toHaveLength(1);
  });
});
