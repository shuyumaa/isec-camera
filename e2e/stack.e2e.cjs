// End-to-end: real Compose stack (Caddy tls internal + control + coturn), Chromium with a fake camera that can do 4K.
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
  for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + (typeof what === 'function' ? what() : what)); await sleep(500); }
}
let step = 0; const ok = m => console.log(`ok ${++step} - ${m}`);
/** One Binding request to the published port; resolves with the address STUN saw, or null. */
const stunMapped = port => new Promise(resolve => {
  const socket = dgram.createSocket('udp4'), id = crypto.randomBytes(12);
  const request = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]);
  const done = v => { clearTimeout(timer); socket.close(); resolve(v); };
  const timer = setTimeout(done, 1000, null);
  socket.on('message', m => done(m.readUInt16BE(0) === 0x0101 && m.subarray(8, 20).equals(id) && m.readUInt16BE(20) === 0x0020
    ? `${[...m.subarray(28, 32)].map((byte, i) => byte ^ request[4 + i]).join('.')}:${m.readUInt16BE(26) ^ 0x2112}` : null));
  socket.send(request, port, '127.0.0.1');
});
/** Ten more frames presented within 3 s: the picture is moving, not just on screen. */
const advancing = page => page.bringToFront().then(() => page.evaluate(() => new Promise(resolve => {   // behind another tab, Chromium may report no frames
  const video = document.querySelector('video');
  if (!video) return resolve(false);
  let n = 0;
  const frame = () => ++n >= 10 ? resolve(true) : video.requestVideoFrameCallback(frame);
  video.requestVideoFrameCallback(frame);
  setTimeout(resolve, 3000, false);
})));
(async () => {
  const user = 'e2e' + crypto.randomBytes(3).toString('hex');
  const out = execFileSync('docker', [...P, 'exec', '-T', 'control', 'node', '--disable-warning=ExperimentalWarning', 'dist/cli.js', 'create-admin', user], { input: 'e2e-password-123\n' }).toString();
  const secret = /secret: ([A-Z2-7]+)/.exec(out)[1];
  ok('admin created via CLI');

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--ignore-certificate-errors', '--remote-debugging-port=9334'] });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/login');
  await page.fill('input[name=username]', user); await page.fill('input[name=password]', 'e2e-password-123');
  // The last digit signs in, and an impatient Enter doesn't use the code twice.
  let sent = 0; page.on('request', r => { if (r.url().endsWith('/login') && r.method() === 'POST') sent++; });
  const [resp] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/login') && r.request().method() === 'POST'),
    page.locator('input[name=totp]').evaluate((f, code) => { f.value = `${code.slice(0, 3)} ${code.slice(3)}`; f.dispatchEvent(new InputEvent('input')); f.form.requestSubmit(); }, totp(secret))]);
  if (resp.status() !== 303) throw new Error('login status ' + resp.status() + ' ' + (await page.content()).slice(0, 300));
  await page.waitForURL(BASE + '/');
  assert.equal(sent, 1, 'the code is sent once');
  const csrf = await page.getAttribute('meta[name=csrf]', 'content');
  const api = async (path, body) => { const r = await page.request.post(BASE + path, { data: body, headers: { 'x-csrf': csrf, origin: BASE } }); assert.ok(r.ok(), `${path} ${r.status()}`); return r.json(); };
  ok('admin login with password + TOTP');

  const a = await api('/api/players', { name: 'E2E Player' });
  const b = await api('/api/players', { name: 'Other Player' });
  const access = (name, stream) => api('/api/viewers', { name, ...(stream ? { stream } : {}) });
  const vAll = await access('PD'), vB = await access('PD-b', b.player.stream);
  ok('players + PD access created');

  // Every page keeps hold of its connections, so a check can count and inspect them.
  await ctx.addInitScript(() => {
    const Real = window.RTCPeerConnection, all = [];
    window.RTCPeerConnection = class extends Real {
      // `via`: this page's network allows no direct path, only the relay on this port.
      constructor(config) {
        const { via } = window;
        const turn = s => {
          const urls = s.urls.filter(u => u.startsWith('turn') && u.endsWith(via.allow || via));
          // Offer UDP too, but route its packets to a socket that never answers.
          if (via.silentUdp && s.urls.some(u => u.endsWith('?transport=udp')))
            urls.unshift('turn:127.0.0.1:' + via.silentUdp + '?transport=udp');
          return { ...s, urls };
        };
        super(via ? { iceTransportPolicy: 'relay', iceServers: config.iceServers.map(turn).filter(s => s.urls.length) } : config);
        all.push(this);
      }
      close() { if (!window.tampered) super.close(); }
    };
    // `tone`: this page's mic hears a steady tone instead of the fake device's short beeps.
    const media = navigator.mediaDevices, real = media?.getUserMedia.bind(media);
    if (media) media.getUserMedia = async c => {
      const got = await real(c), old = window.tone && got.getAudioTracks()[0];
      if (old) { const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(), out = a.createMediaStreamDestination(); g.gain.value = .3; o.connect(g).connect(out); o.start(); old.stop(); got.removeTrack(old); got.addTrack(out.stream.getAudioTracks()[0]); }
      return got;
    };
    window.connections = () => all.filter(pc => pc.connectionState === 'connected'); window.opened = () => all.length;
  });
  const open = async (url, via) => {
    const p = await ctx.newPage();
    if (via === 'tone') { await p.addInitScript(() => { window.tone = true; }); via = undefined; }
    if (via) await p.addInitScript(v => { window.via = v; }, via);
    p.on('pageerror', e => console.log('  [page error]', e.message));
    await p.goto(url);
    return p;
  };
  const goLive = async (link, via) => {
    const p = await open(link, via);
    // The first time on this browser, setup comes first.
    await until(async () => (await p.locator('#setup .acts button').count()) || (await p.locator('#go').isEnabled()), 15000, 'page ready');
    if (await p.locator('#setup .acts button').count()) for (const step of ['welcome', 'place', 'ready']) await p.locator(`[data-step=${step}] #setup .acts button`).first().click({ timeout: 15000 });
    else await p.click('#go');
    await until(async () => (await p.locator('#state').getAttribute('data-state')) === 'live', 20000, 'player live');
    return p;
  };
  const view = (token, stream, via) => open(`${BASE}/grid/#${token}${stream ? '/' + stream : ''}`, via);
  const connected = p => p.evaluate(() => window.connections().length);
  const says = (p, selector, text, what) => until(async () => (await p.locator(selector).textContent()).includes(text), 20000, what);
  const live = async id => (await (await page.request.get(BASE + '/api/status')).json()).players.find(p => p.id === id)?.live;

  const cam = await goLive(a.link);
  assert.equal(new URL(cam.url()).hash, '', 'token stripped from address bar');
  assert.equal((await cam.locator('#msg').textContent()).trim(), '', 'live, and nothing to act on');
  assert.equal(await connected(cam), 0);
  await until(async () => (await live(a.player.id))?.views === 0, 10000, 'admin sees the camera');
  ok('player goes live and sends nothing until somebody watches');

  for (const port of [3478, 443]) {
    const mapped = await until(() => stunMapped(port), 10000, 'STUN reply on UDP ' + port);
    assert.match(mapped, /^\d+\.\d+\.\d+\.\d+:[1-9]\d*$/);
  }
  const { relayChecks } = await import('../deploy/watch.mjs');
  assert.deepEqual(await Promise.all(relayChecks('127.0.0.1')), ['', '', '']);
  ok('STUN answers on UDP 3478 and 443, and the monitor verifies both ports and TCP');

  const vGrid = await access('PD-grid', a.player.stream);   // not everyone: it would also open the cameras added below
  const grid = await view(vGrid.token);
  await until(() => advancing(grid), 30000, 'grid plays');
  assert.equal(new URL(grid.url()).hash, '');
  assert.equal(await connected(cam), 1);
  const wire = await cam.evaluate(async () => {
    const all = []; (await window.connections()[0].getStats()).forEach(r => all.push(r));
    const pair = all.find(r => r.type === 'candidate-pair' && r.nominated), transport = all.find(r => r.type === 'transport');
    const remote = all.find(r => r.id === pair.remoteCandidateId);
    return { dtls: transport.dtlsState, tls: transport.tlsVersion, srtp: transport.srtpCipher, type: remote.candidateType, codec: all.find(r => r.type === 'codec')?.mimeType };
  });
  console.log('  wire:', JSON.stringify(wire));
  assert.equal(wire.dtls, 'connected');
  assert.ok(wire.srtp, 'media is encrypted with SRTP');
  assert.notEqual(wire.type, 'relay');
  const seen = await until(async () => { const l = await live(a.player.id); return l?.views === 1 && l.kbps > 0 && l.width ? l : null; }, 30000, 'admin sees the view');
  assert.equal(Math.min(seen.width, seen.height), 480, 'default quality is 480p even on a 4K-capable camera');
  // Their mic arrives with the picture, silent until the PD asks for it.
  const voice = p => p.evaluate(async () => { let heard = 0; (await window.connections()[0].getStats()).forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'audio') heard = r.totalAudioEnergy; }); return heard; });
  assert.equal(await grid.locator('video').evaluate(v => v.muted), true, 'the grid starts silent');
  await grid.mouse.move(200, 200); await grid.click('.sound');
  await until(() => grid.locator('video').evaluate(v => !v.muted && !v.paused), 5000, 'sound on');
  await until(async () => (await voice(grid)) > 0, 15000, 'the mic is heard');   // Chromium counts only what it plays
  await cam.click('#mute');
  const quiet = await until(async () => { const before = await voice(grid); await sleep(1500); return (await voice(grid)) === before; }, 15000, 'muted');
  assert.ok(quiet); await cam.click('#mute');
  // Recording: into a real folder handle, in a file that plays back with both picture and sound.
  await grid.evaluate(() => { window.showDirectoryPicker = () => navigator.storage.getDirectory(); });
  await grid.mouse.move(220, 220); await grid.click('text=Record'); await sleep(4000); await grid.mouse.move(240, 240); await grid.click('text=Stop recording');
  const recordingStatus = grid.locator('#bar > div').filter({ has: grid.getByRole('button', { name: 'Record', exact: true }) }).getByRole('status');
  await until(async () => (await recordingStatus.textContent({ timeout: 1000 })) === 'Saved', 10000, 'recording saved');
  const tape = await grid.evaluate(async () => {
    const all = [];
    for await (const day of (await navigator.storage.getDirectory()).values()) for await (const f of day.values()) all.push(await f.getFile());
    const files = all.filter(f => !f.name.endsWith('.xml')), line = all.find(f => f.name.endsWith('.xml'));
    const v = document.createElement('video'), sound = await new AudioContext().decodeAudioData(await files[0].arrayBuffer());
    return { names: files.map(f => f.name), line: [line?.name, await line?.text()], size: files[0].size, seconds: sound.duration, loud: sound.getChannelData(0).some(x => Math.abs(x) > .01), plays: v.canPlayType(files[0].type) !== '' };
  });
  console.log('  recording:', JSON.stringify({ ...tape, line: tape.line[0] }));
  assert.equal(tape.names.length, 1); assert.match(tape.names[0], /^E2E Player \d\d-\d\d-\d\d\.(mp4|webm)$/);
  assert.ok(tape.size > 50_000 && tape.seconds > 3 && tape.loud, 'the file holds the picture and the voice');
  assert.match(tape.line[0], /^Timeline \d\d-\d\d-\d\d\.xml$/); assert.ok(tape.line[1].includes(tape.names[0]), 'the timeline has the recording');
  ok('the mic plays in the live view, mute silences it, and Record writes a file with both, and a timeline');

  // An ace in the game saves every camera, from before it until after.
  {
  const cfg = await (await ctx.request.get(BASE + '/api/observer/file', { headers: { authorization: 'Bearer ' + vGrid.token } })).text(), key = /"token" "([^"]+)"/.exec(cfg)[1];
  const round = async kills => assert.equal((await ctx.request.post(BASE + '/api/observer', { headers: { 'user-agent': 'Valve/Steam HTTP Client 1.0 (730)', 'content-type': 'application/json' },
    data: { map: { phase: 'live' }, round: { phase: 'live' }, allplayers: { '76561198000000001': { name: 'e2e player', team: 'T', state: { health: 100, round_kills: kills } } }, auth: { token: key } } })).status(), 200);
  await grid.mouse.move(200, 220); await grid.click('text=Clip reactions'); await round(4); await sleep(3000); await round(5);
  const clipStatus = grid.locator('#bar > div').filter({ has: grid.getByRole('button', { name: 'Stop clips' }) }).getByRole('status');
  await until(async () => /^Saved .* E2E Player ace$/.test(await clipStatus.textContent({ timeout: 1000 })), 20000, 'the clip of the ace');
  const made = await grid.evaluate(async () => { for await (const day of (await navigator.storage.getDirectory()).values()) for await (const d of day.values()) if (d.kind === 'directory') { const out = []; let line = false; for await (const f of d.values()) { if (f.name === 'Timeline.xml') { line = true; continue; } const file = await f.getFile(); out.push([f.name, (await new AudioContext().decodeAudioData(await file.arrayBuffer())).duration]); } return [d.name, out, line]; } });
  console.log('  clip:', JSON.stringify(made));
  assert.match(made[0], /^\d\d-\d\d-\d\d E2E Player ace$/); assert.ok(made[1].length >= 1 && made[2]);
  const secs = t => { const [h, m, s] = /(\d\d)-(\d\d)-(\d\d)/.exec(t).slice(1).map(Number); return h * 3600 + m * 60 + s; }, ace = secs(made[0]), files = made[1].map(([n, long]) => [secs(n) - ace, secs(n) - ace + long]);
  assert.ok(Math.min(...files.map(f => f[0])) <= -2 && Math.max(...files.map(f => f[1])) >= 7, 'from before the ace until after it');
  await grid.mouse.move(220, 220); await grid.click('text=Stop clips');
  }
  ok('an ace in the game saves a clip of every camera');

  // A slow test machine sends a worse picture, and the board has to say so, and why. No picture data or open developer tools is a failure.
  const { feedStatus } = await import('../control/public/board-core.js'), last = {};
  await until(async () => {
    last.live = await live(a.player.id) ?? null;
    last.said = (await page.locator('#board tr', { hasText: 'E2E Player' }).locator('.status').textContent({ timeout: 2000 })).trim();
    return last.live?.width && !last.live.tools && last.said === feedStatus(last.live, Date.now()).label;
  }, 10000, () => `board says what the live data means, last seen ${JSON.stringify(last)}`);
  ok('grid plays straight from the player over DTLS-SRTP, and the board shows it');

  const single = await view(vAll.token, a.player.stream);
  await until(() => advancing(single), 30000, 'single view plays');
  await until(async () => (await single.locator('main').innerText()) === 'E2E Player', 3000, 'the name');
  assert.equal(await single.locator('button').count(), 0);
  assert.equal(await connected(cam), 2);
  const other = await view(vB.token, a.player.stream);
  await says(other, '#notice', 'doesn’t cover this camera', 'out of scope');
  const offer = (token, stream, data) => ctx.request.post(`${BASE}/api/direct/${stream}`, { headers: { origin: BASE, authorization: 'Bearer ' + token, 'content-type': 'application/sdp' }, data });
  const plain = await single.evaluate(async () => { const pc = new RTCPeerConnection(); pc.addTransceiver('video', { direction: 'recvonly' }); return (await pc.createOffer()).sdp; });
  assert.equal((await offer(vB.token, a.player.stream, plain)).status(), 403);
  assert.equal((await offer('x'.repeat(43), a.player.stream, plain)).status(), 403);
  assert.equal((await offer(vAll.token, a.player.stream, plain + 'a=rid:h recv\r\na=rid:l recv\r\na=simulcast:recv h;l\r\n')).status(), 400);
  await other.close();
  ok('single view shows the picture and the name, and nothing else; other access, forged tokens and simulcast are refused');

  execFileSync('docker', [...P, 'restart', '-t', '5', 'control'], { stdio: 'ignore' });
  await until(async () => (await live(a.player.id))?.views >= 1, 60000, 'views known again after a restart');
  await until(async () => (await advancing(grid)) && (await advancing(single)), 30000, 'views play after a restart');
  ok('live views come back by themselves after a server restart');

  // A team in one row: five at most, their names, a border around whoever speaks. What an admin mutes or hides is gone for all.
  const loud = await api('/api/players', { name: 'Loud Player' }), loudCam = await goLive(loud.link, 'tone');
  const row = await open(`${BASE}/grid/#${vAll.token}/${a.player.stream},${loud.player.stream}`);
  await row.setViewportSize({ width: 1920, height: 216 });
  await until(async () => (await row.locator('figure[data-on]').count()) === 2, 20000, 'both on screen');
  const second = row.locator('figure').nth(1), lit = () => second.evaluate(f => f.hasAttribute('data-speaking'));
  await until(lit, 5000, 'a border around the one who speaks');
  assert.deepEqual(await row.evaluate(() => [...document.querySelectorAll('figure')].map(f => [f.innerText, f.offsetTop, f.offsetHeight > 200])), [['E2E Player', 0, true], ['Loud Player', 0, true]]);
  assert.equal(await row.locator('button').count(), 0, 'nothing but the cameras');
  const air = body => api('/api/players/air', { ids: [loud.player.id], ...body }), heard = async f => { const t = Date.now(); await until(f, 8000, 'an admin’s change'); return Date.now() - t; };
  await air({ muted: true });
  console.log(`  muted after ${await heard(async () => (await loudCam.locator('#mic-why').textContent()) === 'An admin muted your mic.')} ms`);
  await until(async () => !(await lit()), 5000, 'the border goes');
  await air({ muted: false }); await until(lit, 5000, 'and comes back');
  await air({ hidden: true });
  console.log(`  hidden after ${await heard(async () => (await second.locator('video').count()) === 0)} ms`);
  assert.deepEqual(await second.evaluate(f => [f.innerText, getComputedStyle(f.querySelector('.card')).visibility]), ['Loud Player', 'visible'], 'the place and the name stay, on the card');
  await air({ hidden: false }); await until(async () => (await second.locator('video').count()) === 1, 15000, 'shown again');
  await row.close();

  // The game tells the server whom the observer watches, and one view cuts to that player: every camera is connected already.
  {
  const cfg = await (await ctx.request.get(BASE + '/api/observer/file', { headers: { authorization: 'Bearer ' + vAll.token } })).text();
  const [uri, key] = [/"uri" "([^"]+)"/, /"token" "([^"]+)"/].map(re => re.exec(cfg)[1]);
  assert.equal(uri, BASE + '/api/observer');
  const watching = async (n, name) => { const r = await ctx.request.post(uri, { headers: { 'user-agent': 'Valve/Steam HTTP Client 1.0 (730)', 'content-type': 'application/json' }, data: { provider: { steamid: '76561198000000000' }, player: { steamid: '7656119800000000' + n, name }, auth: { token: key } } }); assert.equal(r.status(), 200); };
  const follow = await open(`${BASE}/grid/#${vAll.token}/watched`);
  const onShow = () => follow.evaluate(() => [...document.querySelectorAll('figure[data-shown]')].map(f => [f.innerText, f.querySelector('video')?.muted, f.querySelector('video')?.videoHeight]));
  await until(async () => (await follow.locator('figure[data-on]').count()) >= 2, 20000, 'every camera connected');
  assert.deepEqual(await onShow(), [], 'nobody is shown before the game says so');
  const links = () => follow.evaluate(() => window.opened()), before = await links();
  for (const [n, name, player] of [[1, 'LIONS | e2e player', 'E2E Player'], [2, 'Loud Player', 'Loud Player'], [1, 'LIONS | e2e player', 'E2E Player']]) {
    const t = Date.now(); await watching(n, name);
    while ((await onShow())[0]?.[0] !== player) { assert.ok(Date.now() - t < 3000, 'cut to ' + player); await sleep(10); }
    console.log(`  cut to ${player} after ${Date.now() - t} ms`);
    assert.equal((await onShow()).length, 1);
  }
  await until(async () => (await onShow())[0][2] > 300, 15000, 'the one shown gets the full picture');
  assert.equal(await links(), before, 'without a new connection');
  await watching(0, 'Observer'); await until(async () => (await onShow()).length === 0, 3000, 'nobody while the observer flies free');
  await follow.close();

  // The other link does the same during a round. Between rounds it goes to whoever talks.
  const auto = await open(`${BASE}/grid/#${vAll.token}/auto`), onAuto = () => auto.evaluate(() => [...document.querySelectorAll('figure[data-shown]')].map(f => f.innerText).join());
  const play = phase => ctx.request.post(uri, { headers: { 'user-agent': 'Valve/Steam HTTP Client 1.0 (730)', 'content-type': 'application/json' }, data: { provider: { steamid: '76561198000000000' }, map: { phase: 'live' }, round: { phase }, player: { steamid: '76561198000000001', name: 'LIONS | e2e player' }, auth: { token: key } } });
  await play('live'); await until(async () => (await auto.locator('figure[data-on]').count()) >= 2, 20000, 'every camera connected');
  await until(async () => (await onAuto()) === 'E2E Player', 5000, 'whom the observer watches, during a round');
  await sleep(1500); assert.equal(await onAuto(), 'E2E Player', 'and nobody else, however loud');
  await play('over'); await until(async () => (await onAuto()) === 'Loud Player', 6000, 'whoever talks, after it');
  await play('live'); await until(async () => (await onAuto()) === 'E2E Player', 3000, 'and back when the next one starts');
  await auto.close();
  }
  ok('a view follows the player the observer watches in the game, and goes to whoever talks between rounds');
  await loudCam.close(); await api(`/api/players/${loud.player.id}/revoke`, {});
  ok('a team link shows its cameras in one row with names and a border for the speaker, and an admin mutes and hides at once');

  // Practice: ten made-up players on a free station, and trouble on purpose.
  {
  const drill = await ctx.newPage(); await drill.goto(BASE + '/practice'); await drill.selectOption('#where', '7'); await drill.click('#start');
  await until(async () => (await (await ctx.request.get(BASE + '/api/grid', { headers: { authorization: 'Bearer ' + vAll.token } })).json()).feeds.filter(f => f.seat?.startsWith('M7-') && f.live).length === 10, 20000, 'ten made-up players');
  const pd = await open(`${BASE}/grid/#${vAll.token}`);
  const up = n => until(async () => (await pd.evaluate(() => [...document.querySelectorAll('figure[data-on]')].filter(f => f.innerText.startsWith('M7-')).length)) === n, 40000, `${n} on the PD's page`);
  await up(10);
  await drill.locator('tr:has-text("Bolt") [data-what=off]').click(); await up(9);
  await drill.locator('tr:has-text("Bolt") [data-what=off]').click(); await up(10);
  await pd.close(); await drill.click('#end'); await until(async () => !(await (await page.request.get(BASE + '/api/status')).json()).stations.some(s => s.n === 7), 5000, 'practice ended'); await drill.close();
  }
  ok('practice: ten made-up players on a free station, one drops out and comes back');

  // Neither network allows a direct path or port 3478, and one of them lets nothing but HTTPS out.
  const r = await api('/api/players', { name: 'Mobile Player' });
  const mobileCam = await goLive(r.link, ':443?transport=udp'), strict = await view(vAll.token, r.player.stream, ':443?transport=tcp');
  await until(() => advancing(strict), 30000, 'plays through the relay');
  const path = await mobileCam.evaluate(async () => {
    const all = []; (await window.connections()[0].getStats()).forEach(x => all.push(x));
    const pair = all.find(x => x.type === 'candidate-pair' && x.nominated), side = id => all.find(x => x.id === id).candidateType;
    return { local: side(pair.localCandidateId), remote: side(pair.remoteCandidateId), srtp: !!all.find(x => x.type === 'transport').srtpCipher };
  });
  assert.deepEqual(path, { local: 'relay', remote: 'relay', srtp: true });
  await strict.close(); await mobileCam.close();
  await api(`/api/players/${r.player.id}/revoke`, {});
  ok('when no direct path exists, the picture goes through the relay, still encrypted between the browsers');

  // With UDP unavailable at both ends the sender uses plain TURN over TCP,
  // and the receiver reaches the same relay over TLS on the shared web port.
  const tcp = await api('/api/players', { name: 'TCP Player' });
  let dropped = 0;
  const silent = dgram.createSocket('udp4');
  silent.on('message', () => dropped++);
  await new Promise(resolve => silent.bind(0, '127.0.0.1', resolve));
  const silentUdp = silent.address().port;
  const tcpCam = await goLive(tcp.link, { allow: ':3478?transport=tcp', silentUdp });
  const tlsView = await view(vAll.token, tcp.player.stream, { allow: ':443?transport=tcp', silentUdp });
  await until(() => advancing(tlsView), 30000, 'video with both UDP ports unavailable');
  silent.close();
  assert.ok(dropped, 'the browser tried UDP');
  for (const p of [tcpCam, tlsView]) {
    const relay = await p.evaluate(async () => {
      const stats = await window.connections()[0].getStats();
      const transport = [...stats.values()].find(r => r.type === 'transport' && r.selectedCandidatePairId);
      const pair = stats.get(transport.selectedCandidatePairId);
      const local = stats.get(pair.localCandidateId);
      return [local.candidateType, stats.get(pair.remoteCandidateId).candidateType, local.relayProtocol, !!transport.srtpCipher];
    });
    assert.deepEqual(relay.slice(0, 2), ['relay', 'relay']);
    assert.ok(['tcp', 'tls'].includes(relay[2]), 'UDP must not carry this connection');
    assert.equal(relay[3], true);
  }
  await tlsView.close(); await tcpCam.close();
  await api(`/api/players/${tcp.player.id}/revoke`, {});
  ok('the stream plays over TCP and TLS when both networks block UDP');

  // Hidden addresses: open views reconnect through the relay, and neither side is told where the other is.
  await api('/api/settings/addresses', { hide: true });
  const met = p => p.evaluate(async () => {
    const pc = window.connections()[0], all = [];
    (await pc?.getStats())?.forEach(x => all.push(x));
    const pair = all.find(x => x.type === 'candidate-pair' && x.nominated);
    return pair && { types: [pair.localCandidateId, pair.remoteCandidateId].map(id => all.find(x => x.id === id).candidateType).join(), told: pc.remoteDescription.sdp };
  });
  for (const [who, p] of [['viewer', single], ['player', cam]]) {
    const { told } = await until(async () => { const m = await met(p); return m?.types === 'relay,relay' ? m : null; }, 30000, who + ' moves to the relay');
    const relayIp = '172.30.0.13', others = told.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b|[\w-]+\.local\b/g).filter(x => ![relayIp, '0.0.0.0', '127.0.0.1'].includes(x));
    assert.ok(told.includes(`${relayIp} `) && !/typ (host|srflx|prflx)/.test(told), who + ' was told ' + told);
    assert.deepEqual(others, [], who + ' was told another address');
  }
  await until(() => advancing(single), 30000, 'plays with addresses hidden');
  await api('/api/settings/addresses', { hide: false });
  await until(async () => { const m = await met(cam); return m && !m.types.includes('relay'); }, 40000, 'direct again');
  await until(() => advancing(single), 30000, 'plays directly again');
  ok('with IP addresses hidden, open views move to the relay and neither side learns an address');

  // Not even the relay can be reached: both sides must say so.
  const c = await api('/api/players', { name: 'Blocked Player' });
  const blockedCam = await goLive(c.link);
  const blocked = await ctx.newPage();
  // Both sides get addresses that lead nowhere, as behind two strict NATs.
  const nowhere = sdp => sdp.replace(/^a=candidate:.*\r\n/gm, '').replace('a=mid:0', 'a=candidate:1 1 udp 2113937151 192.0.2.1 9 typ host\r\na=mid:0');
  await blocked.route('**/api/direct/*', async route => {
    const r = await route.fetch({ postData: nowhere(route.request().postData()) });
    await route.fulfill({ response: r, body: nowhere(await r.text()) });
  });
  await blocked.goto(`${BASE}/grid/#${vAll.token}`);
  await says(blocked, 'figure:has-text("Blocked Player") p', 'Can’t connect to this player’s network', 'viewer told why');
  await says(blockedCam, '#msg', 'can’t reach your network', 'player told what to do');
  await blocked.close();
  const fine = await view(vAll.token, c.player.stream);
  await until(() => advancing(fine), 30000, 'plays once a connection is possible');
  await until(async () => (await blockedCam.locator('#msg').textContent()) === '', 10000, 'advice gone');
  await fine.close(); await blockedCam.close();
  await api(`/api/players/${c.player.id}/revoke`, {});
  ok('when two networks can’t connect, the viewer and the player are both told');

  // Cut the page off from the lineup first, so that only the sending side can end this view.
  const vA = await access('PD-a', a.player.stream);
  const cut = await view(vA.token);
  await until(() => advancing(cut), 30000, 'scoped view plays');
  await cut.route('**/api/grid', route => route.abort());
  const before = await connected(cam), revokedAt = Date.now();
  await api(`/api/viewers/${vA.viewer.id}/revoke`, {});
  await until(async () => (await connected(cam)) === before - 1, 10000, 'revoked view ends on the sending side');
  console.log(`  revoked view ended in ${Date.now() - revokedAt} ms`);
  await cut.close();
  ok('revoking PD access makes the player’s browser stop sending to it');

  // A player with a modified page keeps sending and ignores the server. The viewer must hang up.
  const d = await api('/api/players', { name: 'Tampered Player' });
  const rogue = await goLive(d.link);
  const victim = await view(vAll.token, d.player.stream);
  await until(() => advancing(victim), 30000, 'tampered camera plays');
  await rogue.evaluate(() => { window.tampered = true; const real = window.fetch; window.fetch = (u, o) => String(u).includes('/api/player/') ? new Promise(() => {}) : real(u, o); });
  const rotatedAt = Date.now();
  await api(`/api/players/${d.player.id}/rotate`, {});
  await until(async () => (await victim.locator('video').count()) === 0 && (await connected(victim)) === 0, 10000, 'replaced camera leaves the view');
  console.log(`  replaced camera gone in ${Date.now() - rotatedAt} ms`);
  await sleep(6000);
  assert.equal(await victim.locator('video').count(), 0, 'and stays gone');

  // The same page again, while the PD's page can't reach the server to learn that the link was replaced.
  const cutOff = await ctx.newPage();
  await cutOff.addInitScript(() => { const real = performance.now.bind(performance); performance.now = () => real() + (window.skipped ?? 0); });
  const again = await goLive((await (await page.request.get(`${BASE}/api/players/${d.player.id}/link`)).json()).link);
  await cutOff.goto(`${BASE}/grid/#${vAll.token}/${d.player.stream}`);
  await until(() => advancing(cutOff), 30000, 'plays before the cut');
  await cutOff.route('**/api/grid', route => route.abort());
  await sleep(5000);
  assert.ok(await advancing(cutOff), 'a short outage does not stop the picture');
  await cutOff.evaluate(() => { window.skipped = 60_000; });
  await until(async () => (await cutOff.locator('video').count()) === 0 && (await connected(cutOff)) === 0, 10000, 'picture ends after a minute without the server');
  await sleep(5000);
  assert.equal(await cutOff.locator('video').count(), 0);
  assert.match(await cutOff.locator('#notice').textContent(), /reach the server/);
  assert.equal(await cutOff.locator('.card').evaluate(c => getComputedStyle(c).visibility), 'visible', 'with the card in its place');
  await cutOff.close(); await again.close();
  await rogue.close(); await victim.close();
  await api(`/api/players/${d.player.id}/revoke`, {});
  ok('replacing a camera link takes a tampered page off the PD’s screen, and no picture outlives a minute without the server');

  // Developer tools: a debugger on the page's own worker, as real ones attach.
  const nosy = await api('/api/players', { name: 'Nosy Player' }), desk = await goLive(nosy.link);
  await sleep(4500);
  // The connection badge can also show a transient reconnect. Check the actual
  // warning and wait for a confirmed live connection before attaching anything.
  const noWarning = async () => {
    assert.equal(await desk.locator('#cover').evaluate(el => el.hidden), true, 'the player has no cover');
    const state = await live(nosy.player.id);
    assert.ok(state && !state.tools, 'the board reports a live player without a tools warning');
  };
  await noWarning();
  await until(async () => (await desk.locator('#state').getAttribute('data-state')) === 'live', 15000, 'camera remains live');
  await noWarning();
  const { webSocketDebuggerUrl } = await (await fetch('http://127.0.0.1:9334/json/version')).json(), ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let n = 0; const answers = new Map();
  const cdp = (method, params = {}, sessionId) => new Promise(r => { answers.set(++n, r); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) answers.get(m.id)(m.result ?? {}); else if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'worker') cdp('Debugger.enable', {}, m.params.sessionId); };
  await desk.evaluate(() => { document.title = 'nosy'; });
  const target = await until(async () => (await cdp('Target.getTargets')).targetInfos.find(t => t.title === 'nosy'), 5000, 'the page');
  const { sessionId } = await cdp('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
  await until(async () => (await live(nosy.player.id))?.tools, 15000, 'the board says so');
  assert.deepEqual(await desk.evaluate(() => [document.querySelector('#state').dataset.state, document.querySelector('#cover').hidden]), ['live', false], 'the camera stays live, under a cover');
  await desk.reload();
  await until(async () => new URL(desk.url()).pathname === '/closed', 20000, 'before going live they close the page');
  await says(desk, 'h1', 'Close the developer tools', 'which says what to do');
  assert.deepEqual(await desk.evaluate(() => performance.getEntriesByType('resource').map(r => r.name).filter(n => /player|setup/.test(n))), []);
  ws.close(); await until(async () => new URL(desk.url()).pathname === '/p/', 15000, 'and back once they are gone');
  await desk.close(); await api(`/api/players/${nosy.player.id}/revoke`, {});
  ok('open developer tools warn an admin while live and close the page before that, until they are gone');

  const takeover = await goLive(a.link);
  await says(cam, '#msg', 'You’re live somewhere else', 'replaced text');
  assert.equal(await cam.locator('#state').getAttribute('data-state'), 'idle');
  await takeover.close();
  await cam.click('#go');
  await until(async () => (await cam.locator('#state').getAttribute('data-state')) === 'live', 20000, 'first page live again');
  ok('the same player link on a second page stops the first one, which says why');

  await api(`/api/players/${a.player.id}/revoke`, {});
  await until(async () => (await cam.locator('#state').getAttribute('data-state')) === 'error', 15000, 'player told link revoked');
  assert.equal(await connected(cam), 0);
  await until(async () => (await grid.locator('video').count()) === 0, 10000, 'grid drops the camera');
  ok('removing the player ends the camera and every view of it');

  // The day before: the end of the setup tries everything, through the relay, and the board has it before the player ever goes live.
  const early = await open(b.link);
  await early.evaluate(() => Object.defineProperty(MediaStreamTrack.prototype, 'label', { get: () => 'OBS Virtual Camera' }));
  for (const step of ['welcome', 'place']) await early.locator(`[data-step=${step}] #setup .acts button`).first().click({ timeout: 15000 });
  await says(early, '#su-h', 'Testing the relay', 'the test starts by itself');
  const mine = async () => (await (await page.request.get(BASE + '/api/status')).json()).players.find(p => p.id === b.player.id);
  const { test } = await until(async () => { const p = await mine(); return p.test && p; }, 40000, 'the board knows how it went');
  console.log('  setup test:', JSON.stringify(test));
  assert.ok(!test.problems.includes('relay') && test.width === 854 && test.kbps > 0);
  assert.equal(test.camera, 'OBS Virtual Camera');
  await says(early, '#su-h', test.problems.length ? 'to fix' : 'Relay test passed', 'the player knows too');
  assert.equal(await connected(early), 0, 'nothing is left open');
  const line = page.locator('#board tr', { hasText: 'Other Player' });
  await page.bringToFront();
  await until(async () => (await line.locator('.badge').first().getAttribute('data-state')) === (test.problems.length ? 'warn' : 'done') && /OBS Virtual Camera/.test(await line.innerText()) && /\d:\d\d/.test(await line.innerText()), 10000, 'the board shows it');
  await early.locator('#setup .acts button').last().click(); await early.click('#test');
  await says(early, '#su-h', 'Testing the relay', 'and once more');
  await until(async () => (await connected(early)) > 0, 15000, 'the second test sends');
  await early.locator('#setup .acts button', { hasText: 'Go live' }).click();
  await until(async () => (await early.locator('#state').getAttribute('data-state')) === 'live', 20000, 'live in the middle of a test');
  assert.equal(await connected(early), 0, 'which ends the test');
  await early.close();
  ok('a player’s setup is tested through the relay before they go live, and the board shows how it went');

  await page.goto(BASE + '/settings#history'); await page.locator('#older').click();
  await until(async () => (await page.locator('#history li').count()) > 5, 10000, 'history');
  const past = await page.locator('#history').innerText();
  for (const what of ['Signed in', 'Added E2E Player', 'Revoked the PD access PD-a', 'Replaced the camera link of Tampered Player', 'Muted Loud Player', 'Hid IP addresses', 'Removed E2E Player']) assert.ok(past.includes(what), what);
  ok('Settings shows what admins did');

  const req = ctx.request;
  // Files: an admin page's own aren't there without a sign-in, and none shows its comments or opens in a tab.
  const bare = await browser.newContext({ ignoreHTTPSErrors: true });
  for (const f of ['admin.js', 'settings.js', 'admin.css']) assert.equal((await bare.request.get(`${BASE}/static/${f}`)).status(), 404, f);
  assert.ok(!/^\s*\/\/ /m.test(await (await bare.request.get(`${BASE}/static/player.js`)).text()), 'no comments');
  assert.equal((await bare.request.get(`${BASE}/static/player.js`, { headers: { 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } })).status(), 404, 'not in a tab');
  await bare.close(); ok('server files are for the pages that use them');
  for (const path of [`/hls/${vAll.token}/${b.player.stream}/index.m3u8`, `/lineup/${vAll.token}/index.m3u`, `/live/${b.player.stream}/whep`, '/internal/mtx-auth', '/static/hls.js'])
    assert.equal((await req.get(BASE + path)).status(), 404, path);
  for (const path of [`/live/${b.player.stream}/whip`, '/api/delivery'])
    assert.equal((await req.post(BASE + path, { headers: { origin: BASE, authorization: 'Bearer ' + vAll.token }, data: {} })).status(), 404, path);
  const published = execFileSync('docker', [...P, 'ps', '--format', 'json']).toString().trim().split('\n').flatMap(l => JSON.parse(l).Publishers ?? []).filter(p => p.PublishedPort).map(p => `${p.PublishedPort}/${p.Protocol}`);
  assert.deepEqual([...new Set(published)].sort(), ['3478/tcp', '3478/udp', '443/tcp', '443/udp', '80/tcp']);
  const openFiles = execFileSync('docker', [...P, 'exec', '-T', 'front', 'sh', '-c', 'ulimit -n']).toString().trim();
  assert.ok(Number(openFiles) > 8192, 'the proxy needs file descriptors for its 8192 worker connections and listeners');
  const visit = (path, ua) => execFileSync('curl', ['-sk', '-o', '/dev/null', '-w', '%{http_code}', '-A', ua, BASE + path]).toString();
  assert.deepEqual([visit('/', 'Mozilla/5.0 GPTBot/1.2'), visit('/login', 'sqlmap/1.8'), visit('/.env', 'Mozilla/5.0'), visit('/robots.txt', 'GPTBot/1.2'), visit('/', 'Mozilla/5.0 (iPhone) MicroMessenger/8.0')], ['403', '403', '404', '200', '200']);
  ok('named AI crawlers and scanners are turned away, WeChat isn’t');
  ok('the server has no video route and publishes only 80, 443 and 3478');

  // ISEC provisioning: a signed lineup creates seat players with links + QR codes
  const isecSecret = process.env.ISEC_SECRET || 'e2e_isec_secret_ddddddddddddddddddddddddddddddddddd';
  const lineup = JSON.stringify({ revision: 0, match: 'e2e', teams: { A: { slug: 'a', name: 'Alpha' }, B: { slug: 'b', name: 'Beta' } },
    players: [1, 2, 3, 4, 5].flatMap(o => [{ ref: `a${o}`, name: `A${o}`, side: 'A', order: o }, { ref: `b${o}`, name: `B${o}`, side: 'B', order: o }]) });
  const signedPut = async (path, body) => {
    const ts = String(Math.floor(Date.now() / 1000)), nonce = crypto.randomBytes(16).toString('base64url');
    const sig = crypto.createHmac('sha256', isecSecret).update(['PUT', path, ts, nonce, crypto.createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
    return req.put(BASE + path, { data: body, headers: { 'content-type': 'application/json', 'x-isec-timestamp': ts, 'x-isec-nonce': nonce, 'x-isec-signature': sig } });
  };
  const prov = await signedPut('/api/isec/v1/stations/1', lineup);
  assert.equal(prov.status(), 200, await prov.text());
  const { seats, revision } = await prov.json();
  assert.equal(seats.length, 10); assert.match(seats[0].stream, /^[a-z0-9]{12}$/); assert.equal(seats[0].seat, 'M1-A1'); assert.match(seats[0].qr, /^<svg/);
  assert.equal((await req.put(BASE + '/api/isec/v1/stations/1', { data: lineup, headers: { 'content-type': 'application/json' } })).status(), 401);
  ok('ISEC signed lineup provisions 10 seats with links + QR; unsigned is refused');

  // The updater's question, and the face engine inside the real container: read-only files, its own user, limited memory.
  const inside = (...cmd) => execFileSync('docker', [...P, 'exec', '-T', 'control', ...cmd]).toString().trim();
  assert.match(inside('wget', '-qO-', 'http://127.0.0.1:3000/healthz'), /^(free|busy)$/);
  assert.equal((await req.get(BASE + '/healthz')).status(), 404, 'not for the outside');
  const looked = inside('node', '-e', `const w = new (require('node:worker_threads').Worker)('./dist/face-worker.js');
    w.on('message', m => { if (m.ready) return w.postMessage({ id: 1, photo: new Uint8Array(640*640*3), front: new Uint8Array(384*384*3), side: new Uint8Array(384*384*3) }); console.log(JSON.stringify(m)); process.exit(); });
    w.on('error', e => { console.log('error ' + e.message); process.exit(); });`);
  assert.match(looked, /"faces":0/, looked);
  // An admin's photo is over a megabyte raw, so this also proves that Caddy lets it through, and only there.
  const sendPhoto = path => page.request.post(BASE + path, { headers: { origin: BASE, 'x-csrf': csrf, 'content-type': 'application/octet-stream' }, data: Buffer.alloc(640 * 640 * 3, 200) });
  const blank = await sendPhoto(`/api/players/${b.player.id}/photo`);
  assert.equal(blank.status(), 422, await blank.text()); assert.match(await blank.text(), /No face found/);
  // Refused: with a 413, or with a closed connection if it is still sending by then.
  assert.equal(await sendPhoto('/api/players').then(r => r.status(), e => /hang up|ECONNRESET|EPIPE/.test(e.message) ? 413 : e.message), 413);
  ok('the face engine runs in the container and looks at an admin’s photo, and only the server itself sees /healthz');

  // A player from a lineup: the check comes first, then an admin's answer, guided setup, live, and the end of the match on both sides.
  const kid = await ctx.newPage();
  await kid.goto(seats[0].link);
  const press = async (stepName, n = 0) => { await kid.locator(`[data-step=${stepName}] #setup .acts button`).nth(n).click({ timeout: 15000 }); };
  assert.equal(await kid.locator('#me span').last().textContent(), await kid.locator('#who').textContent(), 'their name is at the top');
  // ISEC doesn't know this one, so the page asks about age before a face check.
  assert.equal(await kid.locator('[data-step=check] #setup .acts button').first().isDisabled(), true);
  await kid.check('#setup .consent input'); await press('check');
  await until(async () => /again/.test(await kid.locator('#su-h').textContent()) || (await kid.locator('#su-h').textContent()).includes('admin'), 40000, 'the check answers');
  if (/again/.test(await kid.locator('#su-h').textContent())) await press('check', 1);
  const pending = async () => (await (await page.request.get(BASE + '/api/status')).json()).checks[0];
  // The camera is off while an admin looks and after a refusal. More tries bring the page back, and the player asks for a person this time.
  const first = await until(pending, 30000, 'the admin is asked');
  const face = await (await page.request.get(BASE + `/api/checks/${first.id}/picture`)).body();
  assert.ok(new Set(face.subarray(54, 60054)).size > 3, 'the admin gets a real picture');
  const turned = await (await page.request.get(BASE + `/api/checks/${first.id}/picture/turned`)).body();
  assert.ok(turned.length === face.length && !turned.equals(face), 'and a second one, taken after they were told to turn');
  const off = () => kid.evaluate(() => [document.querySelector('#preview').srcObject, document.querySelector('.stage').hidden]);
  await until(async () => (await kid.locator('#su-h').textContent()) === 'An admin is taking a look', 10000, 'the player waits');
  assert.deepEqual(await off(), [null, true], 'the camera is off while an admin looks');
  await api(`/api/checks/${first.id}`, { action: 'refuse' });
  await until(async () => (await kid.locator('#su-h').textContent()) === 'An admin said no', 10000, 'the player is told');
  assert.deepEqual(await off(), [null, true], 'the camera is off after a refusal');
  // Refusing settles this check. An old admin tab cannot reopen it with the same ID.
  const oldCheck = await page.request.post(BASE + `/api/checks/${first.id}`, {
    data: { action: 'retry' }, headers: { 'x-csrf': csrf, origin: BASE },
  });
  assert.equal(oldCheck.status(), 404, 'a settled review cannot be retried');
  await api(`/api/players/${first.player}/recheck`, {});
  await kid.locator('#setup .consent input').waitFor({ timeout: 15000 });
  await kid.check('#setup .consent input'); await press('check', 1);
  const waiting = await until(pending, 30000, 'the admin is asked again');
  assert.notEqual(waiting.id, first.id);
  assert.deepEqual([waiting.note, waiting.picture], ['asked', true], 'asking for an admin sends a picture');
  const agreed = execFileSync('docker', [...P, 'exec', '-T', 'control', 'node', 'dist/cli.js', 'consents']).toString().trim().split('\n').slice(1).map(l => l.split(',').slice(4, 6).join());
  assert.deepEqual(agreed, ['"age","face"', '"age","admin"'], 'what they agreed to is kept');
  await api(`/api/checks/${waiting.id}`, { action: 'approve' });
  await press('welcome'); await press('place'); await press('ready');
  await until(async () => (await kid.locator('#state').getAttribute('data-state')) === 'live', 20000, 'live after the check');
  // The same link on another device: turned away without a check, and the first camera stays on.
  const elsewhere = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['camera'] }), copy = await elsewhere.newPage();
  await copy.goto(seats[0].link);
  await until(async () => (await copy.locator('#su-h').textContent()) === 'You’re checked in on another device', 15000, 'a second device is turned away');
  assert.deepEqual(await copy.evaluate(() => [document.querySelector('#preview').srcObject, document.querySelectorAll('#setup .acts button').length]), [null, 0], 'with no camera and nothing to press');
  assert.equal(await kid.locator('#state').getAttribute('data-state'), 'live', 'the checked device stays on air');
  await elsewhere.close();
  const seatView = await view((await access('PD-seat', seats[0].stream)).token);
  await until(() => advancing(seatView), 30000, 'seat plays');
  await api('/api/stations/1', { action: 'end', revision });
  await until(async () => (await kid.locator('#player').getAttribute('data-step')) === 'over', 10000, 'player told the match is over');
  await until(async () => (await seatView.locator('video').count()) === 0, 10000, 'the PD’s view ends too');
  assert.equal(await kid.evaluate(() => document.querySelector('#preview').srcObject), null, 'the camera is off');
  await seatView.close(); await kid.close();
  ok('a lineup player is checked first, guided through setup, goes live, no other device can take over, and the match’s end stops both sides; the camera is off while an admin decides');

  // The latency page, with a camera that really sees its box: 80 ms late, as a slow camera would be.
  const f = await api('/api/players', { name: 'Latency Player' });
  await ctx.addInitScript(() => {
    const line = new BroadcastChannel('box');
    if (location.pathname === '/latency') addEventListener('DOMContentLoaded', () => { const box = document.getElementById('flash'); new MutationObserver(() => line.postMessage(box.hasAttribute('data-on'))).observe(box, { attributes: true }); });
    if (location.pathname === '/p/') {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); let on = false, n = 0;
      line.onmessage = e => setTimeout(() => { on = e.data; }, 80);
      setInterval(() => { g.fillStyle = '#555'; g.fillRect(0, 0, 1280, 720); g.fillStyle = on ? '#eee' : '#111'; g.fillRect(300, 150, 700, 420); g.fillStyle = '#777'; g.fillRect(n++ % 1280, 700, 8, 8); }, 33);
      navigator.mediaDevices.getUserMedia = async () => c.captureStream(30);
    }
  });
  const lens = await goLive(f.link), bench = await open(BASE + '/latency');
  await bench.selectOption('#access', { label: 'PD' });
  await bench.selectOption('#player', { label: 'Latency Player' });
  await bench.click('#setup button');
  await until(async () => /Finished|Stopped/.test(await bench.locator('#step').textContent()), 60000, 'latency test ends');
  assert.equal(await bench.locator('#error').textContent(), '');
  const median = parseInt(await bench.locator('#median').textContent());
  console.log(`  latency test: ${median} ms typical, ${await bench.locator('#p95').textContent()} slow end, ${await bench.locator('#seen').textContent()} flashes`);
  assert.ok(median >= 80 && median < 600, 'includes the camera’s own 80 ms');
  await lens.close(); await bench.close();
  ok('the latency test measures a live camera from screen to screen');

  await browser.close();
  console.log(`\nall ${step} e2e checks passed`);
})().catch(e => { console.error('E2E FAILED:', e); process.exit(1); });
