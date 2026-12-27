import { fillAvatar } from './avatar-core.js';
import { filterPlayers, foundIn, stationOf, testedOf, covers, liveUrl, pdUrl, teamsOf, teamStreams } from './board-core.js';
import { $, api, confirmAction, copy, dialogs, every, h, icon, inTime, press, put, region, submit, toast, versus } from './ui.js';
import { readPhoto } from './photo.js';
import { drawCard, fileName, toBlob, zip } from './card.js';
import { save } from './save.js';
// The admin board.
const board = $('board'), pdSelect = $('pd-select'), pdList = $('pd-list'), pdScope = $('pd-scope');

let state = { players: [], viewers: [], checks: [], stations: [], now: 0 };
const rows = new Map();
let filter = 'all', selectedId = null, visiblePlayers = [], teams = [];

const fmtRate = k => !k ? '–' : k >= 1000 ? `${(k / 1000).toFixed(1)} Mbps` : `${k} kbps`;

function makeRow(id) {
  const name = h('strong'), team = h('span'), seat = h('span', { class: 'seat' });
  const label = h('span', { class: 'badge' });
  const note = h('span', { class: 'note' }), status = h('td', { class: 'status' }, label, note);
  const values = ['Picture', 'Bitrate'].map(title => h('td', { 'data-title': title }));
  const qr = h('button', { class: 'btn ghost', onclick: () => showLink(id) }, icon('qr'), 'Camera link');
  const copyBtn = h('button', { class: 'btn ghost', onclick: () => copyLinks(id) }, icon('copy'), 'Copy view link');
  const mic = airButton('muted', 'mic'), cam = airButton('hidden', 'cam');
  const root = h('tr', {}, h('th', { scope: 'row' }, h('div', { class: 'identity' }, seat, h('div', {}, name, team))),
    status, ...values, h('td', { class: 'air' }, mic.root, cam.root), h('td', { class: 'actions' }, qr, copyBtn));
  return { root, name, team, seat, label, note, values, qr, copyBtn, mic, cam };
}

/** Turns mics or cameras off for every viewer, or on again. `show` says for whom. */
function airButton(what, sign, text) {
  let ids = [], off = false;
  const mark = icon(sign), word = text && h('span');
  const root = h('button', { class: 'btn ghost', type: 'button', onclick: async () => {
    root.disabled = true;
    try { await api('POST', '/api/players/air', { ids, [what]: !off }); await refresh(); } catch (e) { toast(e.message); } finally { root.disabled = false; }
  } }, mark, word);
  return { root, show(players, who) {
    ids = players.map(p => p.id); off = players.every(p => p[what]);
    root.setAttribute('aria-pressed', String(off));
    mark.firstElementChild.setAttribute('href', `#i-${sign}${off ? '-off' : ''}`);
    const does = what === 'muted' ? off ? 'Unmute' : 'Mute' : off ? 'Show' : 'Hide';
    root.title = `${does} ${who}`; root.setAttribute('aria-label', root.title);
    if (word) put(word, text(off));
  } };
}
/** Above a team's players: what acts on all of them. */
function makeTeam(key) {
  const name = h('strong'), mic = airButton('muted', 'mic', off => off ? 'Unmute team' : 'Mute team');
  const link = h('button', { class: 'btn ghost', onclick: () => copyTeam(key) }, icon('copy'), 'Copy team link');
  const root = h('tr', { class: 'team' }, h('th', { scope: 'rowgroup', colspan: '4' }, name), h('td', { colspan: '2' }, mic.root, link));
  return { root, name, mic, link };
}

const nameOf = p => p.seat && p.name.startsWith(p.seat + ' ') ? p.name.slice(p.seat.length + 1) : p.name;
const matchOf = p => p.seat ? state.stations.find(s => s.n === Number(p.seat[1]))?.match ?? null : null;

/** A program that acts as a camera can show anything. */
const virtual = name => !name || /virtual/i.test(name) ? name : `Virtual camera: ${name}`;
const testedAt = at => new Date(at).toLocaleString([], new Date(at).toDateString() === new Date().toDateString() ? { timeStyle: 'short' } : { day: 'numeric', month: 'short' });

