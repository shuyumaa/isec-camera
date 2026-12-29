// node e2e/recording-series.cjs with Playwright, Chromium, ffprobe and FFmpeg.
// Three short maps. Test the recorder independently of transport (hub/main_test.go).
// Every asset is fulfilled in memory. No devices, peers, saved footage or live sites.
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const assert = require('node:assert/strict');

// --shared exercises the grid's single encoder per feed with both outputs on.
const shared = process.argv.includes('--shared');

async function record({ map, shared }) {
  const { createRecording } = await import('/record-core.js');
  const { createClips } = await import('/clips-core.js');
  const audio = new AudioContext({ sampleRate: 48000 });
  await audio.resume();
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle('map' + map, { create: true });
  const problems = [];
  const pool = shared ? new Map() : undefined;
  const options = { folder, pool, types: ['video/webm;codecs=vp8,opus'], onProblem: why => problems.push(why) };
  const main = createRecording(options);
  let moment;
  const clips = createClips({ ...options, onSaved: name => { moment = name; } });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const cameras = new Map();
  let drawn = 0;
  function add(id) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 854, height: 480 });
    const paint = canvas.getContext('2d');
    const stream = canvas.captureStream(30);
    const tone = audio.createOscillator(), gain = audio.createGain(), mic = audio.createMediaStreamDestination();
    tone.frequency.value = 330 + id * 20;
    tone.connect(gain).connect(mic);
    gain.gain.value = .025;
    tone.start();
    stream.addTrack(mic.stream.getAudioTracks()[0]);
    // A change in brightness and tone amplitude on the same tick provides a sync reference.
    let frame = 0;
    const start = performance.now();
    const timer = setInterval(() => {
      const bright = Math.floor((performance.now() - start) / 1000) % 2;
      gain.gain.value = bright ? .18 : .025;
      paint.fillStyle = bright ? '#ddd' : '#333';
      paint.fillRect(0, 0, canvas.width, canvas.height);
      paint.fillStyle = '#789';
      paint.fillRect((frame++ * 8) % 800, 200, 50, 50);
      drawn++;
    }, 1000 / 30);
    cameras.set(id, () => {
      clearInterval(timer);
      tone.stop();
      stream.getTracks().forEach(track => track.stop());
    });
    for (const tape of [main, clips]) tape.add(String(id), 'Camera' + id, stream, 480);
  }
  const started = performance.now();
  for (let i = 1; i <= 10; i++) add(i);
  await sleep(2500);
  clips.save('Map ' + map);
  await sleep(2500);
  if (map === 2) {
    for (const tape of [main, clips]) tape.remove('1');
    cameras.get(1)();
    await sleep(1000);
    add(1);
  } else await sleep(1000);
  // Leave enough time to measure sync in the file after the shared clip cut.
  await sleep(shared ? 8500 : 6000);
  const ms = Math.round(performance.now() - started);
  const frames = drawn;
  const [failure] = await Promise.all([main.stop(), clips.stop()]);
  for (const close of cameras.values()) close();
  await audio.close();
  if (failure || problems.length || !moment) throw new Error('Recorder failed ' + (failure || problems[0] || 'clip'));
  if (pool?.size) throw new Error('A recorder is still attached');
  const timeline = main.clips();
  const files = [];
  for (const [kind, dir] of [['full', folder], ['clip', await folder.getDirectoryHandle(moment)]]) {
    for await (const handle of dir.values()) {
      if (!handle.name.endsWith('.webm')) continue;
      const file = await handle.getFile();
      const span = kind === 'full' && timeline.find(c => c.file === file.name);
      files.push({ kind, camera: Number(/^Camera(\d+)/.exec(file.name)[1]), bytes: file.size, ms: span && span.to - span.from,
        data: new Uint8Array(await file.arrayBuffer()).toBase64() });
    }
  }
  return { map, ms, frames, files };
}

