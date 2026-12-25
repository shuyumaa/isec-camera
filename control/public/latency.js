import { $, api, dialogs, put } from './ui.js';
import { covers } from './board-core.js';
import { firstFrame, watch } from './watch.js';
import { calibrate, isBright, summary } from './latency-core.js';
// Flashes a box, watches it come back through the player's camera, and measures the time between.
const COLS = 32, ROWS = 18, FLASHES = 20;
const video = $('video'), flash = $('flash');
let state = null, stop = null;
dialogs();

try {
  state = await api('GET', '/api/status');
  $('access').replaceChildren(...state.viewers.map(v => new Option(v.name, v.id)));
  const players = () => {
    const v = state.viewers.find(x => x.id === $('access').value);
    $('player').replaceChildren(...state.players.filter(p => p.live && covers(v, p)).map(p => new Option(p.name, p.stream)));
    put($('error'), !state.viewers.length ? 'Create PD access on the Players page first.' : $('player').options.length ? '' : 'Nobody is live with this access. Go live on the player’s page, then reload this one.');
  };
  $('access').onchange = players; players();
} catch { put($('error'), 'Can’t reach the server. Reload to try again.'); }

const canvas = document.createElement('canvas'); canvas.width = COLS; canvas.height = ROWS;
const g = canvas.getContext('2d', { willReadFrequently: true });
function cells() {
  g.drawImage(video, 0, 0, COLS, ROWS);
  const d = g.getImageData(0, 0, COLS, ROWS).data, out = new Uint8Array(COLS * ROWS);
  for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
  return out;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
/** Resolves with the time the new colour was put on screen. */
const show = on => new Promise(r => requestAnimationFrame(() => { flash.toggleAttribute('data-on', on); requestAnimationFrame(t => r(t)); }));
/** Every new video frame, with the time it is shown. */
function frames(run) {
  let on = true;
  const each = video.requestVideoFrameCallback ? () => video.requestVideoFrameCallback((now, m) => { if (on) { run(m.expectedDisplayTime ?? now); each(); } }) : () => requestAnimationFrame(t => { if (on) { run(t); each(); } });
  each();
  return () => { on = false; };
}

$('setup').onsubmit = async e => {
  e.preventDefault();
  const button = $('setup').querySelector('button'), say = t => put($('step'), t);
  button.disabled = true; put($('error'), '');
  for (const id of ['median', 'p95', 'rtt', 'seen']) put($(id), '–');
  const ended = stop = new AbortController();
  try {
    say('Connecting…');
    const { token } = await api('GET', `/api/viewers/${$('access').value}/token`), grid = await (await fetch('/api/grid', { headers: { Authorization: 'Bearer ' + token }, credentials: 'omit' })).json();
    let pc = null;
    await watch({ url: `/api/direct/${$('player').value}`, token, stun: grid.stun, video, signal: ended.signal, onFail: () => ended.abort(), onPeer: x => { pc = x; } });
    await firstFrame(video);
    say('Finding the box in the picture…');
    const samples = [];
    for (let i = 0; i < 6; i++) { await show(i % 2 === 1); await wait(900); samples.push({ on: i % 2 === 1, cells: cells() }); }
    const picked = calibrate(samples);
    if (!picked) throw new Error('The camera doesn’t see the box flash. Move it closer, dim the room, and try again.');
    const times = [];
    let changed = 0, want = false, done = null;
    const end = frames(t => { if (done && isBright(picked, cells()) === want) { times.push(t - changed); done(); done = null; } });
    let on = true;
    for (let i = 0; i < FLASHES && !ended.signal.aborted; i++) {
      say(`Flash ${i + 1} of ${FLASHES}`);
      want = on = !on;
      const seen = new Promise(r => { done = r; });
      changed = await show(on);
      await Promise.race([seen, wait(3000)]); done = null;
      await wait(250 + Math.random() * 300);
    }
    end();
    if (ended.signal.aborted) throw new Error('The camera stopped during the test. Start it again.');
    const s = summary(times);
    if (!s) throw new Error('No flash came back. Check that the camera still sees the box.');
    put($('median'), `${s.median} ms`); put($('p95'), `${s.p95} ms`); put($('seen'), `${times.length} of ${FLASHES}`);
    let rtt; (await pc?.getStats())?.forEach(r => { if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime != null) rtt = r.currentRoundTripTime; });
    if (rtt != null) put($('rtt'), `${Math.round(rtt * 1000)} ms`);
    say('Finished');
  } catch (x) {
    say('Stopped'); put($('error'), x.status === 404 ? 'That player isn’t live any more. Reload this page.' : x.status ? 'Couldn’t connect to this player’s camera. Try again.' : x.message);
  } finally { ended.abort(); flash.removeAttribute('data-on'); button.disabled = false; }
};
addEventListener('pagehide', () => stop?.abort());
