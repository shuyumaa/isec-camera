import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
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
    expect(r.headers['permissions-policy']).toMatch(/camera=\(self\), microphone=\(self\)/);
  });
  it('tells visitors of the home page to use their link, and shows nothing of the board', async () => {
    const { app } = await setup();
    const en = await app.inject({ url: '/' });
    expect(en.statusCode).toBe(200);
    expect(en.headers['cache-control']).toBe('no-store');
    expect(en.body).toContain('Scan your QR code or open your camera link');
    expect(en.body).toContain('/static/tally-wave.webp');
    expect(en.body).not.toMatch(/csrf|admin\.js|<form|login/);
  });
  it('ends every page with the logo, the copyright and a way to ISEC, but not the live view, which goes on air', async () => {
    const { app, secret } = await setup(), { cookie } = await login(app, secret);
    const line = `© ${new Date().getFullYear()} International School Esports Committee. All rights reserved.`, link = '<a href="https://isec.net.cn/">ISEC home page</a>';
    const pages = [...['/', '/login', '/join/', '/p/'].map(url => ({ url, headers: {} })), ...['/', '/matches', '/settings', '/latency'].map(url => ({ url, headers: { cookie } }))];
    for (const page of pages) {
      const { body } = await app.inject(page);
      expect(body, page.url).toContain(line);
      expect(body, page.url).toContain('aria-label="ISEC"');
      expect(body.includes(link), page.url).toBe(page.url !== '/p/');   // nobody should leave a live camera by accident
    }
    expect((await app.inject({ url: '/grid/' })).body).not.toContain('©');
  });
  it('names every script a page needs up front, so that a browser doesn’t find them one after another', async () => {
    const { app, secret } = await setup(), { cookie } = await login(app, secret), file = (f: string) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
    for (const [url, one] of [['/p/', 'light.js'], ['/grid/', 'player-core.js'], ['/pd/', 'obs-core.js'], ['/login', 'otp-core.js'], ['/join/', 'otp-core.js'], ['/', 'board-core.js'], ['/settings', 'player-core.js'], ['/latency', 'watch.js']] as const) {
      const { body } = await app.inject({ url, headers: url === '/login' || url === '/p/' ? {} : { cookie } });
      const listed = [...body.matchAll(/<link rel="modulepreload" href="\/static\/([a-z0-9-]+\.js)">/g)].map(m => m[1]!), scripts = [...body.matchAll(/<script type="module" src="\/static\/([a-z0-9-]+\.js)">/g)].map(m => m[1]!);
      expect(listed, url).toContain(one);
      expect(new Set(listed).size, url).toBe(listed.length);
      const named = new Set([...listed, ...scripts]);
      for (const f of named) for (const [, dep] of file(f).matchAll(/^import .* from '\.\/([a-z0-9-]+\.js)';/gm)) expect([...named], `${url} ${f}`).toContain(dep);
    }
  });
  it('keeps the player’s page under 98 KiB, without what it loads later', async () => {
    const { app } = await setup(), { body } = await app.inject({ url: '/p/' });
    const files = [...new Set([...body.matchAll(/\/static\/([a-z0-9-]+\.(?:js|css))"/g)].map(m => m[1]!))];
    expect(files).toContain('setup.js'); expect(files).not.toContain('rehearse.js');
    expect(Buffer.byteLength(body) + files.reduce((n, f) => n + readFileSync(new URL('../public/' + f, import.meta.url)).length, 0)).toBeLessThanOrEqual(98 * 1024);
  });
  it('blocks copying on every page', async () => {
    const { app } = await setup();
    for (const url of ['/', '/login', '/p/', '/join/', '/pd/', '/grid/']) expect((await app.inject({ url })).body, url).toContain('/static/protect.js');
  });
  it('tells every crawler to stay away', async () => {
    const { app } = await setup();
    const r = await app.inject({ url: '/robots.txt' });
    expect(r.headers['content-type']).toMatch(/text\/plain/);
    expect(r.body).toBe('User-agent: *\nDisallow: /\n');
    expect((await app.inject({ url: '/' })).headers['x-robots-tag']).toMatch(/noindex.*noai/);
  });
  it('stops one address from flooding pages and files, but never the cameras behind it', async () => {
    const { app, db } = await setup(), t = newToken(); db.createPlayer('a', t.hash);
    const get = (remoteAddress: string) => app.inject({ url: '/robots.txt', remoteAddress }).then(r => r.statusCode);
    for (let i = 0; i < 3000; i++) await get('10.1.1.1');
    expect(await get('10.1.1.1')).toBe(429);
    expect(await get('10.1.1.2')).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/player/session', remoteAddress: '10.1.1.1', headers: { origin: ORIGIN }, payload: { token: t.token } })).statusCode).toBe(200);
  });
  it('gives Tally to its own pages only, not to the address bar or other sites', async () => {
    const { app } = await setup();
    const get = async (f: string, dest?: string, site?: string) => (await app.inject({ url: '/static/' + f, headers: { ...(dest && { 'sec-fetch-dest': dest }), ...(site && { 'sec-fetch-site': site }) } })).statusCode;
    expect(await get('tally-wave.webp', 'image', 'same-origin')).toBe(200);
    expect(await get('tally-wave.webp')).toBe(200);   // an old browser that doesn't say
    expect(await get('tally-wave.webp', 'document', 'none')).toBe(404);
    expect(await get('tally-wave.webp', 'image', 'cross-site')).toBe(404);
    expect(await get('isec-logo.svg', 'image', 'same-origin')).toBe(200);
    expect(await get('isec-logo.svg', 'document', 'none')).toBe(404);
    expect(await get('tally-icon.png', 'image', 'none')).toBe(200);   // the browser fetches the tab's icon itself
  });
  it('gives the admin pages’ scripts and styles to signed-in admins only', async () => {
    const { app, secret } = await setup(), { cookie } = await login(app, secret);
    const get = async (f: string, headers = {}) => (await app.inject({ url: '/static/' + f, headers })).statusCode;
    for (const f of ['admin.js', 'settings.js', 'matches.js', 'practice.js', 'practice-core.js', 'latency.js', 'card.js', 'admin.css']) { expect(await get(f), f).toBe(404); expect(await get(f, { cookie }), f).toBe(200); }
    for (const url of ['/', '/login', '/join/', '/p/', '/pd/', '/grid/', '/closed']) for (const [, f] of (await app.inject({ url })).body.matchAll(/"\/static\/([a-z0-9-]+\.(?:js|css))"/g)) expect(await get(f!), `${url} ${f}`).toBe(200);
    for (const later of ['rehearse.js', 'watchdog.js']) expect(await get(later), later).toBe(200);
  });
  it('gives scripts and styles to its pages, not to a tab of their own or another site', async () => {
    const { app } = await setup();
    const get = async (f: string, dest: string, site: string) => (await app.inject({ url: '/static/' + f, headers: { 'sec-fetch-dest': dest, 'sec-fetch-site': site } })).statusCode;
    for (const [f, dest] of [['player.js', 'script'], ['watchdog.js', 'worker'], ['style.css', 'style']] as const) {
      expect(await get(f, dest, 'same-origin'), f).toBe(200); expect(await get(f, 'document', 'none'), f).toBe(404); expect(await get(f, dest, 'cross-site'), f).toBe(404);
    }
  });
  it('strips comments and names from what browsers get, and keeps what each file offers', async () => {
    // @ts-expect-error plain JS
    const { small } = await import('../tools/minify.mjs');
    const js = await small('a.js', "// why\nimport { b } from './b.js';\n/** secret plan */\nconst longName = 1;\nexport const kept = () => longName + b;\n"), css = await small('a.css', '/* why */ .a { color: red; }');
    expect(js).not.toMatch(/why|secret|longName/); expect(js).toMatch(/\.\/b\.js/); expect(js).toMatch(/kept/); expect(css).not.toMatch(/why/);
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
