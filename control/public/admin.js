import { filterPlayers, stationOf, covers, liveUrl } from './board-core.js';
import { $, api, confirmAction, copy, dialogs, every, h, icon, inTime, press, put, submit, toast, versus } from './ui.js';
import { readPhoto } from './photo.js';
import { drawCard, fileName, save, toBlob, zip } from './card.js';
// The admin board.
const board = $('board'), pdSelect = $('pd-select'), pdList = $('pd-list'), pdScope = $('pd-scope');

let state = { players: [], viewers: [], checks: [], stations: [], now: 0 };
const rows = new Map();
let filter = 'all', selectedId = null, visiblePlayers = [];

const fmtRate = k => !k ? '–' : k >= 1000 ? `${(k / 1000).toFixed(1)} Mbps` : `${k} kbps`;
const fmtDur = ms => { const s = Math.max(0, Math.floor(ms / 1000)); const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60; return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`; };

function makeRow(id) {
  const name = h('strong'), team = h('span'), seat = h('span', { class: 'seat' });
  const label = h('span', { class: 'badge' });
  const status = h('td', { class: 'status' }, label);
  const values = ['Picture', 'Bitrate', 'Views', 'Live for'].map(title => h('td', { 'data-title': title }));
  const qr = h('button', { class: 'btn ghost', onclick: () => showLink(id) }, icon('qr'), 'Camera link');
  const copyBtn = h('button', { class: 'btn ghost', onclick: () => copyLinks(id) }, icon('copy'), 'Copy view link');
  const root = h('tr', {}, h('th', { scope: 'row' }, h('div', { class: 'identity' }, seat, h('div', {}, name, team))),
    status, ...values, h('td', { class: 'actions' }, qr, copyBtn));
  return { root, name, team, seat, label, values, qr, copyBtn };
}

const nameOf = p => p.seat && p.name.startsWith(p.seat + ' ') ? p.name.slice(p.seat.length + 1) : p.name;
const matchOf = p => p.seat ? state.stations.find(s => s.n === Number(p.seat[1]))?.match ?? null : null;

function updateRow(row, p, status, access) {
  const live = p.live;
  put(row.name, nameOf(p)); put(row.team, p.team ?? ''); put(row.seat, p.seat ?? '');
  put(row.label, status.label);
  row.label.dataset.state = status.warn ? 'warn' : { live: 'live', issue: 'warn' }[status.kind] ?? '';
  if (row.root.dataset.kind !== status.kind) row.root.dataset.kind = status.kind;
  const values = [
    live?.width ? `${live.width} × ${live.height}${live.fps ? `, ${live.fps} fps` : ''}` : '–',
    fmtRate(live?.kbps),
    live ? String(live.views) : '–',
    live ? fmtDur(state.now - live.since) : '–',
  ];
  row.values.forEach((cell, i) => put(cell, values[i]));
  row.qr.title = `Camera link for ${p.name}`;
  row.copyBtn.title = covers(access, p) ? `Copy view link for ${p.name}` : 'Choose PD access that covers this player';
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
  const ids = new Set(visiblePlayers.map(p => p.id));
  for (const [id, row] of rows) if (!ids.has(id)) { row.root.remove(); rows.delete(id); }
  visible.forEach(({ p, status }, i) => {
    if (!rows.has(p.id)) rows.set(p.id, makeRow(p.id));
    const row = rows.get(p.id);
    updateRow(row, p, status, access);
    if (board.children[i] !== row.root) board.insertBefore(row.root, board.children[i] ?? null);
  });
  const empty = !state.players.length;
  $('tools').hidden = $('links').hidden = empty;
  $('lineup').hidden = !visible.length;
  $('empty').hidden = !!visible.length;
  if (!visible.length) {
    put($('empty-title'), empty ? 'No players yet' : counts.all && filter === 'attention' ? 'No cameras need attention' : 'No players match');
    put($('empty-help'), empty ? 'Put a match on a station, or add a player.' : '');
    $('clear').hidden = empty;
  }
  const covered = visiblePlayers.filter(p => covers(access, p)).length;
  $('copy-grid').disabled = !access;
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
  $('pd-pick').hidden = $('copy-grid').hidden = $('copy-all').hidden = !state.viewers.length;
  $('access-help').hidden = !!state.viewers.length;
  pdList.replaceChildren(...state.viewers.map(v => {
    const grid = h('button', { class: 'btn ghost', onclick: () => copyGrid(v.id) }, 'Copy grid link');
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

const noAccess = 'Couldn’t copy. This access may have ended.';
async function copyGrid(id) {
  try { await copy(liveUrl(state.origin, (await api('GET', `/api/viewers/${id}/token`)).token), 'Grid link'); }
  catch { toast(noAccess); }
}
$('copy-grid').onclick = () => copyGrid(pdSelect.value);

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
let lang = 'en';
try { if (localStorage.getItem('isec-card-lang') === 'zh') lang = 'zh'; } catch { /* optional */ }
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
    let blob;
    const img = h('img', { class: 'cardimg', alt: 'Invite card with the camera link and its QR code', width: 288, height: 384 });
    const paint = async () => {
      const made = await toBlob(await drawCard({ ...card, link: r.link, qr: r.qr, lang }));
      if (request !== requestId) return;
      blob = made; img.src = await dataUrl(made);
    };
    const pick = h('div', { class: 'seg', role: 'group', 'aria-label': 'Card language' }, ...[['en', 'English'], ['zh', '中文']].map(([k, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(k === lang), onclick: e => {
        lang = k; try { localStorage.setItem('isec-card-lang', k); } catch {}
        for (const b of pick.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
        paint();
      } }, label)));
    const file = () => new File([blob], fileName(card.p), { type: 'image/png' });
    const sharing = navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] }) && matchMedia('(pointer: coarse)').matches;
    await paint();
    if (request !== requestId || !linkDialog.open) return;
    $('secret').replaceChildren(img, pick,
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

async function saveCards(n) {
  const files = [];
  for (const p of state.players.filter(p => p.seat?.startsWith(`M${n}-`))) {
    const r = await api('GET', `/api/players/${p.id}/link`), card = cardOf(p);
    const blob = await toBlob(await drawCard({ ...card, link: r.link, qr: r.qr, lang }));
    files.push({ name: fileName(card.p), bytes: new Uint8Array(await blob.arrayBuffer()) });
  }
  if (files.length) save(zip(files), `ISEC camera station ${n}.zip`);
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
      h('div', {}, press(h('button', { class: 'btn ghost' }, 'Save all cards'), () => saveCards(s.n)),
        over ? act('Turn cameras back on', 'keep', 'Cameras can go live again') : ending ? act('Keep on', 'keep', 'Cameras stay on') : null, over ? null : end));
    }));
  }
  for (const s of state.stations) put(document.querySelector(`[data-station="${s.n}"]`),
    s.endsIn === 0 ? 'Match over. Cameras are off.' : s.endsIn ? `Match over. Cameras stop in ${inTime(s.endsIn)}.`
      : s.match?.status === 'live' ? `Live, ${s.match.score.join(' to ')}` : s.match?.status === 'completed' ? 'Match over. Cameras stay on.' : s.match ? 'Upcoming' : 'Cameras stay on.');
}

// ---- people to check ----
const WHY = { tries: 'Three misses', nophoto: 'No usable photo', teamphoto: 'Photo uploaded by the team, not checked by ISEC', busy: 'Automatic check was busy', engine: 'Automatic check failed', asked: 'Asked for an admin' };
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
      pic(c.picture && `/api/checks/${c.id}/picture`, 'At the camera now', 'No picture', 'At the camera')),
    h('h3', {}, p.name), WHY[c.note] ? h('p', { class: 'muted' }, WHY[c.note]) : null,
    h('div', { class: 'row' }, act('Approve', '', 'approve', `${p.name} approved`), act('Give 3 more tries', 'secondary', 'retry', 'They can try again'), act('Refuse', 'destructive', 'refuse', `${p.name} refused`)));
  }));
}

// ---- the photo a player is compared with ----
const photoOf = p => p.photo && `/api/players/${p.id}/photo?v=${p.photoAt}`;
function renderPhoto(p) {
  $('allow').hidden = !['needed', 'review', 'refused'].includes(p.check);
  $('recheck').hidden = p.check !== 'passed';
  const off = state.face === 'off', src = off ? null : photoOf(p);
  put($('photo-text'), off ? 'Player check is off in Settings.' : { own: 'Photo added by an admin', isec: 'ISEC photo', team: 'Photo uploaded by the team. An admin decides.' }[p.photo] ?? (p.ref ? 'No ISEC photo. An admin decides.' : 'No check without a photo.'));
  $('photo-img').hidden = !src;
  if (src && $('photo-img').getAttribute('src') !== src) $('photo-img').src = src;
  $('photo-live').hidden = off || !p.live;
  $('photo-pick').hidden = off; put($('photo-pick'), p.photo === 'own' ? 'Change photo' : p.photo ? 'Use another photo' : 'Add photo');
  $('photo-remove').hidden = off || p.photo !== 'own';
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
press($('recheck'), async () => { await api('POST', `/api/players/${selectedId}/recheck`); await refresh(); toast('They have to be checked again'); });
// Anyone on ISEC can be picked by name. Any other name works too.
let roster = new Map();
const addForm = $('add-player'), picked = () => roster.get(addForm.elements.name.value.trim());
function renderAdd() {
  const p = picked();
  $('add-photo').hidden = state.face === 'off' || !!p?.photo;
  put($('add-photo-help'), p ? 'No usable ISEC photo. Without one, an admin decides.' : 'Without one, this player isn’t checked.');
}
addForm.elements.name.oninput = renderAdd;
$('add').onclick = async () => {
  renderAdd(); $('create').showModal();
  const { players } = await api('GET', '/api/roster').catch(() => ({ players: [] }));
  roster = new Map();
  for (const p of players) { const label = `${p.nickname} (${p.team})`; roster.set(roster.has(label) ? `${label} ${p.ref}` : label, p); }
  $('roster').replaceChildren(...[...roster.keys()].map(k => h('option', { value: k })));
  addForm.elements.name.placeholder = roster.size ? 'ISEC player or any name' : '';
  renderAdd();
};
$('access').onclick = () => $('pd').showModal();
submit(addForm, async ({ name, photo }) => {
  const p = picked(), rgb = photo?.size && !$('add-photo').hidden ? await readPhoto(photo) : null;
  const data = await api('POST', '/api/players', p ? { ref: p.ref } : { name });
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
