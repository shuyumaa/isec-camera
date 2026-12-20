// End-to-end: real Compose stack (Caddy tls internal + MediaMTX + control), Chromium with a fake 4K camera.
// Run: node e2e/stack.e2e.cjs   (stack must be up: see e2e/run.sh)
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const BASE = 'https://localhost';
const P = ['compose', '--env-file', 'e2e/.env.test', '-p', 'isec-e2e'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
function totp(secret) {
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const key = [];
  for (const c of secret) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { key.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', Buffer.from(key)).update(msg).digest(); const o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
async function until(fn, ms = 30000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + what); await sleep(500); }
}
let step = 0; const ok = m => console.log(`ok ${++step} - ${m}`);

(async () => {
  const user = 'e2e' + crypto.randomBytes(3).toString('hex');
  const out = execFileSync('docker', [...P, 'exec', '-T', 'control', 'node', '--disable-warning=ExperimentalWarning', 'dist/cli.js', 'create-admin', user], { input: 'e2e-password-123\n' }).toString();
  const secret = /secret: ([A-Z2-7]+)/.exec(out)[1];
  ok('admin created via CLI');

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/login');
  await page.fill('input[name=username]', user); await page.fill('input[name=password]', 'e2e-password-123'); await page.fill('input[name=totp]', totp(secret));
  const [resp] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/login') && r.request().method() === 'POST'), page.click('button[type=submit]')]);
  if (resp.status() !== 303) throw new Error('login status ' + resp.status() + ' ' + (await page.content()).slice(0, 300));
  await page.waitForURL(BASE + '/');
  const csrf = await page.getAttribute('meta[name=csrf]', 'content');
  const api = async (path, body) => { const r = await page.request.post(BASE + path, { data: body, headers: { 'x-csrf': csrf, origin: BASE } }); assert.ok(r.ok(), `${path} ${r.status()}`); return r.json(); };
  ok('admin login with password + TOTP');

  const a = await api('/api/players', { name: 'E2E Player' });
  const b = await api('/api/players', { name: 'Other Player' });
  const vAll = await api('/api/viewers', { name: 'PD' });
  const vB = await api('/api/viewers', { name: 'PD-b', stream: b.player.stream });
  ok('players + viewer tokens created');

  const cam = await ctx.newPage();
  cam.on('console', m => { if (m.type() === 'error') console.log('  [player console]', m.text()); });
  await cam.goto(a.link);
  await until(async () => (await cam.locator('#go').isEnabled()), 15000, 'camera ready');
  assert.equal(new URL(cam.url()).hash, '', 'token stripped from address bar');
  await cam.click('#go');
  await until(async () => (await cam.locator('#state').getAttribute('data-state')) === 'live', 20000, 'player live');
  ok('player page publishes via WHIP');

  const status = await until(async () => { const s = await (await page.request.get(BASE + '/api/status')).json(); const p = s.players.find(x => x.stream === a.player.stream); return p?.live?.packaging && p.live.width ? p : null; }, 30000, 'admin sees live + packaging');
  console.log(`  live: ${status.live.codec} ${status.live.width}x${status.live.height}@${status.live.fps} ${status.live.bitrateKbps}kbps`);
  assert.equal(status.live.codec, 'H264');
  assert.equal(Math.min(status.live.width, status.live.height), 1080, 'default quality is 1080p even on a 4K-capable camera');
  ok('admin status shows live H.264 stream being packaged');

  const req = ctx.request;
  const base = `${vAll.base}${a.player.stream}/`;
  const pl = await until(async () => { const r = await req.get(base + 'index.m3u8'); const t = r.ok() && await r.text(); return t && (t.match(/seg_\d+\.ts/g) || []).length >= 2 ? t : null; }, 40000, 'HLS playlist');
  const keyUri = /URI="(key\/[a-f0-9]{32})"/.exec(pl)[1];
  const iv = Buffer.from(/IV=0x([0-9a-fA-F]{32})/.exec(pl)[1], 'hex');
  const seg = /(seg_\d+\.ts)/.exec(pl)[1];
  const key = await (await req.get(base + keyUri)).body();
  const enc = await (await req.get(base + seg)).body();
  assert.equal(key.length, 16);
  const d = crypto.createDecipheriv('aes-128-cbc', key, iv); const plain = Buffer.concat([d.update(enc), d.final()]);
  assert.equal(plain[0], 0x47); assert.notEqual(enc[0] === 0x47 && enc[188] === 0x47, true);
  // Probe inside the control container (it ships ffprobe), so the host needs no ffmpeg or temp file.
  const probe = execFileSync('docker', [...P, 'exec', '-T', 'control', 'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: plain }).toString().trim();
  console.log('  decrypted segment:', probe);
  assert.match(probe, /^h264,/);
  ok('PD URL: encrypted playlist + key + segment decrypt to valid H.264 TS');

  const playlist = await req.get(`${BASE}/lineup/${vB.token}/index.m3u`);
  assert.equal(playlist.status(), 200);
  const channels = await playlist.text();
  assert.ok(channels.includes(b.player.stream) && !channels.includes(a.player.stream));
  const second = await ctx.newPage();
  await second.goto(b.link);
  await second.selectOption('#quality', 'sd');
  await second.click('#go');
  const gridAccess = await api('/api/viewers', { name: 'Grid access' });
  const grid = await ctx.newPage();
  await grid.goto(`${BASE}/grid/#${gridAccess.token}`);
  await until(() => grid.evaluate(() => [...document.querySelectorAll('video')].filter(video => video.currentTime > 0).length === 2), 35000, 'grid playing');
  assert.equal(new URL(grid.url()).hash, '');
  await api(`/api/viewers/${gridAccess.viewer.id}/revoke`, {});
  await until(async () => (await grid.locator('video').count()) === 0, 10000, 'grid stops on revoke');
  assert.equal((await req.get(`${BASE}/lineup/${gridAccess.token}/index.m3u`)).status(), 403);
  await grid.close();
  await second.close();
  ok('PD lineup playlist respects scope, live grid plays encrypted HLS and closes on revocation');

  const st = async (u) => (await req.get(u)).status();
  assert.equal(await st(`${BASE}/hls/${'A'.repeat(43)}/${a.player.stream}/index.m3u8`), 403);
  assert.equal(await st(`${vB.base}${a.player.stream}/index.m3u8`), 403);
  assert.equal(await st(`${vB.base}${a.player.stream}/${keyUri}`), 403);
  assert.equal(await st(`${BASE}/hls/${a.player.stream}/index.m3u8`), 404);
  assert.equal(await st(`${vAll.base}${a.player.stream}/../../etc/passwd`), 404);
  assert.equal(await st(`${BASE}/internal/hls-auth/x/y`), 404);
  ok('HLS auth: wrong/other-stream/missing viewer tokens and traversal rejected');

  const bad = await req.post(`${BASE}/live/${a.player.stream}/whip`, { headers: { 'content-type': 'application/sdp', authorization: 'Bearer ' + 'x'.repeat(43) }, data: 'v=0\r\n' });
  assert.ok([400, 401].includes(bad.status()), 'whip with bad token: ' + bad.status());
  ok('WHIP rejects a forged token');

  if (process.env.E2E_DEBUG) console.log(execFileSync('docker', [...P, 'exec', '-T', 'control', 'node', '-e', `fetch('http://mediamtx:9997/v3/paths/get/live/${a.player.stream}',{headers:{authorization:'Basic '+Buffer.from('control:'+process.env.HOOK_SECRET).toString('base64')}}).then(r=>r.text()).then(console.log)`]).toString());
  await api(`/api/players/${a.player.id}/revoke`, {});
  await until(async () => (await cam.locator('#state').getAttribute('data-state')) === 'error', 30000, 'player told link revoked');
  assert.equal(await st(base + 'index.m3u8'), 403);
  ok('revoking the player kicks the live session and blocks its HLS');

  // ISEC provisioning: a signed lineup creates seat players with links + QR codes
  const isecSecret = process.env.ISEC_SECRET || 'e2e_isec_secret_ddddddddddddddddddddddddddddddddddd';
  const lineup = JSON.stringify({ match: 'e2e', teams: { A: { slug: 'a', name: 'Alpha' }, B: { slug: 'b', name: 'Beta' } },
    players: [1, 2, 3, 4, 5].flatMap(o => [{ ref: `a${o}`, name: `A${o}`, side: 'A', order: o }, { ref: `b${o}`, name: `B${o}`, side: 'B', order: o }]) });
  const signedPut = async (path, body) => {
    const ts = String(Math.floor(Date.now() / 1000)), nonce = crypto.randomBytes(16).toString('base64url');
    const sig = crypto.createHmac('sha256', isecSecret).update(['PUT', path, ts, nonce, crypto.createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
    return req.put(BASE + path, { data: body, headers: { 'content-type': 'application/json', 'x-isec-timestamp': ts, 'x-isec-nonce': nonce, 'x-isec-signature': sig } });
  };
  const prov = await signedPut('/api/isec/v1/stations/1', lineup);
  assert.equal(prov.status(), 200, await prov.text());
  const seats = (await prov.json()).seats;
  assert.equal(seats.length, 10); assert.equal(seats[0].seat, 'M1-A1'); assert.match(seats[0].qr, /^<svg/);
  assert.equal((await req.put(BASE + '/api/isec/v1/stations/1', { data: lineup, headers: { 'content-type': 'application/json' } })).status(), 401);
  ok('ISEC signed lineup provisions 10 seats with links + QR; unsigned is refused');

  await browser.close();
  console.log(`\nall ${step} e2e checks passed`);
})().catch(e => { console.error('E2E FAILED:', e); process.exit(1); });
