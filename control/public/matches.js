import { missingIn, reportLine, stepOf } from './board-core.js';
import { $, api, confirmAction, dialogs, every, h, menu, press, put, toast, versus, when } from './ui.js';
// ISEC's matches, and which one is on which station.
let data = null, filter = 'open', previous = '';
const expanded = new Set();
dialogs();

function row(m) {
  const badge = { class: 'badge', 'data-state': 'warn' };
  const missing = missingIn(m).map(([what, who]) => {
    const id = `photo-${who === m.noPhoto ? 'missing' : 'confirm'}-${m.id}`;
    return h('details', { id, open: expanded.has(id) }, h('summary', badge, what), h('small', {}, who.join(', ')));
  });
  if (m.changed) missing.push(h('span', badge, 'Lineup changed'));
  if (!m.ready && !m.station && m.status !== 'completed') missing.push(h('span', badge, 'Needs players on ISEC'));
  return h('tr', {},
    h('th', { scope: 'row' }, h('strong', {}, versus(m)), h('small', {}, m.players.join(' vs ') + ' active'), h('small', {}, [m.event, m.stage].filter(Boolean).join(', ').replaceAll(' · ', ', ')), missing.length ? h('div', { class: 'badges' }, ...missing) : null),
    h('td', { class: 'start' }, when(m.start)),
    h('td', { class: 'where' }, m.status === 'live' ? h('span', { class: 'badge', 'data-state': 'live' }, 'Live') : null, m.station ? h('span', {}, `Station ${m.station}`) : null, m.status === 'upcoming' ? null : h('strong', {}, m.score.join(' to '))),
    h('td', { class: 'actions' }, step(m)));
}
function step(m) {
  const report = m.report && press(h('button', {}, 'Report'), () => showReport(m));
  switch (stepOf(m)) {
    case 'seat': return h('button', { class: 'btn secondary', onclick: () => choose(m) }, 'Put on station');
    case 'report': report.className = 'btn secondary'; return report;
    case 'menu': {
      const update = press(h('button', { disabled: !m.ready }, 'Update players'), async () => { await seat(m, m.station); toast('Players updated'); }), clear = h('button', { class: 'destructive' }, 'Clear station');
      confirmAction(clear, 'Links stop working. Clear?', async () => { await api('POST', `/api/stations/${m.station}`, { action: 'clear', revision: m.revision }); await refresh(); toast('Station cleared'); });
      return menu(`More for ${versus(m)}`, ...[report, update, clear].filter(Boolean));
    }
  }
  return null;
}
const seat = async (m, n, revision = m.revision) => { await api('POST', `/api/stations/${n}`, { action: 'seat', match: m.id, revision, version: m.version }); await refresh(); };
/** The stations, and what is on them. One that is in use asks first. */
function choose(m) {
  const revisions = data.revisions;
  const on = new Map(data.stations.map(s => [s.n, s.match === 'practice' ? 'Practice' : versus(data.matches.find(x => x.id === s.match) ?? { a: { name: 'A match' }, b: { name: 'another team' } })]));
  put($('seat-title'), versus(m));
  $('seats').replaceChildren(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => {
    const button = h('button', { class: 'btn secondary', title: on.get(n) }, on.has(n) ? `Station ${n}\nIn use` : `Station ${n}`), put = async () => { await seat(m, n, revisions[n - 1]); $('seat').close(); toast(`On station ${n}`); };
    if (on.has(n)) confirmAction(button, `Replace station ${n}?`, put); else press(button, put);
    return button;
  }));
  $('seat').showModal();
}

/** How the cameras did. Whoever had trouble comes first. */
async function showReport(m) {
  const { players } = await api('GET', `/api/matches/${encodeURIComponent(m.id)}/report`);
  put($('report-title'), versus(m));
  $('report-rows').replaceChildren(...players.sort((a, b) => Number(!!b.trouble.length) - Number(!!a.trouble.length)).map(p => {
    const r = reportLine(p), cell = (title, text) => h('td', { 'data-title': title }, text);
    return h('tr', {}, h('th', { scope: 'row' }, h('strong', {}, p.name), h('small', {}, p.team ?? p.seat), r.found.length ? h('div', { class: 'badges' }, ...r.found.map(x => h('span', { class: 'badge', 'data-state': 'warn' }, x))) : null, r.again ? h('small', {}, r.again) : null),
      cell('Connected', r.live), cell('Disconnected', r.off), cell('Picture', r.picture), cell('Speed', r.speed), cell('Connection', r.path));
  }));
  $('report').showModal();
}

function render() {
  const { sync } = data, q = $('search').value.trim().toLowerCase();
  const problem = !sync.configured ? 'ISEC isn’t connected. Set ISEC_SECRET in .env on the server.' : sync.error;
  $('stale').hidden = !problem; put($('stale'), problem ?? '');
  const shown = data.matches.filter(m => (filter === 'completed') === (m.status === 'completed') && [m.id, m.a.name, m.b.name, m.a.tag, m.b.tag, m.event, m.stage].some(x => x.toLowerCase().includes(q)));
  const key = JSON.stringify([shown, data.stations]), rows = $('rows');
  if (key !== previous && !rows.querySelector('[aria-expanded=true]')) {
    // Keep the same photo warning open as counts and row order change.
    const focused = rows.querySelector('summary:focus')?.parentElement.id;
    for (const d of rows.querySelectorAll('details')) {
      if (d.open) expanded.add(d.id); else expanded.delete(d.id);
    }
    rows.replaceChildren(...shown.map(row));
    previous = key;
    if (focused) $(focused)?.querySelector('summary').focus({ preventScroll: true });
  }
  $('matches').hidden = !shown.length; $('empty').hidden = !!shown.length;
  put($('empty-title'), q ? 'No matches found' : filter === 'open' ? 'No live or upcoming matches' : 'No finished matches');
}
for (const b of document.querySelectorAll('[data-filter]')) b.onclick = () => { filter = b.dataset.filter; for (const x of document.querySelectorAll('[data-filter]')) x.setAttribute('aria-pressed', String(x === b)); if (data) render(); };
$('search').oninput = () => data && render();
press($('sync'), async () => { const s = await api('POST', '/api/matches/sync'); await refresh(); toast(s.error ?? 'Synced with ISEC'); });
const refresh = every(5000, async current => {
  try { const d = await api('GET', '/api/matches'); if (current()) { data = d; render(); } }
  catch { if (current()) { $('stale').hidden = false; put($('stale'), 'Can’t reach the server. Retrying…'); } }
});
refresh();