function updateRow(row, p, status, access) {
  const live = p.live;
  put(row.name, nameOf(p)); put(row.team, p.team ?? ''); put(row.seat, p.seat ?? '');
  put(row.label, status.label);
  put(row.note, [...(live || !p.test ? [] : [...foundIn(p.test).slice(1), testedAt(p.test.at)]), virtual((live ?? p.test)?.camera)].filter(Boolean).join(', '));
  row.label.dataset.state = status.warn ? 'warn' : status.done ? 'done' : { live: 'live', issue: 'warn' }[status.kind] ?? '';
  if (row.root.dataset.kind !== status.kind) row.root.dataset.kind = status.kind;
  const values = [
    live?.width ? `${live.width} × ${live.height}${live.fps ? `, ${live.fps} fps` : ''}` : '–',
    fmtRate(live?.kbps),
  ];
  row.values.forEach((cell, i) => put(cell, values[i]));
  row.qr.title = `Camera link for ${p.name}`;
  row.copyBtn.title = covers(access, p) ? `Copy view link for ${p.name}` : 'Choose PD access that covers this player';
  row.mic.show([p], nameOf(p)); row.cam.show([p], `${nameOf(p)}’s camera`);
  row.copyBtn.disabled = !covers(access, p); row.copyBtn.hidden = !state.viewers.length;
}

