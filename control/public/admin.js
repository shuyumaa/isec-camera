import { filterPlayers, stationOf, covers, liveUrl } from './board-core.js';
// ISEC Camera admin board. All data is rendered with textContent (never innerHTML).
const csrf = document.querySelector('meta[name=csrf]').content;
const $ = id => document.getElementById(id);
const board = $('board'), stale = $('stale'), toastEl = $('toast');
const pdSelect = $('pd-select'), pdList = $('pd-list'), pdScope = $('pd-scope'), output = $('output');
const deliveryDialog = $('delivery-dialog'), delivery = $('delivery-form').elements.delivery;

let state = { players: [], viewers: [], now: 0 };
const rows = new Map();
const NO_HLS = 'Not available in Direct only';
let filter = 'all', selectedId = null, visiblePlayers = [];
const put = (el, value) => { if (el.textContent !== value) el.textContent = value; };

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) el.append(k);
  return el;
}
const icon = id => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'icon'); s.setAttribute('aria-hidden', 'true'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + id); s.append(u); return s; };

let toastTimer = 0;
function toast(text) { (document.querySelector('dialog[open]') ?? document.body).append(toastEl); toastEl.textContent = text; toastEl.dataset.show = ''; clearTimeout(toastTimer); toastTimer = setTimeout(() => delete toastEl.dataset.show, 2600); }

