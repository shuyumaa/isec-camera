import { reportLine } from './board-core.js';
import { $, api, dialogs, every, h, press, put, toast, versus, when } from './ui.js';
// ISEC's matches, and which one is on which station.
let data = null, filter = 'open', previous = '';
const LABEL = { live: 'Live', upcoming: 'Upcoming', completed: 'Finished' };
dialogs();

function row(m) {
  const used = new Map(data.stations.map(s => [s.n, s.match]));
  const pick = h('select', { 'aria-label': `Station for ${versus(m)}` }, ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => new Option(used.has(n) ? `Station ${n} (in use)` : `Station ${n}`, `${n}`)));
  pick.value = m.station ?? [1, 2, 3, 4, 5, 6, 7, 8, 9].find(n => !used.has(n)) ?? 1;
  const post = body => api('POST', `/api/stations/${m.station ?? pick.value}`, body);
  const seat = press(h('button', { class: 'btn secondary', disabled: !m.ready }, m.station ? 'Update players' : 'Put on station'), async () => {
    const n = m.station ?? Number(pick.value);
    if (!m.station && used.has(n) && !seat.dataset.sure) { seat.dataset.sure = '1'; seat.textContent = `Replace station ${n}?`; setTimeout(() => { delete seat.dataset.sure; seat.textContent = 'Put on station'; }, 5000); return; }
    await post({ action: 'seat', match: m.id });
    await refresh(); toast(m.station ? 'Players updated' : `On station ${n}`);
  });
  const clear = h('button', { class: 'btn ghost' }, 'Clear');
  clear.onclick = async () => {
    if (!clear.dataset.armed) { clear.dataset.armed = '1'; clear.textContent = 'Links stop working. Clear?'; setTimeout(() => { delete clear.dataset.armed; clear.textContent = 'Clear'; }, 5000); return; }
    try { await post({ action: 'clear' }); await refresh(); toast('Station cleared'); } catch (e) { toast(e.message); }
  };
  const report = m.report && press(h('button', { class: 'btn ghost' }, 'Report'), () => showReport(m));
  const missing = m.status === 'completed' ? [] : [['without a photo', m.noPhoto], ['with a photo to confirm on ISEC', m.unconfirmed]].filter(([, who]) => who.length).map(([what, who]) => h('small', { title: who.join(', ') }, `${who.length} ${what}`));
  const tbd = m.ready ? '' : 'Needs players on ISEC';
  return h('tr', {},
    h('th', { scope: 'row' }, h('strong', {}, versus(m)), h('small', {}, [m.event, m.stage].filter(Boolean).join(', ')), ...missing),
    h('td', { 'data-title': 'Start' }, when(m.start)),
    h('td', { class: 'status' }, h('span', { class: 'badge', 'data-state': m.status === 'live' ? 'live' : null }, LABEL[m.status])),
    h('td', { class: 'actions' }, m.status === 'completed' && !m.station ? [h('span', {}, `${m.score[0]} to ${m.score[1]}`), report || null] : m.station ? [h('span', {}, `Station ${m.station} `), report || null, seat, clear] : tbd ? h('span', { class: 'muted' }, tbd) : [pick, ' ', seat]));
}

/** How the cameras did. Whoever had trouble comes first. */
async function showReport(m) {
  const { players } = await api('GET', `/api/matches/${encodeURIComponent(m.id)}/report`);
  put($('report-title'), versus(m));
  $('report-rows').replaceChildren(...players.sort((a, b) => Number(!!b.trouble.length) - Number(!!a.trouble.length)).map(p => {
    const r = reportLine(p), cell = (title, text) => h('td', { 'data-title': title }, text);
    return h('tr', {}, h('th', { scope: 'row' }, h('strong', {}, p.name), h('small', {}, p.team ?? p.seat), ...r.found.map(x => h('span', { class: 'badge', 'data-state': 'warn' }, x)), r.again ? h('small', {}, r.again) : null),
      cell('On air', r.live), cell('Off air', r.off), cell('Picture', r.picture), cell('Speed', r.speed), cell('Connection', r.path));
  }));
  $('report').showModal();
}

function render() {
  const { sync } = data, q = $('search').value.trim().toLowerCase();
  const problem = !sync.configured ? 'ISEC isn’t connected. Set ISEC_SECRET in .env on the server.' : sync.error;
  $('stale').hidden = !problem; put($('stale'), problem ?? '');
  const shown = data.matches.filter(m => (filter === 'completed') === (m.status === 'completed') && [m.a.name, m.b.name, m.a.tag, m.b.tag, m.event].some(x => x.toLowerCase().includes(q)));
  const key = JSON.stringify([shown, data.stations]);
  if (key !== previous && !$('rows').contains(document.activeElement?.closest('select'))) { previous = key; $('rows').replaceChildren(...shown.map(row)); }
  $('matches').hidden = !shown.length; $('empty').hidden = !!shown.length;
  put($('empty-title'), q ? 'No matches found' : filter === 'open' ? 'No live or upcoming matches' : 'No matches finished this week');
}
for (const b of document.querySelectorAll('[data-filter]')) b.onclick = () => { filter = b.dataset.filter; for (const x of document.querySelectorAll('[data-filter]')) x.setAttribute('aria-pressed', String(x === b)); if (data) render(); };
$('search').oninput = () => data && render();
press($('sync'), async () => { const s = await api('POST', '/api/matches/sync'); await refresh(); toast(s.error ?? 'Synced with ISEC'); });
const refresh = every(5000, async current => {
  try { const d = await api('GET', '/api/matches'); if (current()) { data = d; render(); } }
  catch { if (current()) { $('stale').hidden = false; put($('stale'), 'Can’t reach the server. Retrying…'); } }
});
refresh();
