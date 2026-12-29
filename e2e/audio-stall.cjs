// Playwright + Chromium: node e2e/audio-stall.cjs. Two disposable pages, no service, devices or uploads.
// A four-second stall on the recording page leaves native media callbacks queued at Stop.
// Run the synthetic sender in a separate renderer so both tracks keep arriving throughout.
const { chromium } = require('playwright');
const { join } = require('node:path');
const assert = require('node:assert/strict');

async function fixture(browser, role) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const origin = 'https://' + role + '.invalid';
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Audio check</title>' });
    if (url.pathname === '/stall') {
      await new Promise(resolve => setTimeout(resolve, 4000));
      return route.fulfill({ body: 'done' });
    }
    if (!/^\/(?:record|clips|timeline)-core\.js$/.test(url.pathname)) return route.abort();
    return route.fulfill({ path: join(__dirname, '../control/public', url.pathname) });
  });
  await page.goto(origin);
  await page.evaluate(() => {
    const pc = window.pc = new RTCPeerConnection({ iceServers: [] });
    window.describe = async () => {
      await pc.setLocalDescription();
      if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') resolve(); };
      });
      return pc.localDescription.toJSON();
    };
  });
  return page;
}
async function send() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
  const paint = canvas.getContext('2d');
  let frame = 0, green = 40;
  window.cue = () => setTimeout(() => { green = 220; }, 2000);
  setInterval(() => {
    paint.fillStyle = 'rgb(' + (++frame % 255) + ',' + green + ',80)';
    paint.fillRect(0, 0, 320, 180);
  }, 33);
  const stream = canvas.captureStream(30);
  const audio = new AudioContext(), tone = audio.createOscillator(), mic = audio.createMediaStreamDestination();
  const volume = audio.createGain();
  volume.gain.value = .04;
  tone.connect(volume).connect(mic);
  tone.start();
  await audio.resume();
  stream.addTrack(mic.stream.getAudioTracks()[0]);
  for (const track of stream.getTracks()) window.pc.addTrack(track, stream);
  return window.describe();
}
async function receive(offer) {
  const video = window.video = Object.assign(document.createElement('video'), { muted: true, autoplay: true });
  window.pc.ontrack = e => { video.srcObject = e.streams[0]; };
  await window.pc.setRemoteDescription(offer);
  return window.describe();
}
async function exercise() {
  const { createRecording } = await import('/record-core.js');
  const { createClips } = await import('/clips-core.js');
  const folder = await navigator.storage.getDirectory();
  const types = ['video/webm;codecs=vp8,opus'];
  let saved, problem;
  const onProblem = why => { problem = why; };
  const recording = createRecording({ folder, types, onProblem });
  const clips = createClips({ folder, types, onProblem, onSaved: name => { saved = name; } });
  const later = await folder.getDirectoryHandle('later', { create: true });
  const control = createRecording({ folder: later, types, onProblem });
  const sample = async () => {
    const stats = await window.pc.getStats();
    const inbound = [...stats.values()].filter(r => r.type === 'inbound-rtp');
    const audio = inbound.find(r => r.kind === 'audio'), video = inbound.find(r => r.kind === 'video');
    const rate = stats.get(audio.codecId).clockRate;
    return { audioMs: (audio.totalSamplesReceived - audio.concealedSamples) * 1000 / rate, frames: video.framesDecoded };
  };
  const before = await sample();
  const start = performance.now();
  for (const tape of [recording, clips, control]) tape.add('1', 'Test', window.video.srcObject, 180);
  clips.save('Practice');
  await new Promise(resolve => setTimeout(resolve, 830));
  // Synchronous on purpose. Playwright holds this request in memory, blocking just the
  // recorder's main thread without spinning a CPU or slowing the synthetic sender.
  const delay = new XMLHttpRequest();
  delay.open('GET', '/stall', false);
  delay.send();
  const elapsedMs = Math.round(performance.now() - start);
  // Deliberately no yield after the stall. Stop has to drain its own pending media.
  const [failed] = await Promise.all([recording.stop(), clips.stop()]);
  if (failed || problem || !saved) throw new Error(problem || failed || 'Missing clip');
  const after = await sample();
  // The renderer may drop video during the stall. A third recording checks that it resumes.
  await new Promise(resolve => setTimeout(resolve, 1000));
  const controlMs = Math.round(performance.now() - start);
  if (await control.stop() || problem) throw new Error('Control recording failed');
  const audio = new AudioContext();
  const inspect = async dir => {
    const files = [];
    for await (const f of dir.values()) if (f.kind === 'file' && f.name.endsWith('.webm')) files.push(f);
    if (files.length !== 1) throw new Error('Expected a single file');
    const file = await files[0].getFile();
    const decoded = await audio.decodeAudioData(await file.arrayBuffer());
    // Check the tone throughout the take.
    const pcm = decoded.getChannelData(0), step = decoded.sampleRate / 10;
    let silentMs = 0;
    for (let i = 0; i + step <= pcm.length; i += step) {
      if (!pcm.subarray(i, i + step).some(x => Math.abs(x) > .001)) silentMs += 100;
    }
    const video = Object.assign(document.createElement('video'), { muted: true });
    video.src = URL.createObjectURL(file);
    await new Promise((resolve, reject) => {
      video.onended = resolve;
      video.onerror = () => reject(new Error('Unreadable recording'));
      video.playbackRate = 4;
      video.play().catch(reject);
    });
    // Playback duration alone would miss a frozen picture with intact sound.
    const pixel = document.createElement('canvas').getContext('2d');
    pixel.drawImage(video, 0, 0, 1, 1);
    const latePicture = pixel.getImageData(0, 0, 1, 1).data[1] > 150;
    URL.revokeObjectURL(video.src);
    return { audioMs: Math.round(decoded.duration * 1000), silentMs, latePicture,
      playbackMs: Math.round(video.currentTime * 1000), frames: video.getVideoPlaybackQuality().totalVideoFrames };
  };
  const moment = await folder.getDirectoryHandle(saved);
  const [full, clip, resumed] = await Promise.all([inspect(folder), inspect(moment), inspect(later)]);
  await audio.close();
  return { elapsedMs, receivedMs: Math.round(after.audioMs - before.audioMs), receivedFrames: after.frames - before.frames,
    full, clip, controlMs, resumed };
}
async function run() {
  const browser = await chromium.launch({ args: ['--disable-background-networking', '--autoplay-policy=no-user-gesture-required'] });
  const timer = setTimeout(() => browser.close(), 30000);
  try {
    const source = await fixture(browser, 'source'), receiver = await fixture(browser, 'recording');
    const answer = await receiver.evaluate(receive, await source.evaluate(send));
    await source.evaluate(sdp => window.pc.setRemoteDescription(sdp), answer);
    await receiver.waitForFunction(() => window.video.currentTime >= .7);
    await source.evaluate(() => { window.cue(); });
    const result = await receiver.evaluate(exercise);
    console.log(JSON.stringify({ browser: browser.version(), ...result }, null, 2));
    assert(result.elapsedMs >= 4800, 'Recorder stall missing');
    assert(result.receivedMs >= result.elapsedMs - 250, 'Missing incoming audio');
    // Allow for encoder startup and a final incomplete Opus packet.
    for (const kind of ['full', 'clip', 'resumed']) {
      const file = result[kind];
      const duration = kind === 'resumed' ? result.controlMs : result.elapsedMs;
      assert(file.audioMs >= duration - 250, kind + ' lost audio at stop');
      assert(file.audioMs <= duration + 150, kind + ' kept recording after stop');
      assert.equal(file.silentMs, 0, kind + ' lost the test tone');
      assert(file.playbackMs >= duration - 250 && file.frames >= 2, kind + ' failed playback');
    }
    assert(result.resumed.latePicture && result.resumed.frames > result.full.frames, 'No new video after stall');
  } finally { clearTimeout(timer); await browser.close(); }
}
run().catch(error => {
  // Keep local candidates and session descriptions out of logs.
  console.error(error instanceof assert.AssertionError ? error.message : 'Offline audio check failed at ' + error.name);
  process.exitCode = 1;
});