function renderBoard() {
  const { counts, visible } = filterPlayers(state.players, state.now, $('station').value, $('search').value, filter);
  const access = state.viewers.find(v => v.id === pdSelect.value);
  for (const btn of document.querySelectorAll('[data-filter]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.filter === filter));
    put(btn.querySelector('span'), String(counts[btn.dataset.filter]));
  }
  visiblePlayers = visible.map(({ p }) => p);
  teams = teamsOf(state.players);
  const lines = [], left = new Set(visible);
  for (const team of [...teams, null]) {
    const here = [...left].filter(v => !team || team.players.includes(v.p));
    if (team && here.length) lines.push([team.key, () => makeTeam(team.key), row => {
      put(row.name, team.name); row.mic.show(team.players, team.name);
      row.link.disabled = !team.players.every(p => covers(access, p)); row.link.hidden = !state.viewers.length;
    }]);
    for (const v of here) { left.delete(v); lines.push([v.p.id, () => makeRow(v.p.id), row => { updateRow(row, v.p, v.status, access); if (team) put(row.team, ''); }]); }
  }
  const ids = new Set(lines.map(([id]) => id));
  for (const [id, row] of rows) if (!ids.has(id)) { row.root.remove(); rows.delete(id); }
  lines.forEach(([id, make, update], i) => {
    if (!rows.has(id)) rows.set(id, make());
    const row = rows.get(id);
    update(row);
    if (board.children[i] !== row.root) board.insertBefore(row.root, board.children[i] ?? null);
  });
  const empty = !state.players.length;
  $('tools').hidden = empty; $('links').hidden = empty || !state.viewers.length;
  $('lineup').hidden = !visible.length;
  $('empty').hidden = !!visible.length;
  if (!visible.length) {
    put($('empty-title'), empty ? 'No players yet' : counts.all && filter === 'attention' ? 'No cameras need attention' : 'No players match');
    $('clear').hidden = empty;
  }
  const covered = visiblePlayers.filter(p => covers(access, p)).length;
  $('copy-grid').disabled = $('copy-pd').disabled = !access;
  $('copy-all').disabled = !covered;
  put($('copy-all'), `Copy ${covered || ''} view link${covered === 1 ? '' : 's'}`.replace('  ', ' '));
}

for (const b of document.querySelectorAll('[data-filter]')) b.onclick = () => { filter = b.dataset.filter; renderBoard(); };
$('search').oninput = $('station').onchange = pdSelect.onchange = renderBoard;
$('clear').onclick = () => {
  filter = 'all'; $('station').value = ''; $('search').value = ''; renderBoard(); $('search').focus();
};

// Rebuild the selects only when their inputs change. Never silently widen an access scope.
let previousRoster = '', previousAccess = '';
function renderOptions() {
  const roster = JSON.stringify(state.players.map(p => [p.id, p.name]));
  const access = JSON.stringify(state.viewers);
  if (roster === previousRoster && access === previousAccess) return;
  if (roster !== previousRoster) {
    const station = $('station'), prev = station.value, scope = pdScope.value;
    const choices = [...new Set(state.players.map(stationOf))];
    station.replaceChildren(new Option('All stations', ''), ...choices.map(s => new Option(s === 'manual' ? 'Manual' : 'Station ' + s.slice(1), s)));
    station.hidden = choices.length < 2;
    if (choices.includes(prev) && !station.hidden) station.value = prev;
    const stations = choices.filter(s => s !== 'manual');
    pdScope.replaceChildren(new Option('All players', ''), ...stations.map(s => new Option('Station ' + s.slice(1), s)), ...state.players.map(p => new Option(p.name, p.stream)));
    if (scope && !stations.includes(scope) && !state.players.some(p => p.stream === scope)) {
      const missing = new Option('Choose players', scope); missing.disabled = true; pdScope.add(missing);
    }
    pdScope.value = scope;
  }
  const scopeName = v => /^M[1-9]$/.test(v.stream) ? 'Station ' + v.stream.slice(1) : v.stream ? state.players.find(p => p.stream === v.stream)?.name ?? 'Empty seat' : 'All players';
  const prev = pdSelect.value;
  pdSelect.replaceChildren(new Option('Choose PD access', ''), ...state.viewers.map(v => new Option(v.stream === null ? v.name : `${v.name} (${scopeName(v)})`, v.id)));
  if (state.viewers.some(v => v.id === prev)) pdSelect.value = prev;
  else if (!previousAccess && state.viewers.length === 1) pdSelect.selectedIndex = 1;
  pdList.replaceChildren(...state.viewers.map(v => {
    const grid = h('button', { class: 'btn ghost', onclick: () => copyAccess(v.id, pdUrl, 'PD link') }, 'Copy PD link');
    const revoke = h('button', { class: 'btn destructive' }, 'Revoke');
    confirmAction(revoke, 'Revoke access?', async () => {
      await api('POST', `/api/viewers/${v.id}/revoke`);
      await refresh(); toast('PD access revoked');
    });
    const expires = v.expiresAt ? 'Expires ' + new Date(v.expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Never expires';
    return h('li', {}, h('div', {}, h('strong', {}, v.name), h('span', {}, scopeName(v)), h('span', {}, expires)), h('div', {}, grid, revoke));
  }));
  previousRoster = roster; previousAccess = access;
}

const noAccess = 'That didn’t work. This access may have ended.';
async function copyAccess(id, url, what) {
  try { await copy(url(state.origin, (await api('GET', `/api/viewers/${id}/token`)).token), what); }
  catch { toast(noAccess); }
}
$('copy-grid').onclick = () => copyAccess(pdSelect.value, liveUrl, 'Grid link');
$('copy-pd').onclick = () => copyAccess(pdSelect.value, pdUrl, 'PD link');
const copyTeam = key => { const team = teams.find(t => t.key === key); if (team) copyAccess(pdSelect.value, (origin, token) => liveUrl(origin, token, teamStreams(team)), 'Team link'); };

async function copyLinks(id) {
  const v = state.viewers.find(x => x.id === pdSelect.value);
  const players = visiblePlayers.filter(p => (!id || p.id === id) && covers(v, p));
  if (!players.length) return;
  try {
    const { token } = await api('GET', `/api/viewers/${v.id}/token`);
    if (v.id !== pdSelect.value) return;
    const lines = players.map(p => (id ? '' : p.name + '\t') + liveUrl(state.origin, token, p.stream));
    await copy(lines.join('\n'), lines.length === 1 ? 'View link' : `${lines.length} view links`);
  } catch { toast(noAccess); }
}
$('copy-all').onclick = () => copyLinks();

const linkDialog = $('player-link');
let requestId = 0;
function conceal() {
  requestId++; selectedId = null; delete linkDialog.dataset.rotation; $('secret').replaceChildren();
  $('manual').querySelector('textarea').value = '';
}
dialogs(d => { if (d === linkDialog) conceal(); });
async function showLink(id, data) {
  const p = data?.player ?? state.players.find(p => p.id === id);
  if (!p) return;
  const request = ++requestId;
  selectedId = id;
  const listed = state.players.find(x => x.id === id);
  $('link-title').textContent = p.name;
  renderPhoto(listed ?? p);
  $('secret').textContent = 'Loading camera link…';
  if (!linkDialog.open) linkDialog.showModal();
  try {
    const r = data ?? await api('GET', `/api/players/${id}/link`);
    if (request !== requestId || !linkDialog.open) return;
    linkDialog.dataset.rotation = String(p.rotatedAt);
    const card = cardOf(listed ?? p);
    const blob = await toBlob(await drawCard({ ...card, link: r.link, qr: r.qr }));
    const src = await dataUrl(blob);
    if (request !== requestId || !linkDialog.open) return;
    const img = h('img', { class: 'cardimg', src, alt: 'Invite card with the camera link and its QR code', width: 288, height: 384 });
    const file = () => new File([blob], fileName(card.p), { type: 'image/png' });
    const sharing = navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] }) && matchMedia('(pointer: coarse)').matches;
    $('secret').replaceChildren(img,
      h('div', { class: 'row' },
        sharing ? press(h('button', { class: 'btn' }, 'Share card'), () => navigator.share({ files: [file()] }).catch(() => {}))
          : press(h('button', { class: 'btn' }, icon('copy'), 'Copy card'), async () => {
            try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('Card copied'); }
            catch { save(blob, fileName(card.p)); toast('Card saved'); }
          }),
        press(h('button', { class: 'btn secondary' }, 'Save card'), async () => save(blob, fileName(card.p))),
        press(h('button', { class: 'btn secondary' }, 'Copy camera link'), () => copy(r.link, 'Camera link'))));
  } catch {
    if (request === requestId) $('secret').textContent = 'Couldn’t load the link. Try again.';
  }
}
const cardOf = p => ({ p: { name: nameOf(p), seat: p.seat, team: p.team }, m: matchOf(p) });
const dataUrl = blob => new Promise(res => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(blob); });

