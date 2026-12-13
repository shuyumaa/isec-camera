// ISEC Camera admin board. All data is rendered with textContent (never innerHTML).
const csrf = document.querySelector('meta[name=csrf]').content;
const $ = id => document.getElementById(id);
const board = $('board'), count = $('count'), stale = $('stale'), toastEl = $('toast');
const pdSelect = $('pd-select'), pdList = $('pd-list'), pdScope = $('pd-scope');

let state = { players: [], viewers: [], origin: location.origin };
const cards = new Map();         // player id -> card elements
const tokenCache = new Map();    // viewer id -> token (memory only)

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
function toast(text) { toastEl.textContent = text; toastEl.dataset.show = ''; clearTimeout(toastTimer); toastTimer = setTimeout(() => delete toastEl.dataset.show, 2600); }

async function api(method, path, body) {
  const r = await fetch(path, { method, credentials: 'same-origin', headers: { 'x-csrf': csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { location.href = '/login'; throw new Error('signed out'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error(data?.error ?? `Request failed (${r.status})`);
  return data;
}

async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); }
  catch { toast('Copy blocked by the browser. Select the text and copy it manually.'); }
}

/** Two-step destructive button: first click arms it for 4 s. */
function armed(btn, label, confirmLabel, run) {
  let t = 0;
  btn.addEventListener('click', async () => {
    if (!btn.hasAttribute('data-armed')) {
      btn.setAttribute('data-armed', ''); btn.lastChild.textContent = confirmLabel;
      t = setTimeout(() => { btn.removeAttribute('data-armed'); btn.lastChild.textContent = label; }, 4000);
      return;
    }
    clearTimeout(t); btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
    try { await run(); } catch (e) { toast(e.message); }
    finally { btn.removeAttribute('aria-busy'); btn.disabled = false; btn.removeAttribute('data-armed'); btn.lastChild.textContent = label; }
  });
}

function secretBlock(text, note, what) {
  const input = h('input', { readonly: true, value: text, 'aria-label': what, onfocus: e => e.target.select() });
  return h('div', { class: 'secret' }, h('p', {}, note),
    h('div', { class: 'copyline' }, input, h('button', { class: 'btn sm', type: 'button', onclick: () => copy(text, what) }, icon('copy'), 'Copy')));
}

const fmtRate = k => !k ? '–' : k >= 1000 ? `${(k / 1000).toFixed(1)} Mbps` : `${k} kbps`;
const fmtDur = ms => { const s = Math.max(0, Math.floor(ms / 1000)); const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60; return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`; };
const tier = (w, h) => { const s = Math.min(w, h); return s >= 2160 ? '4K' : s >= 1440 ? '1440p' : s >= 1080 ? '1080p' : s >= 720 ? '720p' : `${s}p`; };

// Link + QR code a player can scan from this screen with their phone camera.
function linkBlock(r, note) {
  const img = h('img', { class: 'qr', alt: 'QR code for the camera link', width: 160, height: 160, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.qr) });
  const box = secretBlock(r.link, note, 'Camera link');
  box.prepend(img);
  return box;
}

function makeCard(p) {
  const el = {
    name: h('h2', {}), badge: h('span', { class: 'badge' }),
    readout: h('p', { class: 'readout' }), fps: h('dd', {}), rate: h('dd', {}), up: h('dd', {}),
    note: h('p', { class: 'note' }), extra: h('div', {}),
  };
  const copyBtn = el.copyBtn = h('button', { class: 'btn ghost sm grow', type: 'button', onclick: () => copyHls(p.id) }, icon('copy'), 'Copy HLS URL');
  const rotBtn = h('button', { class: 'btn ghost sm', type: 'button', title: 'Issue a new camera link and disconnect the old one' }, icon('rotate'), 'New link');
  const delBtn = h('button', { class: 'btn danger sm', type: 'button' }, icon('remove'), 'Remove');
  const qrBtn = h('button', { class: 'btn ghost sm', type: 'button', 'aria-expanded': 'false', title: 'Show the camera link and QR code' }, 'Link & QR');
  qrBtn.addEventListener('click', async () => {
    if (qrBtn.getAttribute('aria-expanded') === 'true') { el.extra.replaceChildren(); qrBtn.setAttribute('aria-expanded', 'false'); return; }
    try { const r = await api('GET', `/api/players/${p.id}/link`); el.extra.replaceChildren(linkBlock(r, `Scan with the phone camera, or send the link privately to ${el.name.textContent}.`)); qrBtn.setAttribute('aria-expanded', 'true'); }
    catch { toast('Couldn’t load the link. Use New link to issue one.'); }
  });
  armed(rotBtn, 'New link', 'Confirm new link', async () => {
    await api('POST', `/api/players/${p.id}/rotate`);
    const q = await api('GET', `/api/players/${p.id}/link`);
    el.extra.replaceChildren(linkBlock(q, `New link for ${el.name.textContent}. The old one stopped working.`)); qrBtn.setAttribute('aria-expanded', 'true');
  });
  armed(delBtn, 'Remove', 'Confirm remove', async () => { await api('POST', `/api/players/${p.id}/revoke`); await refresh(); toast('Player removed'); });
  el.root = h('article', { class: 'card', 'aria-labelledby': `n-${p.id}` },
    h('div', { class: 'card-head' }, Object.assign(el.name, { id: `n-${p.id}` }), el.badge),
    h('div', { class: 'card-body' }, el.readout,
      h('dl', { class: 'facts' }, h('div', {}, h('dt', {}, 'Frame rate'), el.fps), h('div', {}, h('dt', {}, 'Bitrate'), el.rate), h('div', {}, h('dt', {}, 'Live for'), el.up)),
      el.note, el.extra),
    h('div', { class: 'card-foot' }, copyBtn, qrBtn, rotBtn, delBtn));
  return el;
}

function updateCard(el, p) {
  const L = p.live;
  el.name.textContent = p.name;
  el.root.toggleAttribute('data-live', !!L);
  el.copyBtn.className = L ? 'btn sm grow' : 'btn ghost sm grow';
  el.badge.className = L ? 'badge live' : 'badge'; el.badge.textContent = L ? 'Live' : 'Offline';
  if (L && L.width) { el.readout.replaceChildren(`${L.width}×${L.height}`, h('small', {}, tier(L.width, L.height))); }
  else el.readout.textContent = L ? 'Connecting…' : 'Not sending';
  el.fps.textContent = L?.fps ? `${L.fps} fps` : '–';
  el.rate.textContent = L ? fmtRate(L.bitrateKbps) : '–';
  el.up.textContent = L ? fmtDur(Date.now() - L.since) : '–';
  let note = '', warn = false;
  if (L && !L.packaging) note = 'Preparing the HLS stream…';
  else if (L && L.codec && L.codec !== 'H264') { note = `Browser sent ${L.codec}; the server is converting it to H.264 (uses CPU).`; warn = true; }
  else if (L && L.width && Math.min(L.width, L.height) < 720) { note = 'Low resolution. Ask the player to check their camera or connection.'; warn = true; }
  else if (!L) note = 'Waiting for the player to open their link and press Go live.';
  el.note.textContent = note; el.note.className = warn ? 'note warn' : 'note muted';
}

function render() {
  const live = state.players.filter(p => p.live).length;
  count.textContent = state.players.length ? `${live} live of ${state.players.length}` : '';
  const seen = new Set();
  for (const p of state.players) {
    seen.add(p.id);
    let el = cards.get(p.id);
    if (!el) { el = makeCard(p); cards.set(p.id, el); }
    updateCard(el, p);
  }
  for (const [id, el] of cards) if (!seen.has(id)) { el.root.remove(); cards.delete(id); }
  const order = state.players.map(p => cards.get(p.id).root);
  if (!order.length) {
    board.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'No players yet'),
      h('p', { class: 'muted' }, 'Add a player. They open the camera link in their browser and press Go live.')));
  } else if (order.some((n, i) => board.children[i] !== n) || board.children.length !== order.length) board.replaceChildren(...order);
  renderPd();
}

function scopeName(v) { return v.stream ? (state.players.find(p => p.stream === v.stream)?.name ?? 'Removed player') : 'All players'; }
function renderPd() {
  const prev = pdSelect.value;
  pdSelect.replaceChildren(...(state.viewers.length ? state.viewers.map(v => h('option', { value: v.id }, `${v.name} (${scopeName(v)})`)) : [h('option', { value: '' }, 'Create PD access first')]));
  if ([...pdSelect.options].some(o => o.value === prev)) pdSelect.value = prev;
  pdSelect.disabled = $('copy-all').disabled = !state.viewers.length;
  pdList.replaceChildren(...state.viewers.map(v => {
    const rev = h('button', { class: 'btn danger sm', type: 'button' }, icon('remove'), 'Revoke');
    armed(rev, 'Revoke', 'Confirm revoke', async () => { await api('POST', `/api/viewers/${v.id}/revoke`); tokenCache.delete(v.id); await refresh(); toast('PD access revoked'); });
    const exp = v.expiresAt ? `expires ${new Date(v.expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : 'no expiry';
    return h('li', {}, h('div', {}, h('strong', {}, v.name), h('span', {}, `${scopeName(v)}, ${exp}`)),
      h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => copy((await viewerToken(v.id)).base, 'Base URL') }, icon('copy'), 'Base URL'), rev));
  }));
  const ps = pdScope.value;
  pdScope.replaceChildren(h('option', { value: '' }, 'All players'), ...state.players.map(p => h('option', { value: p.stream }, p.name)));
  pdScope.value = [...pdScope.options].some(o => o.value === ps) ? ps : '';
}

