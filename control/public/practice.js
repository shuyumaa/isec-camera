import { createSharer } from './direct.js';
import { limitSender, post } from './player-core.js';
import { createTrouble } from './practice-core.js';
import { $, api, h, press, put, toast } from './ui.js';
/*
 * Ten players who don't exist, so that PDs can practise. This page draws their pictures, speaks for them, and shares them the way a
 * player's page does. An admin takes one off the network or slows it down, and the PDs see what they would see on a match day.
 */
const WIDTH = 640, HEIGHT = 360, FPS = 15, SLOW_FPS = 2;
const BACK = { A: '#1d3a5f', B: '#5b3a1e' }, SKIN = { A: '#8fb3de', B: '#e0b48c' };
let players = [], station = 0, sound = null, trouble = null, timers = [];

/** The time on the picture, next to a clock, shows how late it arrives. */
function draw(p, now) {
  if (p.what === 'slow' && now - p.drawn < 1000 / SLOW_FPS) return;
  p.drawn = now;
  const { g, side, name } = p, sway = Math.sin(now / 900 + p.i) * 10, talks = p.until > now;
  g.fillStyle = BACK[side]; g.fillRect(0, 0, WIDTH, HEIGHT);
  g.fillStyle = SKIN[side];
  g.beginPath(); g.ellipse(320 + sway, 158, 62, 76, 0, 0, 7); g.fill();
  g.beginPath(); g.ellipse(320 + sway / 2, 372, 150, 118, 0, 0, 7); g.fill();
  g.fillStyle = BACK[side];
  for (const x of [-24, 24]) { g.beginPath(); g.arc(320 + sway + x, 146, 7, 0, 7); g.fill(); }
  g.beginPath(); g.ellipse(320 + sway, 190, 18, talks ? 4 + 8 * Math.abs(Math.sin(now / 90)) : 2, 0, 0, 7); g.fill();
  g.fillStyle = '#fff'; g.font = '600 30px Figtree, sans-serif'; g.fillText(name, 24, 46);
  g.font = '400 24px Figtree, sans-serif'; g.fillText(new Date().toLocaleTimeString('en-GB') + '.' + Math.floor(Date.now() % 1000 / 100), 508, 46);
}

/** A hum in syllables. It's only there to be heard and seen as speech. */
function voice(i) {
  const o = sound.createOscillator(), g = sound.createGain(), out = sound.createMediaStreamDestination();
  o.type = 'triangle'; o.frequency.value = 110 + i * 13; g.gain.value = 0; o.connect(g).connect(out); o.start();
  return { track: out.stream.getAudioTracks()[0], say(ms) {
    for (let t = 0; t < ms / 1000; t += .22) { const at = sound.currentTime + t; g.gain.setTargetAtTime(.25, at, .02); g.gain.setTargetAtTime(.03, at + .15, .02); }
    g.gain.setTargetAtTime(0, sound.currentTime + ms / 1000, .02);
  } };
}
function speak() {
  const now = performance.now(), well = players.filter(p => p.what !== 'off' && p.until < now), p = well[Math.floor(Math.random() * well.length)];
  if (!p) return;
  const ms = 1500 + Math.random() * 3500;
  p.until = now + ms; p.voice.say(ms);
}

