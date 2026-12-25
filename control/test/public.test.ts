import { describe, it, expect } from 'vitest';
import { setup, ORIGIN } from './helpers.js';
import { newToken } from '../src/tokens.js';

describe('public routes', () => {
  it('GET /p/ serves the player page with strict CSP and no inline script', async () => {
    const { app } = await setup();
    const r = await app.inject({ url: '/p/' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-security-policy']).toMatch(/script-src 'self'/);
    expect(r.body).toMatch(/<script type="module" src="\/static\/player\.js/);
    expect(r.body).not.toMatch(/<script>(?!<\/script>)/);
    expect(r.headers['permissions-policy']).toMatch(/camera=\(self\)/);
  });
  it('shows Tally in the tab of every page', async () => {
    const { app } = await setup();
    for (const url of ['/login', '/p/', '/grid/']) {
      const hrefs = [...(await app.inject({ url })).body.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]* href="([^"]+)"/g)].map(m => m[1]!);
      expect(hrefs, url).toHaveLength(2);
      for (const href of hrefs) expect((await app.inject({ url: href })).headers['content-type'], href).toBe('image/png');
    }
  });
  it('serves whitelisted static assets with immutable caching and 404s anything else', async () => {
    const { app } = await setup();
    const ok = await app.inject({ url: '/static/player-core.js' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toMatch(/javascript/);
    for (const u of ['/static/../src/app.ts', '/static/%2e%2e/package.json', '/static/nope.js', '/static/'])
      expect((await app.inject({ url: u })).statusCode).toBe(404);
  });
  it('accepts sane player stats for a valid token and rejects junk', async () => {
    const { app, db } = await setup();
    const t = newToken(); const p = db.createPlayer('a', t.hash);
    const post = (payload: object) => app.inject({ method: 'POST', url: '/api/player/stats', headers: { origin: ORIGIN }, payload });
    expect((await post({ token: t.token, width: 3840, height: 2160, fps: 60 })).statusCode).toBe(204);
    expect(app.ctx.reported.get(p.stream)).toMatchObject({ width: 3840, height: 2160, fps: 60 });
    expect((await post({ token: t.token, width: 1e9, height: 2160, fps: 60 })).statusCode).toBe(400);
    expect((await post({ token: newToken().token, width: 1, height: 1, fps: 1 })).statusCode).toBe(404);
  });
  it('rejects oversized bodies', async () => {
    const { app } = await setup();
    const r = await app.inject({ method: 'POST', url: '/api/player/session', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ token: 'x'.repeat(20000) }) });
    expect(r.statusCode).toBe(413);
  });
});