async function saveCards(players, name) {
  const files = [];
  for (const p of players) {
    const r = await api('GET', `/api/players/${p.id}/link`), card = cardOf(p);
    const blob = await toBlob(await drawCard({ ...card, link: r.link, qr: r.qr }));
    files.push({ name: fileName(card.p), bytes: new Uint8Array(await blob.arrayBuffer()) });
  }
  if (files.length) save(zip(files), `ISEC camera ${name}.zip`);
}

// ---- matches on stations ----
let previousStations = '';
function renderStations() {
  const key = JSON.stringify(state.stations.map(s => [s.n, s.keep, s.match, s.endsIn === null ? 0 : s.endsIn ? 1 : 2]));
  if (key !== previousStations) {
    previousStations = key;
    $('stations').hidden = !state.stations.length;
    $('station-list').replaceChildren(...state.stations.map(s => {
      const over = s.endsIn === 0, ending = s.endsIn > 0;
      const act = (label, action, done) => press(h('button', { class: 'btn secondary' }, label), async () => { await api('POST', `/api/stations/${s.n}`, { action }); await refresh(); toast(done); });
      const end = h('button', { class: 'btn destructive' }, 'End now');
      confirmAction(end, 'Stop these cameras?', async () => { await api('POST', `/api/stations/${s.n}`, { action: 'end' }); await refresh(); });
      return h('li', {}, h('div', {}, h('strong', {}, `Station ${s.n}: ${s.match ? versus(s.match) : 'match no longer on ISEC'}`),
        h('span', { 'data-station': s.n }, '')),
      h('div', {}, press(h('button', { class: 'btn ghost' }, 'Save all cards'), () => saveCards(state.players.filter(p => p.seat?.startsWith(`M${s.n}-`)), `station ${s.n}`)),
        over ? act('Turn cameras back on', 'keep', 'Cameras can go live again') : ending ? act('Keep on', 'keep', 'Cameras stay on') : null, over ? null : end));
    }));
  }
  const ready = n => { const { ok, of } = testedOf(state.players, n); return of ? `. ${ok} of ${of} tested` : ''; };
  for (const s of state.stations) put(document.querySelector(`[data-station="${s.n}"]`),
    s.endsIn === 0 ? 'Match over. Cameras are off.' : s.endsIn ? `Match over. Cameras stop in ${inTime(s.endsIn)}.`
      : s.match?.status === 'live' ? `Live, ${s.match.score.join(' to ')}` : s.match?.status === 'completed' ? 'Match over. Cameras stay on.' : s.match ? `Upcoming${ready(s.n)}` : 'Cameras stay on.');
}