async function api(method, path, body) {
  const r = await fetch(path, { method, signal: AbortSignal.timeout(12000), redirect: 'error', credentials: 'same-origin', headers: { 'x-csrf': csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.href = '/login'; throw new Error('signed out'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error(data?.error ?? `Request failed (${r.status})`);
  return data;
}

async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); }
  catch {
    const field = $('manual').querySelector('textarea');
    field.value = text; $('manual').showModal(); field.focus(); field.select();
  }
}

const fmtRate = k => !k ? '–' : k >= 1000 ? `${(k / 1000).toFixed(1)} Mbps` : `${k} kbps`;
const fmtDur = ms => { const s = Math.max(0, Math.floor(ms / 1000)); const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60; return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`; };

function makeRow(id) {
  const name = h('strong'), team = h('span'), seat = h('span', { class: 'seat' });
  const label = h('span'), warning = icon('alert');
  const status = h('td', { class: 'status' }, warning, label);
  const values = ['Resolution', 'Frame rate', 'Bitrate', 'Live for'].map(title => h('td', { 'data-title': title }));
  const qr = h('button', { class: 'btn quiet sm', onclick: () => showLink(id) }, icon('qr'), 'Link & QR');
  const copyBtn = h('button', { class: 'btn quiet sm', onclick: () => copyLinks(id) }, icon('copy'), 'Copy live');
  const root = h('tr', {}, h('th', { scope: 'row' }, h('div', { class: 'identity' }, seat, h('div', {}, name, team))),
    status, ...values, h('td', { class: 'actions' }, qr, copyBtn));
  return { root, name, team, seat, label, warning, values, qr, copyBtn };
}

function updateRow(row, p, status, access) {
  const live = p.live;
  const name = p.seat && p.name.startsWith(p.seat + ' ') ? p.name.slice(p.seat.length + 1) : p.name;
  put(row.name, name); put(row.team, p.team ?? ''); put(row.seat, p.seat ?? '');
  put(row.label, status.label);
  row.warning.toggleAttribute('hidden', status.kind !== 'issue');
  if (row.root.dataset.kind !== status.kind) row.root.dataset.kind = status.kind;
  const values = [
    live?.width ? `${live.width} × ${live.height}` : '–',
    live?.fps ? `${live.fps} fps` : '–',
    live ? fmtRate(live.bitrateKbps) : '–',
    live ? fmtDur(state.lastPoll - live.since) : '–',
  ];
  row.values.forEach((cell, i) => put(cell, values[i]));
  row.qr.title = `Manage camera link for ${p.name}`;
  row.copyBtn.title = covers(access, p) ? `Copy ${linkKind()} URL for ${p.name}` : 'Choose PD access that covers this player';
  row.copyBtn.disabled = !covers(access, p);
  put(row.copyBtn.lastChild, `Copy ${linkKind()}`);
}

const linkKind = () => output.value === 'hls' ? 'HLS' : 'live';
let savedDelivery;
function renderDelivery() {
  const off = state.delivery === 'direct', hls = output.options[1];
  // An open dialog keeps a choice that is not saved yet; otherwise it follows the setting.
  if (!deliveryDialog.open || delivery.value === savedDelivery) delivery.value = state.delivery;
  savedDelivery = state.delivery;
  $('delivery').disabled = !savedDelivery;
  if (savedDelivery) put($('delivery'), 'Delivery: ' + $('d-' + savedDelivery).textContent);
  if (off) output.value = 'live';
  for (const el of [hls, $('playlist-link'), ...pdList.querySelectorAll('.base')]) { el.disabled = off; el.title = off ? NO_HLS : ''; }
}

function renderBoard() {
  renderDelivery();
  const { counts, visible } = filterPlayers(state.players, state.lastPoll, $('station').value, $('search').value, filter);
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
  $('tools').hidden = empty;
  $('lineup').hidden = !visible.length;
  $('empty').hidden = !!visible.length;
  if (!visible.length) {
    put($('empty-title'), empty ? 'No players yet' : counts.all && filter === 'attention' ? 'No feeds need attention' : 'No matching players');
    put($('empty-help'), empty ? 'Send a lineup from ISEC or add a player to create a camera link.' : '');
    $('clear').hidden = empty;
  }
  $('outputs').hidden = !access;
  if (access) put($('coverage'), access.stream === null ? 'Full lineup' : /^M[1-9]$/.test(access.stream) ? 'Station ' + access.stream.slice(1) : 'Single feed');
  const covered = visiblePlayers.filter(p => covers(access, p)).length;
  $('copy-all').disabled = !covered;
  put($('copy-all').lastChild, `Copy ${covered ? covered + ' ' : ''}${linkKind()} URL${covered === 1 ? '' : 's'}`);
}

for (const b of document.querySelectorAll('[data-filter]')) b.onclick = () => { filter = b.dataset.filter; renderBoard(); };
$('search').oninput = $('station').onchange = pdSelect.onchange = output.onchange = renderBoard;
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
      const missing = new Option('Choose a feed', scope); missing.disabled = true; pdScope.add(missing);
    }
    pdScope.value = scope;
  }
  const scopeName = v => /^M[1-9]$/.test(v.stream) ? 'Station ' + v.stream.slice(1) : v.stream ? state.players.find(p => p.stream === v.stream)?.name ?? 'Vacant feed' : 'All players';
  const prev = pdSelect.value;
  pdSelect.replaceChildren(new Option('Choose PD access', ''), ...state.viewers.map(v => new Option(v.stream === null ? v.name : `${v.name} (${scopeName(v)})`, v.id)));
  if (state.viewers.some(v => v.id === prev)) pdSelect.value = prev;
  else if (!previousAccess && state.viewers.length === 1) pdSelect.selectedIndex = 1;
  $('copy-tools').hidden = !state.viewers.length;
  $('access-help').hidden = !!state.viewers.length;
  pdList.replaceChildren(...state.viewers.map(v => {
    const base = h('button', { class: 'btn quiet sm base', onclick: () => copyBase(v.id) }, 'Copy base URL');
    const revoke = h('button', { class: 'btn danger sm' }, 'Revoke');
    confirmAction(revoke, 'Revoke access?', async () => {
      await api('POST', `/api/viewers/${v.id}/revoke`);
      await refresh(); toast('PD access revoked');
    });
    const expires = v.expiresAt ? 'Expires ' + new Date(v.expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'No expiry';
    return h('li', {}, h('strong', {}, v.name), h('span', {}, scopeName(v)), h('span', {}, expires), h('div', {}, base, revoke));
  }));
  previousRoster = roster; previousAccess = access;
}

async function copyLineup(grid) {
  const id = pdSelect.value;
  if (!id) return;
  try {
    const { token } = await api('GET', `/api/viewers/${id}/token`);
    if (pdSelect.value !== id) return;
    await copy(grid ? liveUrl(state.origin, token) : `${state.origin}/lineup/${token}/index.m3u`, grid ? 'Live grid URL' : 'Playlist URL');
  } catch { toast('Access unavailable. Check PD access.'); }
}
$('grid-link').onclick = () => copyLineup(true);
$('playlist-link').onclick = () => copyLineup(false);

async function copyBase(id) {
  try { await copy((await api('GET', `/api/viewers/${id}/token`)).base, 'Base URL'); }
  catch { toast('Access unavailable. Check PD access.'); }
}
async function copyLinks(id) {
  const kind = linkKind();
  const v = state.viewers.find(x => x.id === pdSelect.value);
  const players = visiblePlayers.filter(p => (!id || p.id === id) && covers(v, p));
  if (!players.length) return;
  try {
    const { base, token } = await api('GET', `/api/viewers/${v.id}/token`);
    if (v.id !== pdSelect.value) return;
    const lines = players.map(p => (id ? '' : p.name + '\t') + (kind === 'HLS' ? base + p.stream + '/index.m3u8' : liveUrl(state.origin, token, p.stream)));
    await copy(lines.join('\n'), lines.length === 1 ? `${kind === 'HLS' ? kind : 'Live'} URL` : `${lines.length} ${kind} URLs`);
  } catch { toast('Access unavailable. Check PD access.'); }
}
$('copy-all').onclick = () => copyLinks();

// `prompt` may be a function; when it returns nothing, there is nothing to confirm.
function confirmAction(btn, prompt, run) {
  const label = btn.textContent;
  let timeout;
  function reset() { clearTimeout(timeout); delete btn.dataset.armed; btn.textContent = label; }
  btn.onblur = reset;
  btn.onclick = async () => {
    const ask = typeof prompt === 'function' ? prompt() : prompt;
    if (ask && !btn.hasAttribute('data-armed')) {
      btn.focus(); btn.dataset.armed = ''; btn.textContent = ask; timeout = setTimeout(reset, 5000);
      return;
    }
    reset();
    const controls = btn.closest('.manage')?.querySelectorAll('button') ?? [btn];
    controls.forEach(b => b.disabled = true);
    try { await run(); } catch (e) { toast(e.message); }
    finally {
      controls.forEach(b => b.disabled = false);
      if (document.activeElement === document.body) btn.focus();   // disabling it dropped the focus
    }
  };
}

const linkDialog = $('player-link');
let requestId = 0;
function conceal() {
  requestId++; selectedId = null; delete linkDialog.dataset.rotation; $('secret').replaceChildren();
  $('manual').querySelector('textarea').value = '';
}
for (const d of document.querySelectorAll('dialog')) {
  d.querySelector('.close').onclick = () => d.close();
  d.onclose = () => {
    if (d === linkDialog) conceal();
    if (d.id === 'manual') d.querySelector('textarea').value = '';
    d.querySelector('form')?.reset();
    const error = d.querySelector('.err'); if (error) error.textContent = '';
  };
}
async function showLink(id, data) {
  const p = data?.player ?? state.players.find(p => p.id === id);
  if (!p) return;
  const request = ++requestId;
  selectedId = id;
  $('link-title').textContent = p.name;
  $('secret').textContent = 'Loading camera link…';
  if (!linkDialog.open) linkDialog.showModal();
  try {
    const r = data ?? await api('GET', `/api/players/${id}/link`);
    if (request !== requestId || !linkDialog.open) return;
    linkDialog.dataset.rotation = String(p.rotatedAt);
    const img = h('img', { alt: 'Camera link QR code', width: 208, height: 208, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.qr) });
    const button = h('button', { class: 'btn', onclick: () => copy(r.link, 'Camera link') }, icon('copy'), 'Copy camera link');
    $('secret').replaceChildren(img, h('p', { class: 'muted' }, 'Share only with this player.'), button);
  } catch {
    if (request === requestId) $('secret').textContent = 'Couldn’t load the camera link. Try again or issue a new link.';
  }
}
confirmAction($('rotate'), 'Replace link and disconnect?', async () => {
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
$('add').onclick = () => $('create').showModal();
$('access').onclick = () => $('pd').showModal();
$('delivery').onclick = () => {
  delivery.value = savedDelivery;
  deliveryDialog.showModal();
  deliveryDialog.querySelector(':checked').focus();
};
$('delivery-form').onsubmit = e => e.preventDefault();   // the button below saves
confirmAction($('delivery-save'), () => {
  // Every connected camera switches, including one whose HLS is not ready.
  const n = delivery.value === savedDelivery ? 0 : state.players.filter(p => p.live).length;
  return n && `Switch ${n} live camera${n === 1 ? '' : 's'}?`;
}, async () => {
  const choice = delivery.value, changed = choice !== savedDelivery;
  if (changed) {
    try { await api('POST', '/api/delivery', { delivery: choice }); }
    catch { throw new Error('Couldn’t save delivery. Try again.'); }
    state.delivery = choice;
  }
  deliveryDialog.close();
  if (changed) { renderBoard(); toast('Delivery saved'); refresh(); }
});
function submit(id, run) {
  const form = $(id);
  form.onsubmit = async e => {
    e.preventDefault();
    const button = form.querySelector('button'), error = form.querySelector('.err');
    if (button.disabled) return;
    error.textContent = ''; button.disabled = true;
    try { await run(Object.fromEntries(new FormData(form))); }
    catch (e) { error.textContent = e.message; }
    finally { button.disabled = false; }
  };
}
submit('add-player', async ({ name }) => {
  const data = await api('POST', '/api/players', { name });
  if ($('create').open) { $('create').close(); await showLink(data.player.id, data); }
  await refresh();
});
submit('add-pd', async ({ name, stream, hours }) => {
  if (stream === undefined) throw new Error('Choose a feed.');
  const data = await api('POST', '/api/viewers', { name, stream: stream || null, hours: Number(hours) });
  $('pd').close(); await refresh(); pdSelect.value = data.viewer.id; renderBoard(); toast('PD access created');
});

let timer, generation = 0;
async function refresh() {
  clearTimeout(timer);
  const current = ++generation;
  try {
    const data = await api('GET', '/api/status');
    if (current !== generation) return;
    state = data;
    const selected = state.players.find(p => p.id === selectedId);
    if (selectedId && (!selected || (linkDialog.dataset.rotation && Number(linkDialog.dataset.rotation) !== selected.rotatedAt))) linkDialog.close();
    $('stale').hidden = state.lastPoll !== null && state.now - state.lastPoll < 5000;
    put($('stale'), state.lastPoll === null ? 'Waiting for camera status…' : 'Camera updates paused. Showing the last known feeds.');
    renderOptions(); renderBoard();
  } catch {
    if (current !== generation) return;
    $('stale').hidden = false; put($('stale'), 'Can’t update the lineup. Retrying…');
  } finally {
    if (current === generation && !document.hidden) timer = setTimeout(refresh, 2000);
  }
}
function hideSecrets() {
  linkDialog.close(); $('manual').close(); conceal(); clearTimeout(timer); generation++;
}
document.addEventListener('visibilitychange', () => document.hidden ? hideSecrets() : refresh());
addEventListener('pagehide', hideSecrets);
addEventListener('pageshow', e => { if (e.persisted) refresh(); });
refresh();
