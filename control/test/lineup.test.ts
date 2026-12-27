import { describe, expect, it } from 'vitest';
import { hashToken, newToken } from '../src/tokens.js';
import { ORIGIN, login, setup } from './helpers.js';
import { feedStatus, filterPlayers, fiveOf, covers, liveUrl, pdUrl, teamsOf, teamStreams } from '../public/board-core.js';
import { parseLink } from '../public/watch.js';
import { acquire } from '../public/player-core.js';

describe('PD access', () => {
  it('enforces the same player, station or full scope for the live view', async () => {
    const { app, db, secret } = await setup();
    const { cookie, csrf } = await login(app, secret);
    const create = (stream: string | null) => app.inject({ method: 'POST', url: '/api/viewers',
      headers: { cookie, origin: ORIGIN, 'x-csrf': csrf }, payload: { name: 'PD', stream } });
    const players = ['M1-A1', 'M1-B1', 'M2-A1'].map(seat => db.createSeatPlayer({
      seat, name: seat + ' · River', team: 'Alpha', ref: 'secret-ref', tokenHash: newToken().hash, tokenEnc: 'private',
    }));
    const [a,b,c] = players;
    const manual = db.createPlayer('Solo', newToken().hash);
    for (const scope of ['M9', 'M0', 'M1-', 'missing']) expect((await create(scope)).statusCode).toBe(400);
    for (const stream of [a.stream, 'M1', null]) {
      const { token, viewer } = (await create(stream)).json();
      const allowed = stream === null ? [a,b,c,manual] : stream === 'M1' ? [a,b] : [a];
      const grid = () => app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + token } });
      const response = await grid();
      expect(response.json().feeds).toEqual(allowed.map(p => ({ stream: p.stream,
        name: p.seat ? 'River' : 'Solo', seat: p.seat, team: p.team, muted: false, hidden: false, live: false, version: expect.any(String), endsIn: null, photo: null })));
      expect(response.body).not.toContain('secret-ref');
      for (const p of [...players,manual]) {
        expect(db.viewerAllows(hashToken(token), p.stream)).toBe(allowed.includes(p));
        expect(covers(viewer,p)).toBe(allowed.includes(p));
      }
      db.revokeViewer(viewer.id);
      expect((await grid()).statusCode).toBe(403);
      expect(db.viewerTokenEnc(viewer.id)).toBeUndefined();
    }
  });

  it('turns mics and cameras off for everyone, for signed-in admins only', async () => {
    const { app, db, secret, ctx } = await setup();
    const { cookie, csrf } = await login(app, secret);
    const [a, b] = ['A', 'B'].map(n => db.createPlayer(n, newToken().hash)) as [any, any], pd = newToken();
    db.createViewer('PD', pd.hash, null, null, 'x');
    const air = (payload: object, headers: Record<string, string> = { cookie, origin: ORIGIN, 'x-csrf': csrf }) => app.inject({ method: 'POST', url: '/api/players/air', headers, payload });
    const feeds = async () => (await app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + pd.token } })).json().feeds.map((f: any) => [f.muted, f.hidden, f.live]);
    for (const p of [a, b]) ctx.direct.poll({ stream: p.stream, player: p.id, tab: 't', start: true, have: ['start'] });
    expect((await air({ ids: [a.id], muted: true }, { authorization: 'Bearer ' + pd.token, origin: ORIGIN })).statusCode).toBe(401);
    for (const bad of [{}, { ids: [], muted: true }, { ids: ['x'], muted: true }, { ids: [a.id] }, { ids: [a.id], muted: 1 }, { ids: [a.id], muted: true, hidden: true }]) expect((await air(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    expect((await air({ ids: [a.id, b.id], muted: true })).statusCode).toBe(200);
    expect(await feeds()).toEqual([[true, false, true], [true, false, true]]);
    await air({ ids: [a.id], hidden: true }); await air({ ids: [b.id], muted: false });
    expect(await feeds()).toEqual([[true, true, false], [false, false, true]]);
    expect(db.isHidden(a.stream)).toBe(true);
  });

  it('excludes expired access and rejects invalid grid credentials even for signed-in admins', async () => {
    const { app, db, secret } = await setup();
    const { cookie } = await login(app, secret);
    const t = newToken();
    const v = db.createViewer('Expired', t.hash, null, Date.now()-1, app.ctx.box.seal(t.token));
    expect(db.listViewers()).toEqual([]);
    for (const authorization of ['', 'Bearer ' + t.token, 'Bearer ' + newToken().token]) {
      expect((await app.inject({ url: '/api/grid', headers: { cookie, authorization } })).statusCode).toBe(403);
    }
    expect((await app.inject({ url: '/api/viewers/' + v.id + '/token', headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ url: '/grid/' })).headers['permissions-policy']).toContain('camera=(), microphone=()');
  });

  it('rejects multibyte CSRF input cleanly', async () => {
    const { app, secret } = await setup();
    const { cookie, csrf } = await login(app, secret);
    const res = await app.inject({ method: 'POST', url: '/api/players', headers: { cookie, origin: ORIGIN },
      payload: { name: 'X', csrf: '界'.repeat(csrf.length) } });
    expect(res.statusCode).toBe(403);
  });

  it('allows 36 players to connect behind one NAT while throttling unknown links', async () => {
    const { app, db } = await setup();
    const open = (token: string) => app.inject({ method: 'POST', url: '/api/player/session', headers: { origin: ORIGIN }, payload: { token } });
    for (let i=0; i<30; i++) await open(newToken().token);
    expect((await open(newToken().token)).statusCode).toBe(429);
    for (let i=0; i<36; i++) {
      const t = newToken();
      db.createPlayer('P' + i, t.hash);
      expect((await open(t.token)).statusCode).toBe(200);
    }
  });
});