async function viewerToken(id) {
  if (!tokenCache.has(id)) tokenCache.set(id, await api('GET', `/api/viewers/${id}/token`));
  return tokenCache.get(id);
}

async function copyHls(playerId) {
  const p = state.players.find(x => x.id === playerId); if (!p) return;
  const covers = v => !v.stream || v.stream === p.stream;
  const sel = state.viewers.find(v => v.id === pdSelect.value && covers(v)) ?? state.viewers.find(covers);
  if (!sel) return toast('Create PD access that covers this player first.');
  try { const { base } = await viewerToken(sel.id); await copy(`${base}${p.stream}/index.m3u8`, `HLS URL for ${p.name}`); }
  catch (e) { toast(e.message); }
}

/** Every player the selected PD access covers, one "name<TAB>url" line each, in board order. */
async function copyAllHls() {
  const sel = state.viewers.find(v => v.id === pdSelect.value);
  if (!sel) return toast('Create PD access first.');
  const ps = state.players.filter(p => !sel.stream || sel.stream === p.stream);
  if (!ps.length) return toast('No players to copy.');
  try { const { base } = await viewerToken(sel.id); await copy(ps.map(p => `${p.name}\t${base}${p.stream}/index.m3u8`).join('\n'), `${ps.length} HLS URL${ps.length > 1 ? 's' : ''}`); }
  catch (e) { toast(e.message); }
}
$('copy-all').addEventListener('click', copyAllHls);