function inspect(file) {
  const input = Buffer.from(file.data, 'base64');
  const run = (binary, args) => execFileSync(binary, ['-v', 'error', '-threads', '1', '-i', 'pipe:0', ...args], { input, maxBuffer: 8 << 20 });
  const packets = JSON.parse(run('ffprobe', ['-show_entries', 'packet=codec_type,pts_time,duration_time', '-of', 'json'])).packets;
  const pts = kind => packets.filter(p => p.codec_type === kind).map(p => Math.round(+p.pts_time * 1000));
  const audio = pts('audio'), video = pts('video');
  const pixels = run('ffmpeg', ['-an', '-vf', 'crop=16:16:0:0,scale=1:1,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']);
  const pcm = run('ffmpeg', ['-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']);
  assert.equal(pixels.length, video.length);
  if (file.kind === 'full') {
    assert(video[0] < 500 && file.ms - video.at(-1) < 500, 'Incomplete video');
    assert(Math.abs(file.ms - pcm.length / 96) < 500, 'Incomplete audio');
  }
  const loud = [];
  let silentMs = 0;
  for (let offset = 0; offset + 960 <= pcm.length; offset += 960) {
    let peak = 0;
    for (let j = offset; j < offset + 960; j += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(j)));
    if (peak < 32) silentMs += 10;
    loud.push(peak > 2700);
  }
  const transitions = (values, at) => values.flatMap((v, i) => i && v !== values[i - 1] ? [at(i)] : []);
  const changes = transitions(loud, i => audio[0] + i * 10);
  const flashes = transitions(Array.from(pixels, b => b > 128), i => video[i]);
  // Compare complete cue pairs only. Stop can land in the middle of the last
  // transition. A missing cue in the interior must still fail the test.
  const last = Math.min(video.at(-1), audio.at(-1)) - 200;
  const times = flashes.filter(t => t < last), sound = changes.filter(t => t < last);
  assert.equal(times.length, sound.length, 'Missing sync cue');
  const offsets = times.map((time, i) => time - sound[i]);
  assert(offsets.length >= 2 && audio.length && video.length);
  const gap = (times, period) => Math.max(0, ...times.slice(1).map((t, i) => t - times[i] - period));
  return { frames: video.length, audioMs: Math.round(pcm.length / 96), silentMs,
    audioGapMs: gap(audio, Math.round(+packets.find(p => p.codec_type === 'audio').duration_time * 1000)),
    videoGapMs: gap(video, 0), offsetMs: Math.max(...offsets.map(Math.abs)), driftMs: Math.abs(offsets.at(-1) - offsets[0]) };
}

async function run() {
  const browser = await chromium.launch({ args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', '--autoplay-policy=no-user-gesture-required'] });
  const timeout = setTimeout(() => browser.close(), 75000);
  const series = [];
  let peakRSSKiB = 0;
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const cdp = await browser.newBrowserCDPSession();
    const sample = async () => {
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
      const rss = execFileSync('ps', ['-o', 'rss=', '-p', processInfo.map(p => p.id).join(',')], { encoding: 'utf8' });
      peakRSSKiB = Math.max(peakRSSKiB, rss.trim().split(/\s+/).reduce((n, r) => n + Number(r), 0));
      return processInfo.reduce((n, p) => n + p.cpuTime, 0);
    };
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://recorder.invalid') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<title>Offline rehearsal</title>' });
      if (!/^\/(?:record|clips|timeline)-core\.js$/.test(url.pathname)) return route.abort();
      return route.fulfill({ path: join(__dirname, '../control/public', url.pathname) });
    });
    await page.goto('https://recorder.invalid');
    const base = await sample();
    const timer = setInterval(() => sample().catch(() => {}), 1000);
    try {
      for (const map of [1, 2, 3]) series.push(await page.evaluate(record, { map, shared }));
    } finally { clearInterval(timer); }
    console.log(JSON.stringify({ browser: browser.version(), peakRSSKiB, browserCPUSeconds: (await sample()) - base }));
  } finally { clearTimeout(timeout); await browser.close(); }
  for (const { map, ms, frames, files } of series) {
    for (const kind of ['full', 'clip']) {
      const group = files.filter(f => f.kind === kind);
      const segments = shared && kind === 'full' ? 2 : 1;
      assert.equal(group.length, 10 * segments + (map === 2 ? 1 : 0));
      assert.equal(new Set(group.map(f => f.camera)).size, 10);
      const rows = group.map(inspect);
      const worst = key => Math.max(...rows.map(r => r[key]));
      const savedFrames = rows.reduce((n, r) => n + r.frames, 0);
      console.log(JSON.stringify({ map, kind, ms, files: rows.length, bytes: group.reduce((n, f) => n + f.bytes, 0),
        savedFrames, ...(kind === 'full' && { drawn: frames, missing: frames - savedFrames }),
        ...Object.fromEntries(['silentMs', 'audioGapMs', 'videoGapMs', 'offsetMs', 'driftMs'].map(k => [k, worst(k)])) }));
      for (const camera of new Set(group.map(f => f.camera))) {
        const lengths = rows.filter((_, i) => group[i].camera === camera).map(r => r.audioMs);
        const interrupted = map === 2 && camera === 1;
        assert.equal(lengths.length, segments + (interrupted ? 1 : 0));
        const expected = (kind === 'full' ? ms : 10_500) - (interrupted ? 1000 : 0);
        assert(Math.abs(lengths.reduce((n, d) => n + d, 0) - expected) < 500, 'Wrong audio length');
      }
      assert(rows.every(r => r.silentMs < 100 && r.frames > 50 && r.videoGapMs < 500
        && r.audioGapMs < 100 && r.offsetMs < 200 && r.driftMs < 100), 'Media discontinuity');
    }
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