describe('match day monitoring', () => {
  it('judges a camera by its picture, and gives it time to start', () => {
    const live = { since: 0, views: 1, kbps: 5200, width: 1920, height: 1080, fps: 30 };
    const now = 20_000;
    expect(feedStatus(live,now)).toEqual({ label: 'Live', kind: 'live' });
    expect(feedStatus({ ...live, width: 854, height: 480 },now).label).toBe('Live');
    expect(feedStatus({ ...live, width: 480, height: 270 },now).label).toBe('Live');   // 360p during big movement
    expect(feedStatus({ ...live, width: 320, height: 180 },now).label).toBe('Low resolution');
    expect(feedStatus({ ...live, fps: 12 },now).label).toBe('Low frame rate');
    expect(['camera', 'upload', 'device'].map(why => feedStatus({ ...live, fps: 12, why },now).label)).toEqual(['Slow camera', 'Slow upload', 'Slow device']);
    expect(feedStatus({ ...live, why: 'upload' },now).label).toBe('Live');
    expect(feedStatus({ ...live, why: 'network' },now)).toMatchObject({ label: 'Unstable network', attention: true });   // the encoder can’t tell
    expect(feedStatus({ ...live, tools: true },now)).toEqual({ label: 'Developer tools open', kind: 'issue', attention: true });
    const { width, height, fps, ...silent } = live;
    expect(feedStatus(silent,1000).label).toBe('Live');
    expect(feedStatus(silent,now).label).toBe('No picture data');
    const players = [live,null,{ ...live, fps: 12 },null].map((info,i) => ({
      seat: i === 3 ? 'M2-A1' : 'M1-A' + (i+1), name: 'Player', team: 'Ice', live: info,
    }));
    const result = filterPlayers(players,now,'M1','ICE','attention');
    expect(result.counts).toEqual({ all: 3, live: 2, offline: 1, attention: 1 });
    expect(result.visible.map(({p}) => p.seat)).toEqual(['M1-A3']);
  });

  it('links one camera in the format the live view reads', () => {
    const { token } = newToken();
    const url = liveUrl(ORIGIN,token,'abcdefghijkl');
    expect(url).toBe(`${ORIGIN}/grid/#${token}/abcdefghijkl`);
    expect(parseLink(new URL(url).hash)).toEqual({ token, streams: ['abcdefghijkl'] });
  });

  it('respects an explicit 720p selection through camera fallback', async () => {
    const widths: number[] = [];
    await acquire(async c => {
      widths.push(c.video.width.ideal);
      if (widths.length === 1) throw { name: 'OverconstrainedError' };
      return {};
    }, {}, 'sd');
    expect(widths).toEqual([1280,1280]);
  });
});

describe('teams', () => {
  const p = (name: string, seat: string | null, team: string | null) => ({ name, seat, team, stream: name.padEnd(12, 'x').toLowerCase(), hidden: false });
  it('groups the sides of a match, and players added by hand by their team', () => {
    const all = [p('a', 'M1-A1', 'Lions'), p('b', 'M1-A2', 'Lions'), p('c', 'M1-B1', 'Lions'), p('d', 'M2-A1', 'Lions'), p('e', null, 'Bears'), p('f', null, null), p('g', null, 'Bears')];
    expect(teamsOf(all).map(t => [t.key, t.name, t.players.map(x => x.name).join('')])).toEqual([['M1-A', 'Lions', 'ab'], ['team Bears', 'Bears', 'eg']]);
  });
  it('shows five in order. A sixth takes over from someone hidden, whose place stays if nobody can', () => {
    const six = [...'abcdef'].map((n, i) => p(n, `M1-A${i + 1}`, 'Lions')), names = (l: any[]) => l.map(x => x.name).join('');
    expect(names(fiveOf(six))).toBe('abcde');
    six[1]!.hidden = true; expect(names(fiveOf(six))).toBe('acdef');
    six[2]!.hidden = true; expect(names(fiveOf(six))).toBe('abdef');
    expect(names(fiveOf(six.slice(0, 5)))).toBe('abcde');
  });
  it('makes links that the live view and the PD’s page read', () => {
    const { token } = newToken(), six = [...'abcdefg'].map(n => p(n, null, 'Lions'));
    const url = liveUrl(ORIGIN, token, teamStreams(teamsOf(six)[0]!));
    expect(parseLink(new URL(url).hash)).toEqual({ token, streams: six.slice(0, 6).map(x => x.stream) });
    expect(new URL(pdUrl(ORIGIN, token)).hash).toBe('#' + token);
  });
});
