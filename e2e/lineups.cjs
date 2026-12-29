/*
 * Offline rehearsal with generated pictures and test tones. Requires Node 22.18+, the control dependencies,
 * Playwright and Chromium. From the repo root run (cd control && npm run build), then node e2e/lineups.cjs.
 * An optional integer from 3 to 20 sets the final recording sample in seconds (default 9). Use at least 9 to
 * exercise an automatic clip cut; a shorter run tests saving a pending clip at stop.
 *
 * Append --resilience to check blocked paths, ten concurrent ICE repairs, a real minute-long control
 * outage, privacy and moderation with the Chromium DevTools Protocol. No live relay is used.
 *
 * Runs the actual player, receiver, recording, clip and timeline modules in a disposable Chromium profile.
 * Routes requests to Fastify in process and uses temporary SQLite and private browser storage. No microphone,
 * camera, network service, real credentials, STUN or TURN. Nothing is uploaded. No recording is retained.
 *
 * JSON reports aggregate audio and video payload across both lineups. One independent viewer per player
 * models a dedicated source, two model a separate grid plus that source. The shared recording and clip
 * stage consumes the first receiver's MediaStream. These short samples exercise resource reuse and media
 * integrity. They do not measure OBS, the Go hub, a physical disk, game performance, or venue bandwidth.
 */
const { chromium } = require('playwright');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const resilience = process.argv.includes('--resilience');
const seconds = Number(process.argv.slice(2).find(arg => arg !== '--resilience') ?? 9);
if (!Number.isInteger(seconds) || seconds < 3 || seconds > 20) throw new Error('Choose 3 to 20 seconds.');
const origin = 'https://camera.invalid';

