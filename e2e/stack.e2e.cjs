// End-to-end: real Compose stack (Caddy tls internal + MediaMTX + control), Chromium with a fake 4K camera.
// Run: node e2e/stack.e2e.cjs   (stack must be up: see e2e/run.sh)
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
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
// MediaMTX's API is internal, so ask from inside the control container.
const mtx = path => JSON.parse(execFileSync('docker', [...P, 'exec', '-T', 'control', 'node', '-e', `fetch('http://mediamtx:9997${path}',{headers:{authorization:'Basic '+Buffer.from('control:'+process.env.HOOK_SECRET).toString('base64')}}).then(r=>r.text()).then(console.log)`]).toString());
const readers = () => mtx('/v3/webrtcsessions/list').items.filter(s => s.state === 'read').length;
/** One Binding request to the published port; resolves with the address STUN saw, or null. */
const stunMapped = () => new Promise(resolve => {
  const socket = dgram.createSocket('udp4'), id = crypto.randomBytes(12);
  const request = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]);
  const done = v => { clearTimeout(timer); socket.close(); resolve(v); };
  const timer = setTimeout(done, 1000, null);
  socket.on('message', m => done(m.readUInt16BE(0) === 0x0101 && m.subarray(8, 20).equals(id) && m.readUInt16BE(20) === 0x0020
    ? `${[...m.subarray(28, 32)].map((byte, i) => byte ^ request[4 + i]).join('.')}:${m.readUInt16BE(26) ^ 0x2112}` : null));
  socket.send(request, 3478, '127.0.0.1');
});
/** Ten more frames presented within 3 s: the picture is moving, not just on screen. */
const advancing = page => page.evaluate(() => new Promise(resolve => {
  const video = document.querySelector('video');
  if (!video) return resolve(false);
  let n = 0;
  const frame = () => ++n >= 10 ? resolve(true) : video.requestVideoFrameCallback(frame);
  video.requestVideoFrameCallback(frame);
  setTimeout(resolve, 3000, false);
}));
/** The grid names the path in use under the camera. */
const playsBy = (page, path) => until(async () => (await page.locator('figcaption small').textContent()) === path && advancing(page), 30000, 'plays by ' + path);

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
  // Keeps hold of the player page's connections, to count what it is really sending.
  await cam.addInitScript(() => {
    const Real = window.RTCPeerConnection, all = [];
    window.RTCPeerConnection = class extends Real { constructor(...args) { super(...args); all.push(this); } };
    window.connected = () => all.filter(pc => pc.connectionState === 'connected').length;
  });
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

  // ---- direct delivery ----
  const mapped = await until(stunMapped, 10000, 'STUN reply');
  console.log('  STUN mapped address:', mapped);
  assert.match(mapped, /^\d+\.\d+\.\d+\.\d+:[1-9]\d*$/);
  ok('STUN answers a Binding request on UDP 3478');

  const view = async (token, { stream, block = [] } = {}) => {
    const p = await ctx.newPage();
    for (const url of block) await p.route(url, route => route.abort());
    await p.goto(`${BASE}/grid/#${token}${stream ? '/' + stream : ''}`);
    return p;
  };
  const sending = () => cam.evaluate(() => window.connected());   // the upload, plus one per direct view
  const row = page.locator('#board tr', { hasText: 'E2E Player' }).locator('.status');
  const setDelivery = async (value) => {
    await until(async () => (await row.textContent()) !== 'Offline', 15000, 'admin board has a live camera');
    await page.click('#delivery');
    await page.check(`#delivery-dialog input[value=${value}]`);
    await page.click('#delivery-save');
    // With a camera live, the first click only arms the button.
    assert.match(await page.textContent('#delivery-save'), /^Switch \d+ live cameras?\?$/);
    await page.click('#delivery-save');
    await until(async () => !(await page.locator('#delivery-dialog').isVisible()), 10000, 'delivery saved');
    assert.equal((await (await page.request.get(BASE + '/api/status')).json()).delivery, value);
  };

  const vA = await api('/api/viewers', { name: 'PD-a', stream: a.player.stream });
  const relayOnly = await view(vA.token);
  await playsBy(relayOnly, 'Relay');
  await until(async () => readers() === 1, 10000, 'relay reader');
  assert.equal(await sending(), 1);
  await relayOnly.close();
  await until(async () => readers() === 0, 10000, 'relay reader gone');
  ok('through the server: the live view plays by the relay');

  // A browser without H.264: the server must pass its video on, never convert it.
  const vp8 = await api('/api/players', { name: 'VP8 Player' });
  const vp8Cam = await ctx.newPage();
  await vp8Cam.addInitScript(() => {
    const real = RTCRtpTransceiver.prototype.setCodecPreferences;
    RTCRtpTransceiver.prototype.setCodecPreferences = function (codecs) { return real.call(this, codecs.filter(c => c.mimeType === 'video/VP8')); };
  });
  await vp8Cam.goto(vp8.link);
  await until(async () => vp8Cam.locator('#go').isEnabled(), 15000, 'VP8 camera ready');
  await vp8Cam.click('#go');
  const vp8Row = page.locator('#board tr', { hasText: 'VP8 Player' }).locator('.status');
  await until(async () => (await vp8Row.textContent()) === 'No HLS (VP8)', 20000, 'board says No HLS (VP8)');
  const vp8View = await view(vAll.token, { stream: vp8.player.stream });
  await until(async () => advancing(vp8View), 20000, 'VP8 camera plays in the live view');
  const ffmpeg = execFileSync('docker', [...P, 'exec', '-T', 'control', 'ps', '-o', 'args']).toString().split('\n').filter(l => l.startsWith('ffmpeg'));
  assert.equal(ffmpeg.length, 1);   // the H.264 camera
  assert.match(ffmpeg[0], /-c:v copy/);
  assert.equal((await req.get(`${vAll.base}${vp8.player.stream}/index.m3u8`)).status(), 404);
  await vp8View.close();
  await vp8Cam.close();
  await api(`/api/players/${vp8.player.id}/revoke`, {});
  ok('the server decodes nothing: H.264 is copied to HLS, a VP8 camera plays in the live view without ffmpeg');

  await cam.evaluate(() => { window.notReloaded = true; });
  await setDelivery('both');
  const direct = await view(vA.token);
  await playsBy(direct, 'Direct');
  assert.equal(await sending(), 2);
  assert.equal(readers(), 0);
  assert.ok(await cam.evaluate(() => window.notReloaded), 'player page was not reloaded');
  ok('direct with server backup: a new live view plays direct from the running player page');

  // The blocks stay for the life of each page, so its background tries for a better path fail too.
  const relay = await view(vA.token, { block: ['**/api/direct/**'] });
  await playsBy(relay, 'Relay');
  await until(async () => readers() === 1, 10000, 'relay reader');
  const hls = await view(vA.token, { block: ['**/api/direct/**', '**/whep'] });
  await playsBy(hls, 'HLS');
  assert.equal(readers(), 1);
  assert.equal(await sending(), 2);
  await hls.close();
  ok('direct blocked: relay; direct and relay blocked: HLS');

  // Cut the pages off from the lineup first, so that only the server can end these two views.
  for (const p of [direct, relay]) await p.route('**/api/grid', route => route.abort());
  assert.equal(await sending(), 2);
  assert.equal(readers(), 1);
  const revokedAt = Date.now();
  await api(`/api/viewers/${vA.viewer.id}/revoke`, {});
  await until(async () => (await sending()) === 1 && readers() === 0, 10000, 'revoked views end on the sending side');
  console.log(`  revoked views ended in ${Date.now() - revokedAt} ms`);
  await direct.close();
  await relay.close();
  ok('revoking PD access ends a direct view and a relay view: player sends only the upload, MediaMTX has no reader');

  const single = await view(vAll.token, { stream: a.player.stream });
  await until(async () => (await advancing(single)) && (await sending()) === 2, 30000, 'single view plays direct');
  await setDelivery('direct');
  await until(async () => mtx('/v3/paths/list').items.length === 0 && mtx('/v3/webrtcsessions/list').items.length === 0, 15000, 'nothing left on the server');
  await until(async () => (await sending()) === 1, 10000, 'upload closed');
  assert.ok(await advancing(single), 'single view keeps advancing');
  await until(async () => [403, 404].includes((await req.get(`${vAll.base}${a.player.stream}/index.m3u8`)).status()), 15000, 'HLS off');
  await until(async () => (await row.textContent()) === 'Live', 20000, 'admin board says Live');
  assert.equal(mtx('/v3/paths/list').items.length, 0);
  assert.ok(await cam.evaluate(() => window.notReloaded), 'player page was not reloaded');
  ok('direct only: no paths or sessions on the server, single view keeps playing, HLS off, admin says Live');

  const takeover = await ctx.newPage();
  await takeover.goto(a.link);
  await until(async () => takeover.locator('#go').isEnabled(), 15000, 'second page ready');
  await takeover.click('#go');
  await until(async () => (await cam.locator('#msg').textContent()) === 'This link went live on another device. Press Go live to use this one.', 20000, 'replaced text');
  assert.equal(await cam.locator('#state').getAttribute('data-state'), 'idle');
  await takeover.close();
  await single.close();
  await cam.click('#go');
  await until(async () => (await cam.locator('#state').getAttribute('data-state')) === 'live', 20000, 'first page live again');
  ok('the same player link on a second page stops the first one, which says why');

  await setDelivery('server');
  await until(async () => { const s = await (await page.request.get(BASE + '/api/status')).json(); return s.players.find(x => x.stream === a.player.stream)?.live?.packaging; }, 30000, 'upload and HLS back');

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

  if (process.env.E2E_DEBUG) console.log(mtx(`/v3/paths/get/live/${a.player.stream}`));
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