// ---- people to check ----
const WHY = { tries: 'Three misses', nophoto: 'No usable photo', teamphoto: 'Photo uploaded by the team', busy: 'Automatic check was busy', engine: 'Automatic check failed', asked: 'Asked for an admin', live: 'May be a photo or a screen' };
let previousChecks = '';
function renderChecks() {
  const key = state.checks.map(c => c.id + c.at + c.picture).join();
  if (key === previousChecks) return;
  previousChecks = key;
  $('reviews').hidden = !state.checks.length;
  $('review-list').replaceChildren(...state.checks.flatMap(c => {
    const p = state.players.find(p => p.id === c.player);
    if (!p) return [];
    const pic = (src, alt, none, caption) => h('figure', {}, src ? h('img', { class: 'face', src, alt }) : h('p', { class: 'face' }, none), h('figcaption', {}, caption));
    const act = (label, cls, action, done) => press(h('button', { class: 'btn ' + cls }, label), async () => { await api('POST', `/api/checks/${c.id}`, { action }); await refresh(); toast(done); });
    return h('li', {}, h('div', { class: 'pair' },
      pic(photoOf(p), `Photo of ${p.name}`, 'No photo', p.photo === 'own' ? 'Photo added by an admin' : 'ISEC photo'),
      pic(c.picture && `/api/checks/${c.id}/picture`, 'At the camera now', 'No picture', 'Now'),
      pic(`/api/checks/${c.id}/picture/turned`, `The same person, turned to the ${c.side === 'left' ? 'right' : 'left'}`, '', c.side === 'left' ? 'Should face right' : 'Should face left')),
    h('h3', {}, p.name), WHY[c.note] ? h('p', { class: 'muted' }, WHY[c.note]) : null, c.camera ? h('p', {}, h('span', { class: 'badge', 'data-state': 'warn' }, virtual(c.camera))) : null,
    h('div', { class: 'row' }, act('Approve', '', 'approve', `${p.name} approved`), act('Give 3 more tries', 'secondary', 'retry', 'They can try again'), act('Refuse', 'destructive', 'refuse', `${p.name} refused`)));
  }));
}

// ---- the photo a player is compared with ----
const photoOf = p => p.photo && `/api/players/${p.id}/photo?v=${p.photoV}`;
function renderPhoto(p) {
  $('allow').hidden = !['needed', 'review', 'refused'].includes(p.check);
  $('recheck').hidden = p.check !== 'passed';
  const vpn = p.vpn?.state;
  $('vpn').hidden = !vpn; put($('vpn'), vpn === 'allowed' ? 'Block VPN' : 'Allow VPN');
  $('vpn-from').hidden = vpn !== 'on'; put($('vpn-from'), p.vpn?.country ? `VPN on, connecting from ${region(p.vpn.country)}` : 'VPN on');
  const off = state.face === 'off', src = off ? null : photoOf(p);
  $('photo').hidden = off;
  put($('photo-text'), { own: 'Your photo', isec: 'ISEC photo', team: 'Uploaded by the team. You decide.' }[p.photo] ?? (p.ref ? 'No photo. You decide.' : 'No photo, no check'));
  $('photo-img').hidden = !src;
  if (src && $('photo-img').getAttribute('src') !== src) $('photo-img').src = src;
  $('photo-live').hidden = !p.live;
  put($('photo-pick'), p.photo === 'own' ? 'Change photo' : p.photo ? 'Use another photo' : 'Add photo');
  $('photo-remove').hidden = p.photo !== 'own';
}
const photoFile = $('photo-file');
let photoFor = null;   // a phone hides the page for its file picker, which closes the dialog
$('photo-pick').onclick = () => { photoFor = selectedId; photoFile.value = ''; photoFile.click(); };
photoFile.onchange = async () => {
  const file = photoFile.files[0], id = photoFor;
  if (!file || !id) return;
  $('photo-pick').disabled = true;
  try { await api('POST', `/api/players/${id}/photo`, await readPhoto(file)); toast('Photo saved'); await refresh(); }
  catch (e) { toast(e.message); }
  finally { $('photo-pick').disabled = false; }
};
press($('photo-remove'), async () => { await api('POST', `/api/players/${selectedId}/photo/remove`); await refresh(); toast('Photo removed'); });