async function rehearsal({ seats, access, seconds, resilience }) {
  const { createSharer } = await import('/static/direct.js');
  const { watch } = await import('/static/watch.js');
  const { sending, limitSender } = await import('/static/player-core.js');
  const { outgoing, trackUpload } = await import('/static/transport.js');
  const { createRecording, pickTypes } = await import('/static/record-core.js');
  const { createClips } = await import('/static/clips-core.js');
  const { timeline, writeText } = await import('/static/timeline-core.js');
  const assert = (ok, why) => { if (!ok) throw new Error(why); };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (check, why, timeout = 10000) => {
    const end = performance.now() + timeout;
    while (!await check()) { assert(performance.now() < end, why); await sleep(50); }
  };
  const results = { size: '854x480', requestedFps: 30, stages: {}, relayed: 0 };
  const problems = [];
  const context = new AudioContext();
  await context.resume();
  const palette = id => [48 + 60 * (id % 4), 48 + 70 * Math.floor(id / 4), 140];
  const makePlayer = (seat, index) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 854, height: 480 });
    const paint = canvas.getContext('2d'), color = palette(index);
    let frame = 0;
    const draw = setInterval(() => {
      paint.fillStyle = 'rgb(' + color.join(',') + ')'; paint.fillRect(0, 0, 854, 480);
      paint.fillStyle = '#fff'; paint.font = 'bold 40px sans-serif'; paint.fillText(seat.label + '  ' + (++frame), 80, 160);
      paint.fillRect((frame * 9) % 800, 300, 50, 50);
    }, 1000 / 30);
    const feed = canvas.captureStream(30), track = feed.getVideoTracks()[0];
    // A quiet test tone exists only on the transmitted stream. No sound goes to a speaker.
    const tone = context.createOscillator(), volume = context.createGain(), mic = context.createMediaStreamDestination();
    tone.frequency.value = 260 + index * 30; volume.gain.value = .025;
    tone.connect(volume).connect(mic); tone.start();
    const voice = mic.stream.getAudioTracks()[0];
    const player = { ...seat, index, up: 0, online: false, ended: '', sample: trackUpload() };
    player.sharer = createSharer({
      token: seat.token, limit: 3, track: () => track, voice: () => voice,
      tune: sender => limitSender(sender, sending(track.getSettings(), 'ld')),
      onViews: count => { player.up = count; }, onOnline: up => { player.online = up; },
      onBlocked: () => { player.blocked = true; }, onMuted: off => { voice.enabled = !off; player.muted = off; },
      onEnding: () => { player.lastPermission = performance.now(); },
      onEnd: why => { player.ended = why; },
    });
    player.close = () => { clearInterval(draw); player.sharer.stop(); tone.stop(); voice.stop(); track.stop(); };
    player.sharer.start();
    return player;
  };
  const players = seats.map(makePlayer), views = [];
  const grid = async () => fetch('/api/grid', { headers: { Authorization: 'Bearer ' + access } });
  function attached(view) {
    return view.pc.connectionState === 'connected' && view.stats?.ready && view.stats.route === 'Direct';
  }
  async function open(player, route = '') {
    const view = { player, video: Object.assign(document.createElement('video'), { autoplay: true, muted: true, playsInline: true }) };
    views.push(view);
    view.call = await watch({
      token: access, url: '/api/direct/' + player.stream, ice: [], video: view.video, route,
      onPeer: pc => { view.pc = pc; }, onMetrics: stats => { view.stats = stats; if (stats.route === 'Relayed') results.relayed++; },
      onFail: () => { if (!view.expectedEnd) problems.push('unexpected media disconnect'); },
    });
    return view;
  }
  function close(view) { view.expectedEnd = true; view.call?.close(); }
  async function connections(group, count) {
    await until(() => players.every(p => p.up === count && p.sharer.senders().length === count)
      && group.every(attached), 'Missing decoded media or sender count mismatch');
  }
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function verifyPicture(video, id) {
    assert(video.videoHeight > 0, 'No decoded picture');
    pixel.drawImage(video, 8, 8, 8, 8, 0, 0, 1, 1);
    const measured = pixel.getImageData(0, 0, 1, 1).data;
    assert(palette(id).every((v, i) => Math.abs(v - measured[i]) <= 18), 'Wrong player in decoded picture');
  }
  async function sample(stage, group, count, ms) {
    await connections(group, count);
    const read = () => Promise.all(players.map(p => outgoing(p.sharer, p.sharer.senders()[0], p.sample)));
    const take = async () => Promise.all(group.map(async v => {
      const stats = await v.pc.getStats();
      let frames = 0, samples = 0, loss = 0, received = 0;
      stats.forEach(r => {
        if (r.type !== 'inbound-rtp') return;
        if (r.kind === 'video') { frames += r.framesDecoded; loss += r.packetsLost; received += r.packetsReceived; }
        if (r.kind === 'audio') samples += r.totalSamplesReceived - (r.concealedSamples || 0);
      });
      return { frames, samples, loss, received };
    }));
    await read();
    const start = performance.now(), before = await take();
    await sleep(ms);
    const after = await take(), uploads = await read();
    const elapsed = performance.now() - start;
    assert(uploads.every(s => s?.kbps > 0 && s.relay === false), 'Missing upload or route');
    const rates = after.map((r, i) => (r.frames - before[i].frames) * 1000 / elapsed);
    assert(after.every((r, i) => r.samples > before[i].samples && rates[i] > 0), 'Video or audio stopped');
    group.forEach(v => verifyPicture(v.video, v.player.index));
    await connections(group, count);
    results.stages[stage] = {
      activeUploads: players.reduce((n, p) => n + p.up, 0),
      totalPayloadKbps: uploads.reduce((n, s) => n + s.kbps, 0),
      minDecodedFps: Number(Math.min(...rates).toFixed(1)), elapsedMs: Math.round(elapsed),
      videoLoss: after.reduce((n, r, i) => n + Math.max(0, r.loss - before[i].loss), 0),
      videoPackets: after.reduce((n, r, i) => n + r.received - before[i].received, 0),
      stallsSinceJoin: group.reduce((n, v) => n + v.stats.stalls, 0),
    };
  }

  // Real FileSystemHandles, isolated to this temporary browser context.
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle('recording', { create: true });
  const types = pickTypes().filter(t => t.startsWith('video/webm'));
  assert(types.length, 'WebM recording unavailable');
  const onProblem = why => problems.push('recording ' + why);
  let saved;
  const recording = createRecording({ folder, types, onProblem });
  const clips = createClips({ folder: root, types, onProblem, onSaved: name => { saved = name; } });
  async function verifyDirectory(directory, marker = false) {
    const xml = await (await (await directory.getFileHandle('Timeline.xml')).getFile()).text();
    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    const files = [...parsed.querySelectorAll('file pathurl')].map(n => decodeURIComponent(n.textContent));
    assert(!parsed.querySelector('parsererror') && files.length === seats.length && new Set(files).size === seats.length, 'Missing or duplicate files in timeline');
    for (const kind of ['video', 'audio']) {
      const clips = parsed.querySelectorAll('sequence > media > ' + kind + ' > track > clipitem');
      assert(clips.length === seats.length && [...clips].every(c => Number(c.querySelector('end').textContent) > 0), 'Timeline is missing a track');
    }
    if (marker) assert(parsed.querySelector('marker name')?.textContent === 'Practice round', 'Missing clip marker');
    const verified = await Promise.all(seats.map(async (seat, i) => {
      const name = files.find(n => n.startsWith(seat.label + ' '));
      const file = await (await directory.getFileHandle(name)).getFile();
      assert(file.size > 0, 'Empty recording');
      const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, playbackRate: 3 });
      const url = URL.createObjectURL(file);
      try {
        video.src = url;
        await video.play();
        await until(() => video.currentTime > .3 && video.getVideoPlaybackQuality().totalVideoFrames >= 2, 'Recording did not play');
        verifyPicture(video, i);
        const decoded = await context.decodeAudioData(await file.arrayBuffer());
        const minimum = marker ? Math.min(7, seconds) : seconds;
        const label = (marker ? 'Clip' : 'Recording') + ' ' + (i + 1);
        assert(decoded.duration >= minimum, label + ' has only ' + decoded.duration.toFixed(2) + ' seconds of audio');
        assert(decoded.getChannelData(0).some(x => Math.abs(x) > .001), label + ' is silent');
        await until(() => video.ended || video.error, 'Recording playback timed out', 15000);
        assert(!video.error && video.currentTime >= minimum, 'Short or corrupt recording');
        verifyPicture(video, i);
        return { size: file.size, duration: Math.round(video.currentTime * 1000), audioMs: Math.round(decoded.duration * 1000) };
      } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
    }));
    return { filesWithVideoAndAudio: verified.length, bytes: verified.reduce((a, b) => a + b.size, 0),
      shortestMs: Math.min(...verified.map(f => f.duration)), shortestAudioMs: Math.min(...verified.map(f => f.audioMs)) };
  }
  try {
    await until(() => players.every(p => p.online), 'Players did not start');
    const setup = await (await grid()).json();
    assert(setup.directOnly && setup.feeds.length === 10 && setup.feeds.every(p => p.live), 'Grid scope or policy');
    assert(setup.ice.length === 0, 'Fixture must use host candidates only');
    if (resilience) {
      // Keep signaling healthy while discarding every WebRTC packet. A remembered
      // relay preference must be ignored and an unusable direct path must fail.
      const start = performance.now();
      await window.blockMedia(true);
      let failure;
      try { await open(players[0], 'relay'); } catch (error) { failure = error; }
      finally { await window.blockMedia(false); }
      const blocked = views.at(-1);
      assert(failure?.message === 'no picture' && !blocked.stats?.firstFrameMs, 'Blocked view did not fail clearly');
      await until(() => players[0].blocked && !players[0].sharer.senders().length
        && blocked.pc.connectionState === 'closed', 'Blocked view did not release both peers');
      results.blockedMs = Math.round(performance.now() - start);
    }
    const primary = await Promise.all(players.map(p => open(p)));
    await sample('oneView', primary, 1, 1400);
    results.firstFrameMs = primary.map(v => v.stats.firstFrameMs);
    const extra = await Promise.all(players.map(p => open(p)));
    await sample('separateSecondView', [...primary, ...extra], 2, 1400);
    for (const view of primary) {
      const { stream, label } = view.player;
      for (const tape of [recording, clips]) tape.add(stream, label, view.video.srcObject, view.video.videoHeight);
    }
    assert(recording.count() === 10 && clips.count() === 10, 'Not all sources attached');
    await sample('twoViewsRecordingAndClips', [...primary, ...extra], 2, 1400);
    extra.forEach(close);
    await connections(primary, 1);
    assert(extra.every(v => v.pc.connectionState === 'closed'), 'Departed view still receiving');
    clips.save('Practice round');
    await sample('sharedRecordingAndClips', primary, 1, seconds * 1000);
    const [failure] = await Promise.all([recording.stop(), clips.stop()]);
    assert(!failure && saved && !problems.length, problems[0] || 'Incomplete recording');
    await writeText(folder, 'Timeline.xml', timeline({ name: 'Practice', clips: recording.clips(), marks: [] }));
    results.recording = await verifyDirectory(folder);
    results.clips = await verifyDirectory(await root.getDirectoryHandle(saved), true);
    // Keep nine running while a viewer reconnects and a different seat is replaced.
    close(primary[0]);
    await until(() => !players[0].up, 'Old viewer remained');
    const reconnectAt = performance.now();
    primary[0] = await open(players[0]); await connections(primary, 1);
    results.rejoinMs = Math.round(performance.now() - reconnectAt);
    const old = players[9];
    primary[9].expectedEnd = true;
    const replacement = await window.replaceSeat();
    await until(() => old.ended === 'revoked' && !old.up && !old.sharer.senders().length, 'Old player still sending');
    await until(() => primary[9].pc.connectionState === 'closed', 'Replaced receiver stayed open');
    old.close(); close(primary[9]);
    assert(replacement.stream === old.stream && replacement.token !== old.token, 'Replacement did not rotate access');
    const changed = await (await grid()).json();
    assert(changed.feeds.find(f => f.stream === old.stream).version !== setup.feeds.find(f => f.stream === old.stream).version, 'Seat version did not change');
    players[9] = makePlayer(replacement, 10);
    await until(() => players[9].online, 'Substitute did not start');
    primary[9] = await open(players[9]);
    await sample('afterSubstitution', primary, 1, 1200);
    if (resilience) {
      const started = performance.now();
      const stalls = primary.map(v => v.stats.stalls);
      const generation = v => /^a=ice-ufrag:(\S+)/m.exec(v.pc.localDescription.sdp)[1];
      const initial = primary.map(generation);
      await window.blockMedia(true);
      try {
        await until(() => primary.every((v, i) => !v.stats.ready && !v.stats.picture
          && v.stats.stalls > stalls[i]), 'A stalled view remained ready', 4500);
        await until(async () => (await window.networkCounts()).repairs === 10,
          'Not all views requested an ICE restart', 3000);
      } finally { await window.blockMedia(false); }
      const restored = performance.now();
      await connections(primary, 1);
      assert(primary.every((v, i) => generation(v) !== initial[i]), 'Old ICE credentials after repair');
      results.mediaOutageMs = Math.round(restored - started);
      results.allRecoveredMs = Math.round(performance.now() - restored);
      await sample('afterMediaRepair', primary, 1, 1300);

      // Lose only the first sender's permission checks. Media should keep moving
      // briefly, then stop at the permission deadline even with a healthy path.
      primary[0].expectedEnd = true;
      await window.controlOffline(true);
      await until(() => !players[0].online, 'Missed control outage', 12000);
      const lastPermission = players[0].lastPermission;
      await sample('duringControlOutage', primary, 1, 1400);
      await until(() => !players[0].up && !players[0].sharer.senders().length
        && primary[0].pc.connectionState === 'closed', 'Media outlived the permission grace period', 62000);
      results.controlCutoffMs = Math.round(performance.now() - lastPermission);
      assert(results.controlCutoffMs >= 59000 && results.controlCutoffMs <= 62000
        && primary.slice(1).every(attached), 'Incorrect or widespread cutoff');
      await window.controlOffline(false);
      await until(() => players[0].online, 'Signaling failed to recover', 18000);
      primary[0] = await open(players[0]);
      await sample('afterControlRecovery', primary, 1, 1300);

      // Chromium can report zero totalAudioEnergy for an inaudible video.
      // Inspect decoded PCM on a disconnected analyser. Nothing reaches speakers.
      const energy = context.createAnalyser();
      const audio = context.createMediaStreamSource(primary[1].video.srcObject);
      audio.connect(energy);
      const samples = new Float32Array(energy.fftSize);
      const audible = () => {
        energy.getFloatTimeDomainData(samples);
        return samples.some(x => Math.abs(x) > .001);
      };
      await until(audible, 'Test tone missing before mute');
      assert(await window.air(1, { muted: true }) === 200, 'Mute rejected');
      await until(() => players[1].muted && !audible(), 'Mute did not silence the test tone');
      for (let i = 0; i < 10; i++) {
        await sleep(80);
        assert(!audible() && primary[1].stats.picture, 'Mute left sound or lost picture');
      }
      assert(await window.air(1, { muted: false }) === 200, 'Unmute rejected');
      await until(() => !players[1].muted && audible(), 'Sound did not resume');
      audio.disconnect();
      primary[2].expectedEnd = true;
      assert(await window.air(2, { hidden: true }) === 200, 'Hide rejected');
      await until(() => !players[2].up && primary[2].pc.connectionState === 'closed', 'Hidden player still visible');
      let status;
      try { await open(players[2]); } catch (error) { status = error.status; }
      assert(status === 404 && views.at(-1).pc.connectionState === 'closed', 'Hidden seat could still be watched');
      assert(await window.air(2, { hidden: false }) === 200, 'Show rejected');
      primary[2] = await open(players[2]);
      await connections(primary, 1);
      results.muteAndHide = true;

      assert(await window.policy({ hide: true }) === 409, 'Conflicting privacy setting allowed');
      primary.forEach(v => { v.expectedEnd = true; });
      assert(await window.policy({ directOnly: false }) === 200, 'Explicit mode change failed');
      await until(() => players.every(p => !p.up && !p.sharer.senders().length)
        && primary.every(v => v.pc.connectionState === 'closed'), 'Old media survived policy change');
      assert(await window.policy({ hide: true }) === 200 && await window.policy({ directOnly: true }) === 409,
        'Hide IP did not exclude Direct only');
      const hidden = await (await grid()).json();
      assert(hidden.ice.length === 1 && hidden.ice[0].urls.every(u => u.startsWith('turn:')), 'Grid policy exposed direct candidates');
      await until(async () => (await window.networkCounts()).hiddenPolls === 10, 'Privacy setting missed a player', 13000);
      assert(await window.policy({ hide: false }) === 200 && await window.policy({ directOnly: true }) === 200,
        'Failed to explicitly restore Direct only');
      const direct = await (await grid()).json();
      assert(direct.directOnly && !direct.ice.length, 'Unexpected credentials after restoring Direct only');
      const rejoined = await Promise.all(players.map(p => open(p)));
      primary.splice(0, primary.length, ...rejoined);
      await sample('afterPolicyChange', primary, 1, 1400);
    }
    primary.forEach(v => { v.expectedEnd = true; });
    await window.revokeAccess();
    await until(() => players.every(p => !p.up && !p.sharer.senders().length), 'Revoked sender remained');
    await until(() => primary.every(v => v.pc.connectionState === 'closed'), 'Revoked receiver remained');
    assert((await grid()).status === 403, 'Revoked PD still has grid access');
    results.afterRevocation = players.reduce((n, p) => n + p.up, 0);
    results.closedReceivers = views.filter(v => v.pc.connectionState === 'closed').length;
    assert(results.closedReceivers === views.length, 'Receiver survived teardown');
    assert(!results.relayed && !problems.length, problems[0] || 'Relayed media observed');
    return results;
  } finally {
    views.forEach(close); players.forEach(p => p.close()); await context.close();
  }
}

