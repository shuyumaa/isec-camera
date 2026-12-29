// Local browser experiment only. Uses a synthetic picture, two peers and in-page signaling.
// From an environment with Playwright: node e2e/ice-bench.cjs 30
// Add --restricted for delayed signaling, emulated P2P impairment and a verified media outage.
// Use --blocked instead as a negative control. Deliver valid signaling but drop every WebRTC packet.
// Reports restart from restoration of traffic, including the new exchange. No production protocol changes.
const network = require('./webrtc-network.cjs');
const restricted = process.argv.includes('--restricted');
const blocked = process.argv.includes('--blocked');
if (restricted && blocked) throw new Error('Choose only one network profile.');
const conditions = { latency: 25, packetLoss: 1, packetQueueLength: 64, packetReordering: true };
const { chromium } = require('playwright');
const count = Number(process.argv.slice(2).find(arg => !['--restricted', '--blocked'].includes(arg)) ?? 10);
if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('Choose 1 to 100 trials.');

async function trial({ trickle, restricted, blocked }) {
  const camera = document.createElement('canvas'), paint = camera.getContext('2d');
  camera.width = 320; camera.height = 180;
  const draw = setInterval(() => { paint.fillStyle = Math.random() > .5 ? 'white' : 'black'; paint.fillRect(0, 0, 320, 180); }, 33);
  const stream = camera.captureStream(30);
  const viewer = new RTCPeerConnection({ iceServers: [] }), player = new RTCPeerConnection({ iceServers: [] });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const results = { startup: null, restart: null, relayed: false, candidates: 0, outage: false, stale: 0, confirmedBlock: false };
  const ufrag = pc => /^a=ice-ufrag:(\S+)/m.exec(pc.localDescription.sdp)[1];
  const delayed = new Map();
  const decodedFrames = async () => [...(await viewer.getStats()).values()].find(r => r.type === 'inbound-rtp')?.framesDecoded;
  let generation = 0, error = false;
  async function exchange(from, to) {
    const version = generation, pending = [];
    let ready = false;
    const send = async candidate => {
      if (!candidate.candidate) return;
      if (version !== generation) { results.stale++; return; }
      if (candidate.type === 'relay') { results.relayed = true; error = true; return; }
      if (!ready) { pending.push(candidate); return; }
      if (restricted && generation === 1 && !delayed.has(from)) delayed.set(from, () => send(candidate));
      if (candidate.usernameFragment && !to.remoteDescription.sdp.includes('a=ice-ufrag:' + candidate.usernameFragment)) return;
      try { await to.addIceCandidate(candidate); results.candidates++; } catch { error = true; }
    };
    from.onicecandidate = e => { if (trickle && e.candidate) send(e.candidate); };
    await from.setLocalDescription();
    const end = performance.now() + 5000;
    if (!trickle) while ((from.iceGatheringState !== 'complete' || !from.localDescription.sdp.includes('a=candidate:')) && performance.now() < end) await sleep(10);
    const { type, sdp } = from.localDescription;
    const body = trickle ? sdp.replace(/^a=(candidate:.*|end-of-candidates)\r?\n/gm, '') : sdp;
    if (restricted) await sleep(50);
    await to.setRemoteDescription({ type, sdp: body });
    ready = true;
    if (generation > 1) await delayed.get(from)?.(); // Replay one old candidate after the restart.
    for (const c of pending) await send(c);
  }
  async function run() {
    const old = generation && ufrag(viewer);
    if (restricted && generation) {
      await window.impair(true);
      await sleep(250); // Drain packets already in the jitter buffer.
      const before = await decodedFrames();
      await sleep(350);
      const after = await decodedFrames();
      await window.impair(false);
      results.outage = before > 0 && before === after;
      if (!results.outage) return null;
    }
    generation++;
    const start = performance.now();
    if (generation > 1) viewer.restartIce();
    await exchange(viewer, player);
    if (generation === 1) {
      const [tx] = player.getTransceivers();
      tx.direction = 'sendonly';
      await tx.sender.replaceTrack(stream.getVideoTracks()[0]);
    }
    await exchange(player, viewer);
    if (old && old === ufrag(viewer)) return null;
    if (blocked) {
      // Count an expected block only if negotiation succeeded, both peers
      // advertised direct candidates, and no media or transport connected.
      const negotiated = () => [viewer, player].every(pc => pc.signalingState === 'stable'
        && /^a=candidate:/m.test(pc.remoteDescription.sdp));
      const end = performance.now() + 1500;
      while (performance.now() < end) {
        if (viewer.connectionState === 'connected' || player.connectionState === 'connected'
          || await decodedFrames() > 0) return null;
        await sleep(40);
      }
      results.confirmedBlock = negotiated() && !error;
      return null;
    }
    let prior;
    while (performance.now() - start < 6500 && !error) {
      const stats = await viewer.getStats();
      let selected = false, decoded = 0;
      stats.forEach(s => {
        if (s.type === 'inbound-rtp') decoded += s.framesDecoded || 0;
        if (s.type !== 'transport') return;
        const pair = stats.get(s.selectedCandidatePairId);
        if (!pair) return;
        const types = [pair.localCandidateId, pair.remoteCandidateId].map(id => stats.get(id)?.candidateType);
        if (types.includes('relay')) results.relayed = true;
        const local = stats.get(pair.localCandidateId);
        selected = pair.state === 'succeeded' && types.every(Boolean) && local.usernameFragment === ufrag(viewer);
      });
      prior ??= generation === 1 ? 0 : decoded;
      if (viewer.connectionState === 'connected' && selected && decoded > prior) return Math.round(performance.now() - start);
      await sleep(15);
    }
    return null;
  }
  try {
    viewer.addTransceiver('video', { direction: 'recvonly' });
    results.startup = await run();
    if (results.startup !== null) results.restart = await run();
  } catch { /* Only return aggregate outcomes. SDP and network addresses stay here. */ }
  finally { clearInterval(draw); viewer.close(); player.close(); stream.getTracks().forEach(t => t.stop()); }
  return results;
}