confirmAction($('rotate'), 'Replace and disconnect?', async () => {
  const id = selectedId;
  const data = await api('POST', `/api/players/${id}/rotate`);
  if (selectedId === id && linkDialog.open) await showLink(id, data);
  await refresh();
});
confirmAction($('remove'), 'Remove and disconnect?', async () => {
  const id = selectedId;
  await api('POST', `/api/players/${id}/revoke`);
  if (id === selectedId) linkDialog.close();
  await refresh(); toast('Player removed');
});
confirmAction($('allow'), 'Let them in unchecked?', async () => { await api('POST', `/api/players/${selectedId}/allow`); await refresh(); toast('Check skipped'); });
press($('recheck'), async () => { await api('POST', `/api/players/${selectedId}/recheck`); await refresh(); toast('They can check in again'); });
press($('vpn'), async () => {
  const allow = state.players.find(p => p.id === selectedId)?.vpn?.state !== 'allowed';
  await api('POST', `/api/players/${selectedId}/vpn`, { allow }); await refresh(); toast(allow ? 'VPN allowed' : 'VPN blocked');
});
// ---- choosing players: everyone on ISEC by team, or a name typed by hand ----
const picker = $('picker'), people = $('people'), addForm = $('add-player');
let asked = 0;
const chosen = () => [...people.querySelectorAll('input:checked:enabled')];
function renderPick() {
  const n = chosen().length, q = $('pick-search').value.trim().toLowerCase();
  $('pick-add').disabled = !n;
  put($('pick-add'), n ? `Add ${n} player${n > 1 ? 's' : ''}` : 'Add players');
  let any = false;
  for (const team of people.children) {
    const all = team.dataset.find.includes(q);
    let shown = false;
    for (const p of team.querySelectorAll('label')) { p.hidden = !all && !p.dataset.find.includes(q); shown ||= !p.hidden; }
    team.hidden = !shown; any ||= shown;
    const boxes = [...team.querySelectorAll('label:not([hidden]) input:enabled')], button = team.querySelector('button');
    button.hidden = !boxes.length;
    put(button, boxes.every(b => b.checked) ? 'Clear' : 'Select all');
  }
  if (people.childElementCount) put($('pick-none'), any ? '' : 'Nobody found');
}
const rosterPhoto = p => p.photo && `/api/roster/${encodeURIComponent(p.ref)}/photo?v=${p.photo}`;
/** Gets everyone's photo into the browser's cache once the board is up, a few at a time, so that the picker opens complete. */
async function preload() {
  const { teams } = await api('GET', '/api/roster').catch(() => ({ teams: [] })), todo = teams.flatMap(t => t.players).map(rosterPhoto).filter(Boolean);
  const next = () => {
    const src = todo.shift();
    if (src) { const img = Object.assign(new Image(), { fetchPriority: 'low' }); img.onload = img.onerror = next; img.src = src; }
  };
  for (let i = 0; i < 4; i++) next();
}
function person(p, has) {
  const face = h('span', { class: 'avatar' });
  fillAvatar(face, p.name, rosterPhoto(p));
  return h('label', { class: 'person', 'data-find': p.name.toLowerCase() }, h('input', { type: 'checkbox', value: p.ref, disabled: has.has(p.ref), checked: has.has(p.ref) }), face, h('span', {}, p.name));
}
function byHand() { $('pick').close(); $('add-photo').hidden = state.face === 'off'; $('create').showModal(); }
$('add').onclick = async () => {
  const request = ++asked;
  people.replaceChildren(); $('pick-add').disabled = true; put($('pick-none'), 'Loading players…'); $('pick').showModal();
  const { teams } = await api('GET', '/api/roster').catch(() => ({ teams: null }));
  if (request !== asked || !$('pick').open) return;
  if (!teams) { put($('pick-none'), 'Can’t reach the server. Try again.'); return; }
  if (!teams.length) return byHand();
  const has = new Set(state.players.map(p => p.ref));
  people.replaceChildren(...teams.map((t, i) => {
    const team = h('section', { 'aria-labelledby': `team-${i}`, 'data-find': `${t.name} ${t.school}`.toLowerCase() },
      h('header', {}, h('h3', { id: `team-${i}` }, t.name, ' ', h('span', {}, t.school)), h('button', { class: 'btn ghost', type: 'button', onclick: () => {
        const boxes = [...team.querySelectorAll('label:not([hidden]) input:enabled')], on = !boxes.every(b => b.checked);
        for (const b of boxes) b.checked = on;
        renderPick();
      } })),
      h('div', { class: 'people' }, ...t.players.map(p => person(p, has))));
    return team;
  }));
  put($('pick-none'), ''); renderPick();
};
$('by-hand').onclick = byHand;
$('pick-search').oninput = renderPick;
$('pick-search').onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };   // finding someone isn't adding them
people.onchange = renderPick;
let added = [];
submit(picker, async () => {
  const { ids } = await api('POST', '/api/players/many', { refs: chosen().map(b => b.value) });
  await refresh(); $('pick').close();
  if (ids.length === 1) return showLink(ids[0]);
  added = ids; put($('added-title'), `${ids.length} players added`); $('added').showModal();
});
const addedPlayers = () => state.players.filter(p => added.includes(p.id));
press($('added-cards'), () => saveCards(addedPlayers(), 'players'));
press($('added-links'), async () => {
  const lines = await Promise.all(addedPlayers().map(async p => `${p.name}\t${(await api('GET', `/api/players/${p.id}/link`)).link}`));
  await copy(lines.join('\n'), 'Camera links');
});
$('access').onclick = () => $('pd').showModal();
submit(addForm, async ({ name, photo }) => {
  const rgb = photo?.size && !$('add-photo').hidden ? await readPhoto(photo) : null;
  const data = await api('POST', '/api/players', { name });
  const problem = rgb && await api('POST', `/api/players/${data.player.id}/photo`, rgb).then(() => null, e => e.message);
  await refresh();
  if ($('create').open) { $('create').close(); await showLink(data.player.id, data); }
  if (problem) toast(`${problem} The player was added without it.`);
});
submit($('add-pd'), async ({ name, stream, hours }) => {
  if (stream === undefined) throw new Error('Choose players.');
  const data = await api('POST', '/api/viewers', { name, stream: stream || null, hours: Number(hours) });
  $('pd').close(); await refresh(); pdSelect.value = data.viewer.id; renderBoard(); toast('PD access created');
});

const refresh = every(2000, async current => {
  try {
    const data = await api('GET', '/api/status');
    if (!current()) return;
    state = data;
    const selected = state.players.find(p => p.id === selectedId);
    if (selectedId && (!selected || (linkDialog.dataset.rotation && Number(linkDialog.dataset.rotation) !== selected.rotatedAt))) linkDialog.close();
    $('stale').hidden = true;
    if (selected && linkDialog.open) renderPhoto(selected);
    renderOptions(); renderBoard(); renderStations(); renderChecks();
  } catch {
    if (!current()) return;
    $('stale').hidden = false; put($('stale'), 'Can’t reach the server. Retrying…');
  }
});
function hideSecrets() { linkDialog.close(); $('manual').close(); conceal(); }
document.addEventListener('visibilitychange', () => { if (document.hidden) hideSecrets(); });
addEventListener('pagehide', hideSecrets);
refresh();
addEventListener('load', () => setTimeout(preload, 1000));