(async () => {
  const { buildApp, dropStream } = await import('../control/dist/app.js');
  const { openDb } = await import('../control/dist/db.js');
  const { newToken } = await import('../control/dist/tokens.js');
  const { sweep } = await import('../control/dist/sweep.js');
  const db = openDb(':memory:');
  db.setSetting('direct-only', 'on');
  const app = await buildApp({ db, cfg: { publicOrigin: origin, dataKey: randomBytes(32).toString('hex'), secureCookies: true,
    stun: [], turn: [], isecOrigin: 'https://unused.invalid', opsDir: '/nonexistent' } });
  const make = (n, label) => {
    const auth = newToken(), team = n < 5 ? 'A' : 'B', seat = 'M1-' + team + (n % 5 + 1);
    const p = db.createSeatPlayer({ seat, name: seat + ' ' + label, ref: null, team, tokenHash: auth.hash, tokenEnc: app.ctx.box.seal(auth.token) });
    return { label, stream: p.stream, token: auth.token };
  };
  const seats = Array.from({ length: 10 }, (_, i) => make(i, 'Camera' + (i + 1)));
  const access = newToken(), pd = db.createViewer('Practice', access.hash, 'M1', null);
  const browser = await chromium.launch({ args: ['--disable-background-networking', '--autoplay-policy=no-user-gesture-required'] });
  let requests = 0, offers = 0, denied = 0, failed = 0;
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const controls = resilience && await require('./resilience.cjs')(page, app, seats);
    await page.exposeFunction('replaceSeat', () => {
      const before = db.playerByStream(seats[9].stream);
      db.revokePlayer(before.id); dropStream(app.ctx, before.stream);
      return make(9, 'Substitute');
    });
    await page.exposeFunction('revokeAccess', () => { db.revokeViewer(pd.id); sweep(app.ctx); });
    await page.route('**/*', async route => {
      const request = route.request(), target = new URL(request.url());
      if (target.origin !== origin) { denied++; return route.abort(); }
      const path = target.pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Offline rehearsal</title>' });
      if (/^\/static\/[\w-]+\.js$/.test(path)) return route.fulfill({ contentType: 'text/javascript', body: await readFile(join(__dirname, '../control/public', path.slice(8))) });
      if (!path.startsWith('/api/')) return route.abort();
      requests++;
      if (request.method() === 'POST' && path.startsWith('/api/direct/')) offers++;
      const headers = { ...request.headers(), origin };
      delete headers['content-length'];
      // Stop both new requests and responses already held by a long poll.
      if (controls && controls.drop(path, request)) return route.abort();
      const response = await app.inject({ method: request.method(), url: path + target.search, headers, payload: request.postDataBuffer() ?? undefined });
      if (controls && controls.drop(path, request)) return route.abort();
      if (controls) controls.observe(target, request, response);
      if (response.statusCode >= 400 && ![403, 404, 409].includes(response.statusCode)) failed++;
      const out = {};
      for (const h of ['content-type', 'location']) if (response.headers[h]) out[h] = response.headers[h];
      let body = response.rawPayload;
      // Production always has a STUN URL. This offline fixture configures none.
      // Chromium requires [] instead of [{ urls: [] }] for host-only gathering.
      if (response.statusCode === 200 && (path === '/api/grid' || path === '/api/player/direct')) {
        const message = response.json();
        if (message.ice?.length === 1 && message.ice[0].urls.length === 0 && message.directOnly
            && !message.ice[0].credential && !message.ice[0].username) {
          message.ice = [];
          body = JSON.stringify(message);
        } else if (message.ice?.length && !(controls && controls.allowPolicy(path, request, message))) { denied++; return route.abort(); }
      }
      await route.fulfill({ status: response.statusCode, headers: out, body }).catch(() => {});
    });
    await page.goto(origin);
    const result = await page.evaluate(rehearsal, { seats, access: access.token, seconds, resilience });
    if (controls) { controls.verify(); result.network = controls.counts; }
    if (denied || failed || offers !== (resilience ? 36 : 22)) throw new Error('Unexpected requests or offer count');
    console.log(JSON.stringify({ browser: browser.version(), requests, offers, denied, failed, ...result }, null, 2));
  } catch (error) { console.error({ requests, offers, denied, failed }); throw error; }
  finally { await browser.close(); await app.close(); db.raw.close(); }
})().catch(error => {
  // Never print SDP, access links, credentials or addresses in a benchmark log.
  console.error('Rehearsal failed:', String(error.message).split('\n')[0].replace(/https?:\/\/\S+|[\w-]{32,}/g, '[redacted]'));
  process.exitCode = 1;
});
