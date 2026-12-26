import { describe, expect, it } from 'vitest';
import { hashToken, newToken } from '../src/tokens.js';
import { matchday } from './fake-isec.js';

/** A PD access and what its views get. */
async function mk(scope: string | null = null) {
  const m = await matchday(), pd = newToken();
  const viewer = m.db.createViewer('PD', pd.hash, scope, null, 'x');
  const get = (url: string, token = pd.token) => m.app.inject({ url, headers: { authorization: 'Bearer ' + token } });
  const feed = async (seat: string) => (await get('/api/grid')).json().feeds.find((f: any) => f.seat === seat);
  return { ...m, pd, viewer, get, feed };
}

describe('the card on air for a camera without a picture', () => {
  it('has the player’s ISEC photo, which a browser may keep', async () => {
    const m = await mk(), f = await m.feed('M1-A1');
    expect(f.photo).toBe(m.isec.state.feed.teams[0].players[0].photo);
    const r = await m.get(`/api/grid/${f.stream}/photo?v=${f.photo}`);
    expect([r.statusCode, r.headers['content-type'], r.rawPayload.length]).toEqual([200, 'image/webp', 3]);
    expect(r.headers['cache-control']).toMatch(/immutable/);
    expect(r.headers.vary).toMatch(/Authorization/);
  });
  it('has none that ISEC hasn’t confirmed, and never one that an admin added', async () => {
    const m = await mk();
    m.isec.state.feed.teams[0].players[0].photoByTeam = true; m.isec.state.feed.version = 'v2'; await m.ctx.isec.sync();
    for (const seat of ['M1-A1', 'M1-A2']) {
      const f = await m.feed(seat);
      expect(f.photo, seat).toBeNull();
      expect((await m.get(`/api/grid/${f.stream}/photo`)).statusCode, seat).toBe(404);
    }
    const other = m.db.createPlayer('Host', newToken().hash);
    await m.upload(other.id);
    const f = (await m.get('/api/grid')).json().feeds.find((f: any) => f.name === 'Host');
    expect(f.photo).toBeNull();
    expect((await m.get(`/api/grid/${f.stream}/photo`)).statusCode).toBe(404);
  });
  it('goes only to an access that covers the player and still works', async () => {
    const m = await mk('M1'), one = newToken(), f = await m.feed('M1-A1'), url = `/api/grid/${f.stream}/photo`;
    m.db.createViewer('Other', one.hash, (await m.feed('M1-B1')).stream, null, 'x');
    expect((await m.get(url, one.token)).statusCode).toBe(403);
    expect((await m.get(url, newToken().token)).statusCode).toBe(403);
    expect((await m.app.inject({ url })).statusCode).toBe(403);
    expect((await m.get('/api/grid/nonsense/photo')).statusCode).toBe(403);
    expect(m.db.viewerAllows(hashToken(m.pd.token), f.stream)).toBe(true);
    m.db.revokeViewer(m.viewer.id);
    expect((await m.get(url)).statusCode).toBe(403);
  });
});
