import { describe, it, expect } from 'vitest';
import { login, setup, ORIGIN } from './helpers.js';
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
  it('tells visitors of the home page to use their link, and shows nothing of the board', async () => {
    const { app } = await setup();
    const en = await app.inject({ url: '/' });
    expect(en.statusCode).toBe(200);
    expect(en.headers['cache-control']).toBe('no-store');
    expect(en.body).toContain('Scan your QR code or open your camera link');
    expect(en.body).toContain('/static/tally-wave.webp');
    expect(en.body).not.toMatch(/csrf|admin\.js|<form|<a |login/);
  });
  it('carries the ISEC copyright on every page but the live view, which goes on air', async () => {
    const { app, secret } = await setup(), { cookie } = await login(app, secret), line = `© ${new Date().getFullYear()} ISEC`;
    for (const url of ['/', '/login', '/p/', '/join/']) expect((await app.inject({ url })).body, url).toContain(line);
    for (const url of ['/', '/matches', '/settings', '/latency']) expect((await app.inject({ url, headers: { cookie } })).body, url).toContain(line);
    expect((await app.inject({ url: '/grid/' })).body).not.toContain('©');
  });
  it('gives Tally to its own pages only, not to the address bar or other sites', async () => {
    const { app } = await setup();
    const get = async (f: string, dest?: string, site?: string) => (await app.inject({ url: '/static/' + f, headers: { ...(dest && { 'sec-fetch-dest': dest }), ...(site && { 'sec-fetch-site': site }) } })).statusCode;
    expect(await get('tally-wave.webp', 'image', 'same-origin')).toBe(200);
    expect(await get('tally-wave.webp')).toBe(200);   // an old browser that doesn't say
    expect(await get('tally-wave.webp', 'document', 'none')).toBe(404);
    expect(await get('tally-wave.webp', 'image', 'cross-site')).toBe(404);
    expect(await get('tally-icon.png', 'image', 'none')).toBe(200);   // the browser fetches the tab's icon itself
  });
  it('shows Tally in the tab of every page', async () => {
    const { app } = await setup();
    for (const url of ['/', '/login', '/p/', '/grid/']) {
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
