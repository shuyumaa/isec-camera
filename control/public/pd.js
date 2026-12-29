// The PD's page: their cameras as OBS scenes, and as links. It works with the PD's own link, so no sign-in.
import { fiveOf, liveUrl, teamsOf, teamStreams } from './board-core.js';
import { sceneCollection } from './obs-core.js';
import { $, copy, h, icon, toast } from './ui.js';
import { save } from './save.js';

const KEY = 'pd-access';
let token = location.hash.slice(1);
if (token) history.replaceState(null, '', location.pathname);
try { if (token) sessionStorage.setItem(KEY, token); else token = sessionStorage.getItem(KEY) ?? ''; } catch { /* until a reload */ }

let feeds = [], shown = '', exported = '';
/** The link for the scene that changes by itself. */
const follows = () => link($('auto').checked ? 'auto' : 'watched');
const link = streams => liveUrl(location.origin, token, streams);
const row = (name, note, streams) => h('li', {}, h('div', {}, h('strong', {}, name), h('span', {}, note)),
  h('button', { class: 'btn ghost', type: 'button', onclick: () => copy(streams === null ? follows() : link(streams), 'Link') }, icon('copy'), 'Copy link'));

function fail(text) { $('wait').textContent = text; $('wait').hidden = false; $('ready').hidden = $('grid').hidden = true; }
async function refresh() {
  if (!/^[\w-]{43}$/.test(token)) return fail('Open the PD link an admin sent you.');
  const r = await fetch('/api/grid', { headers: { Authorization: 'Bearer ' + token }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000) }).catch(() => null);
  if (r?.status === 403) return fail('This link has ended. Ask an admin for a new one.');
  try {
    if (!r?.ok) throw new Error();
    const data = await r.json();
    if (!Array.isArray(data.feeds) || !data.feeds.every(f => typeof f?.stream === 'string' && typeof f.name === 'string')) throw new Error();
    feeds = data.feeds;
    $('save').disabled = $('all').disabled = $('views').inert = false;
    if (feeds.length) {
      const teams = teamsOf(feeds), next = JSON.stringify(feeds.map(f => [f.stream, f.name, f.seat, f.team]));
      if (next !== shown) $('views').replaceChildren(row('All cameras', '', ''), row('Observed player', '', null), ...teams.map(t => row(t.name, '1920 × 216', teamStreams(t))), ...feeds.map(f => row(f.name, f.seat ?? '', f.stream)));
      shown = next;
      $('grid').href = link(); $('grid').hidden = $('ready').hidden = false; $('wait').hidden = true;
    } else fail('No players yet');
    if (feeds.length && exported && exported !== shown) {
      $('wait').textContent = 'Lineup changed. Export OBS again.';
      $('wait').hidden = false;
    }
    if (feeds.length) await game().catch(() => {});
  } catch {
    if (!feeds.length) fail('Can’t reach the server. Retrying…');
    else {
      $('wait').textContent = 'Lineup out of date';
      $('wait').hidden = false;
      $('save').disabled = $('all').disabled = $('views').inert = true;
    }
  } finally { setTimeout(refresh, 10_000); }
}

const ask = (path, init = {}) => fetch('/api/observer' + path, { ...init, headers: { Authorization: 'Bearer ' + token, ...init.headers }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000) });
/** What CS2 says, and the names in it that no player goes with. */
let asked = '';
async function game() {
  const r = await ask('').then(r => r.ok ? r.json() : null, () => null);
  if (!r) return;
  $('game').textContent = !r.on ? 'No signal from CS2' : r.name ? `Watching ${r.name}` : 'CS2 connected';
  const next = JSON.stringify([r.unknown, feeds.map(f => [f.stream, f.name])]);
  if (next === asked || $('unknown').contains(document.activeElement)) return;
  asked = next;
  $('unknown').replaceChildren(...r.unknown.map(u => h('li', {}, h('label', { class: 'field' }, `Who is ${u.name}?`, h('select', { onchange: async e => {
    const done = await ask('/player', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ steamid: u.steamid, stream: e.target.value }) }).catch(() => null);
    e.target.blur();
    if (done?.ok) game(); else toast('That didn’t work. Try again.');
  } }, h('option', { value: '' }, 'Choose a player'), ...feeds.map(f => h('option', { value: f.stream }, f.name)))))));
}
refresh();

$('all').onclick = () => copy(feeds.map(f => `${f.name}\t${link(f.stream)}`).join('\n'), feeds.length === 1 ? 'Link' : `${feeds.length} links`);
$('file').onclick = async () => {
  const r = await ask('/file').catch(() => null);
  if (!r?.ok) return toast('That didn’t work. Try again.');
  save(await r.blob(), 'gamestate_integration_isec_camera.cfg'); toast('File saved');
};
$('save').onclick = () => {
  const scenes = sceneCollection(feeds.map(f => ({ name: f.name, url: link(f.stream) })),
    teamsOf(feeds).map(t => ({ name: t.name, cameras: fiveOf(t.players).map(p => feeds.indexOf(p)) })), follows());
  save(new Blob([JSON.stringify(scenes, null, 1)], { type: 'application/json' }), 'ISEC Camera OBS.json');
  exported = shown; $('wait').hidden = true;
  toast('Scenes saved');
};