const limits = (p, small) => p.what === 'slow' ? { kbps: 40, fps: SLOW_FPS, scale: 4 } : small ? { kbps: 150, fps: FPS, scale: 2 } : { kbps: 600, fps: FPS, scale: 1 };
function make({ seat, name, token }, i) {
  const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT }), p = { i, seat, name, token, side: seat[3], what: '', views: 0, online: false, drawn: -Infinity, until: 0,
    g: canvas.getContext('2d', { alpha: false }), track: canvas.captureStream(FPS).getVideoTracks()[0], voice: voice(i), small: new WeakMap() };
  p.sharer = createSharer({ token, device: crypto.randomUUID().replaceAll('-', '').padEnd(43, 'A'), limit: 5, track: () => p.track, voice: () => p.voice.track,
    tune: (to, small) => { p.small.set(to, small); return limitSender(to, limits(p, small)); },
    onViews: n => { p.views = n; show(p); }, onOnline: up => { p.online = up; show(p); }, onEnd: gone, onBlocked() {}, onEnding() {}, onMuted() {} });
  const button = (what, label) => h('button', { class: 'btn secondary', 'aria-pressed': 'false', 'data-what': what, onclick: () => set(p, p.what === what ? '' : what) }, label);
  p.state = h('span', { class: 'badge' }); p.watched = h('small');
  p.row = h('tr', {}, h('th', { scope: 'row' }, h('div', { class: 'identity' }, h('span', { class: 'seat' }, seat), h('strong', {}, name))), h('td', { 'data-title': 'Camera' }, p.state, p.watched),
    h('td', { class: 'actions', 'data-title': 'Trouble' }, button('off', 'Drop out'), button('slow', 'Slow network')));
  return p;
}
function show(p) {
  put(p.state, p.what === 'off' ? 'Dropped out' : !p.online ? 'Connecting' : p.what === 'slow' ? 'Slow network' : 'Live');
  p.state.dataset.state = p.what ? 'warn' : p.online ? 'live' : '';
  put(p.watched, p.what === 'off' || !p.views ? '' : p.views === 1 ? '1 view' : `${p.views} views`);
  for (const b of p.row.querySelectorAll('[data-what]')) b.setAttribute('aria-pressed', String(b.dataset.what === p.what));
}
function set(p, what) {
  const before = p.what;
  p.what = what;
  if (what === 'off') { p.online = false; p.sharer.vanish(); } else if (before === 'off') p.sharer.start();
  for (const to of p.sharer.senders()) limitSender(to, limits(p, p.small.get(to)));
  show(p);
}

function report() {
  for (const p of players) if (p.views && p.what !== 'off') post('/api/player/stats', { token: p.token, width: WIDTH, height: HEIGHT, fps: p.what === 'slow' ? SLOW_FPS : FPS, kbps: p.what === 'slow' ? 40 : 600, ...(p.what === 'slow' ? { why: 'network' } : {}) }).catch(() => {});
}

function showing(on) { $('start').hidden = $('where').hidden = on; $('end').hidden = $('running').hidden = !on; }
function halt() {
  for (const t of timers) clearInterval(t);
  for (const p of players) { p.sharer.vanish(); p.track.stop(); }
  sound?.close(); players = []; timers = []; sound = trouble = null; showing(false);
}
/** Another admin ended it, or a match came onto the station. */
function gone() { if (!players.length) return; halt(); refresh(); toast('Practice has ended'); }

async function refresh() {
  const { stations } = await api('GET', '/api/matches'), used = new Set(stations.filter(s => s.match !== 'practice').map(s => s.n)), free = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(n => !used.has(n));
  $('where').replaceChildren(...free.map(n => new Option(`Station ${n}`, `${n}`)));
  $('start').disabled = !free.length;
}

press($('start'), async () => {
  const n = Number($('where').value);
  sound = new AudioContext();   // while the press still counts
  try { ({ players } = await api('POST', '/api/practice', { station: n })); } catch (e) { sound.close(); sound = null; await refresh(); throw e; }
  station = n; players = players.map(make);
  $('rows').replaceChildren(...players.map(p => p.row)); showing(true); $('random').checked = false; $('end').focus();
  for (const p of players) { draw(p, performance.now()); show(p); p.sharer.start(); }
  timers = [setInterval(() => { const now = performance.now(); for (const p of players) if (p.what !== 'off') draw(p, now); }, 1000 / FPS), setInterval(speak, 2600), setInterval(report, 5000),
    setInterval(() => { for (const { who, what } of trouble?.(performance.now()) ?? []) set(players[who], what); }, 500)];
});
$('random').onchange = () => {
  trouble = $('random').checked ? createTrouble(players.map(p => p.i)) : null;
  if (!trouble) for (const p of players) if (p.what) set(p, '');
};
press($('end'), async () => { halt(); await api('POST', '/api/practice', { station, end: true }); await refresh(); toast('Practice ended'); });
let leaving = false;   // because of protect.js
document.addEventListener('tools', () => { leaving = true; });
addEventListener('beforeunload', e => { if (players.length && !leaving) e.preventDefault(); });
addEventListener('pagehide', () => { if (players.length) fetch('/api/practice', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf': document.querySelector('meta[name=csrf]').content }, body: JSON.stringify({ station, end: true }) }).catch(() => {}); });
refresh().catch(e => toast(e.message));