let failures = 0;
async function refresh() {
  try {
    state = await api('GET', '/api/status');
    failures = 0; stale.hidden = true; render();
  } catch (e) { if (++failures >= 2) stale.hidden = false; }
}

$('add-player').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, btn = f.querySelector('button'), err = $('add-err');
  err.hidden = true; btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
  try {
    const r = await api('POST', '/api/players', { name: f.elements.namedItem('name').value });
    const q = await api('GET', `/api/players/${r.player.id}/link`).catch(() => null);
    $('new-link').replaceChildren(q ? linkBlock(q, `${r.player.name} can scan this or open the link. Link & QR on their card shows it again.`) : secretBlock(r.link, `Send this link to ${r.player.name} privately.`, 'Camera link'));
    f.reset(); await refresh();
  } catch (x) { err.textContent = x.message; err.hidden = false; }
  finally { btn.removeAttribute('aria-busy'); btn.disabled = false; }
});

$('add-pd').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, btn = f.querySelector('button'), err = $('pd-err');
  err.hidden = true; btn.disabled = true;
  try {
    const r = await api('POST', '/api/viewers', { name: f.elements.namedItem('name').value, stream: f.stream.value || null, hours: Number(f.hours.value) });
    tokenCache.set(r.viewer.id, { token: r.token, base: r.base });
    f.reset(); await refresh(); pdSelect.value = r.viewer.id; toast('PD access created. Use Copy HLS URL on each player.');
  } catch (x) { err.textContent = x.message; err.hidden = false; }
  finally { btn.disabled = false; }
});

let timer = 0;
function loop() { clearTimeout(timer); if (document.visibilityState === 'visible') refresh().finally(() => { timer = setTimeout(loop, 2000); }); }
document.addEventListener('visibilitychange', loop);
loop();