function summary(rows, key) {
  const times = rows.map(r => r[key]).filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = q => times[Math.ceil(q * times.length) - 1] ?? null;
  return { attempts: rows.length, failures: rows.length - times.length, medianMs: percentile(.5), p95Ms: percentile(.95) };
}
(async () => {
  const browser = await chromium.launch({ args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    await page.route('**/*', r => r.abort());
    if (blocked) {
      const apply = await network(page);
      await apply({ packetLoss: 100 });
    } else if (restricted) {
      const apply = await network(page);
      const impair = blocked => apply(blocked ? { packetLoss: 100 } : conditions);
      await page.exposeFunction('impair', impair);
      await impair(false);
    }
    const results = { complete: [], trickle: [] };
    for (let i = 0; i < count; i++) {
      for (const mode of i % 2 ? ['trickle', 'complete'] : ['complete', 'trickle']) {
        const row = await page.evaluate(trial, { trickle: mode === 'trickle', restricted, blocked });
        results[mode].push(row);
      }
    }
    for (const [mode, rows] of Object.entries(results)) {
      if (blocked) {
        const confirmed = rows.filter(r => r.confirmedBlock && !r.relayed).length;
        console.log(JSON.stringify({ mode, browser: browser.version(), profile: 'blocked', packetLoss: 100,
          observationMs: 1500, attempts: rows.length, confirmed, unexpected: rows.length - confirmed }));
        if (confirmed !== rows.length) process.exitCode = 1;
        continue;
      }
      const ok = rows.filter(r => r.startup !== null);
      console.log(JSON.stringify({ mode, browser: browser.version(), profile: restricted ? 'restricted' : 'baseline',
        ...(restricted ? { conditions, signalingDelayMs: 50, outageMs: 600, outagesVerified: rows.filter(r => r.outage).length,
          staleCandidatesIgnored: rows.reduce((sum, r) => sum + r.stale, 0) } : {}),
        startup: summary(rows, 'startup'), restart: summary(ok, 'restart'),
        relayed: rows.filter(r => r.relayed).length, candidatesDelivered: rows.reduce((sum, r) => sum + r.candidates, 0) }));
      if (rows.some(r => r.relayed || r.startup === null || r.restart === null || (restricted && !r.outage)
        || (mode === 'trickle' && (!r.candidates || (restricted && r.stale !== 2))))) process.exitCode = 1;
    }
  } finally { await browser.close(); }
})();
