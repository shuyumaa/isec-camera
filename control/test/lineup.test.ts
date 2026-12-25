import { describe, expect, it } from 'vitest';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildInternal } from '../src/internal.js';
import { createPackager } from '../src/packager.js';
import { newToken } from '../src/tokens.js';
import { ORIGIN, login, setup } from './helpers.js';
import { feedStatus, filterPlayers, covers, liveUrl } from '../public/board-core.js';
import { parseLink } from '../public/watch.js';
import { acquire, ladderFor, QUALITY } from '../public/player-core.js';

describe('PD access', () => {
  it('enforces the same player, station or full scope for grid, playlist, segments and keys', async () => {
    const { app, db, secret } = await setup();
    const internal = await buildInternal(app.ctx);
    const { cookie, csrf } = await login(app, secret);
    const create = (stream: string | null) => app.inject({ method: 'POST', url: '/api/viewers',
      headers: { cookie, origin: ORIGIN, 'x-csrf': csrf }, payload: { name: 'PD', stream } });
    const players = ['M1-A1', 'M1-B1', 'M2-A1'].map(seat => db.createSeatPlayer({
      seat, name: seat + ' · River', team: 'Alpha', ref: 'secret-ref', tokenHash: newToken().hash, tokenEnc: 'private',
    }));
    const [a,b,c] = players;
    const manual = db.createPlayer('Solo', newToken().hash);
    const now = Date.now();
    app.ctx.lastPoll = now;
    app.ctx.live.set(a.stream, { since: now - 20000, bitrateKbps: 5200, bytesReceived: 100, codec: 'H264', packaging: true });
    for (const scope of ['M9', 'M0', 'M1-', 'missing']) expect((await create(scope)).statusCode).toBe(400);
    for (const stream of [a.stream, 'M1', null]) {
      const { token, viewer } = (await create(stream)).json();
      const allowed = stream === null ? [a,b,c,manual] : stream === 'M1' ? [a,b] : [a];
      const grid = () => app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + token } });
      const list = () => app.inject({ url: '/lineup/' + token + '/index.m3u' });
      const response = await grid();
      expect(response.json().feeds).toEqual(allowed.map(p => ({ stream: p.stream,
        name: p.name.replace(' · ', ' '), paths: p === a ? ['relay', 'hls'] : [] })));
      const playlist = await list();
      expect(playlist.headers['cache-control']).toContain('no-store');
      expect(playlist.body.split('\n').filter(line => line.startsWith('https:')))
        .toEqual(allowed.map(p => ORIGIN + '/hls/' + token + '/' + p.stream + '/index.m3u8'));
      expect(playlist.body).not.toContain('secret-ref');
      for (const p of [...players,manual]) {
        const auth = await internal.inject({ url: '/internal/hls-auth/' + token + '/' + p.stream });
        const key = await internal.inject({ url: '/internal/hlskey/' + token + '/' + p.stream + '/' + 'a'.repeat(32) });
        expect(auth.statusCode).toBe(allowed.includes(p) ? 200 : 403);
        expect(key.statusCode).toBe(allowed.includes(p) ? 404 : 403);
        expect(covers(viewer,p)).toBe(allowed.includes(p));
      }
      db.revokeViewer(viewer.id);
      expect((await grid()).statusCode).toBe(403);
      expect((await list()).statusCode).toBe(403);
      expect(db.viewerTokenEnc(viewer.id)).toBeUndefined();
    }
    await internal.close();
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
    expect((await app.inject({ url: '/lineup/' + t.token + '/index.m3u' })).statusCode).toBe(403);
    expect((await app.inject({ url: '/grid/' })).headers['permissions-policy']).toContain('camera=()');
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
  it('requires a nonempty recent playlist from the current publishing session', async () => {
    const { app, cfg } = await setup();
    const pk = createPackager({ cfg, keyring: app.ctx.keyring });
    const stream = 'abcdefghijkl', dir = join(cfg.hlsDir,stream), path = join(dir,'index.m3u8');
    mkdirSync(dir,{ recursive:true });
    expect(pk.playlistFresh(stream,0,Date.now())).toBe(false);
    writeFileSync(path,'#EXTM3U');
    const modified = statSync(path).mtimeMs;
    expect(pk.playlistFresh(stream,modified-1,modified+1000)).toBe(true);
    expect(pk.playlistFresh(stream,modified+1,modified+1000)).toBe(false);
    expect(pk.playlistFresh(stream,modified-1,modified+15000)).toBe(false);
  });

  it('identifies issues without counting ordinary startup as a stall', () => {
    const live = { since: 0, width: 1920, height: 1080, fps: 30, packaging: true, codec: 'H264' };
    const now = 20_000;
    expect(feedStatus({ ...live, packaging: false },1000).kind).toBe('pending');
    expect(feedStatus({ ...live, packaging: false },now).label).toBe('HLS stalled');
    expect(feedStatus({ ...live, height: 480 },now).label).toBe('Low resolution');
    expect(feedStatus({ ...live, fps: 12 },now).label).toBe('Low frame rate');
    expect(feedStatus({ ...live, width: undefined },now).label).toBe('Missing stats');
    const players = [live,null,{ ...live, fps: 12 },null].map((info,i) => ({
      seat: i === 3 ? 'M2-A1' : 'M1-A' + (i+1), name: 'Player', team: 'Ice', live: info,
    }));
    const result = filterPlayers(players,now,'M1','ICE','attention');
    expect(result.counts).toEqual({ all: 3, live: 2, offline: 1, attention: 2 });
    expect(result.visible.map(({p}) => p.seat)).toEqual(['M1-A2','M1-A3']);
  });

  it('says when a camera cannot be repackaged for HLS, and still counts it as live', () => {
    const live = { since: 0, bitrateKbps: 5200, codec: 'VP8', packaging: false, width: 1920, height: 1080, fps: 30 };
    expect(feedStatus(live,20_000)).toEqual({ label: 'No HLS (VP8)', kind: 'issue', attention: true });
    expect(feedStatus(live,1000).label).toBe('No HLS (VP8)');
    expect(filterPlayers([{ name: 'P', live }],20_000,'','','live').counts.live).toBe(1);
  });

  it('judges a direct camera by its picture, never by HLS it does not have', () => {
    const live = { since: 0, bitrateKbps: 5200, codec: '', packaging: false, direct: true, width: 1920, height: 1080, fps: 30 };
    const now = 20_000;
    expect(feedStatus(live,now)).toEqual({ label: 'Live', kind: 'live' });
    expect(feedStatus({ ...live, width: 640, height: 480 },now).label).toBe('Low resolution');
    expect(feedStatus({ ...live, fps: 12 },now).label).toBe('Low frame rate');
    const { width, height, fps, ...silent } = live;
    expect(feedStatus(silent,1000).label).toBe('Live');
    expect(feedStatus(silent,now).label).toBe('Missing stats');
    const players = [live,{ ...live, height: 480 },{ ...live, direct: undefined },null].map((info,i) => ({ name: 'Player ' + i, live: info }));
    const result = filterPlayers(players,now,'','','live');
    expect(result.counts).toEqual({ all: 4, live: 2, offline: 1, attention: 3 });
    expect(result.visible.map(({p}) => p.name)).toEqual(['Player 0','Player 1']);
  });

  it('links one camera in the format the live view reads', () => {
    const { token } = newToken();
    const url = liveUrl(ORIGIN,token,'abcdefghijkl');
    expect(url).toBe(`${ORIGIN}/grid/#${token}/abcdefghijkl`);
    expect(parseLink(new URL(url).hash)).toEqual({ token, stream: 'abcdefghijkl' });
  });

  it('respects an explicit 720p selection through camera fallback', async () => {
    expect(ladderFor('sd')).toEqual([QUALITY.sd]);
    const widths: number[] = [];
    await acquire(async c => {
      widths.push(c.video.width.ideal);
      if (widths.length === 1) throw { name: 'OverconstrainedError' };
      return {};
    }, {}, 'sd');
    expect(widths).toEqual([1280,1280]);
  });
});
