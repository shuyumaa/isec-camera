// Shared by the admin pages. All data is rendered with textContent (never innerHTML).
/** @type {(id: string) => any} */
export const $ = id => document.getElementById(id);
const csrf = document.querySelector('meta[name=csrf]')?.content ?? '';
export const put = (el, value) => { if (el.textContent !== value) el.textContent = value; };

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) el.append(k);
  return el;
}
export const capital = name => name[0].toUpperCase() + name.slice(1);
export const icon = id => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'icon'); s.setAttribute('aria-hidden', 'true'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + id); s.append(u); return s; };

const toastEl = $('toast');
let toastTimer = 0;
export function toast(text) { (document.querySelector('dialog[open]') ?? document.body).append(toastEl); toastEl.textContent = text; toastEl.dataset.show = ''; clearTimeout(toastTimer); toastTimer = setTimeout(() => delete toastEl.dataset.show, 2600); }

export async function api(method, path, body) {
  const bytes = body instanceof Uint8Array;
  const r = await fetch(path, { method, signal: AbortSignal.timeout(20000), redirect: 'error', credentials: 'same-origin', headers: { 'x-csrf': csrf, ...(body ? { 'content-type': bytes ? 'application/octet-stream' : 'application/json' } : {}) }, body: bytes ? /** @type {Uint8Array<ArrayBuffer>} */ (body) : body && JSON.stringify(body) });
  if (r.status === 401) { location.href = '/login'; throw new Error('signed out'); }
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error(data?.error ?? `Request failed (${r.status})`);
  return data;
}

export async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); }
  catch {
    const field = $('manual').querySelector('textarea');
    field.value = text; $('manual').showModal(); field.focus(); field.select();
  }
}

/** Destructive buttons ask first: one press arms, a second one acts. */
export function confirmAction(btn, prompt, run) {
  const label = btn.textContent;
  let timeout;
  function reset() { clearTimeout(timeout); delete btn.dataset.armed; btn.textContent = label; }
  btn.onblur = reset;
  btn.onclick = async () => {
    if (!btn.hasAttribute('data-armed')) {
      btn.focus(); btn.dataset.armed = ''; btn.textContent = prompt; timeout = setTimeout(reset, 5000);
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

/** Runs once per press, and says why it failed. */
export const press = (btn, run) => { btn.onclick = async () => { btn.disabled = true; try { await run(); } catch (e) { toast(e.message); } finally { btn.disabled = false; } }; return btn; };

let menus = 0;
/** A button with three dots, for what is needed less often. An item that asks first keeps it open. */
export function menu(label, ...items) {
  const box = h('div', { class: 'menu', id: `menu-${++menus}`, popover: 'auto', role: 'menu', 'aria-label': label }, ...items);
  const btn = h('button', { class: 'btn ghost more', type: 'button', 'aria-label': label, title: label, 'aria-haspopup': 'menu', 'aria-expanded': 'false', popovertarget: box.id }, icon('more'));
  const close = () => box.hidePopover(), list = () => [...box.querySelectorAll('button:not([hidden]):enabled')];
  for (const b of items) if (b) b.setAttribute('role', 'menuitem');
  box.addEventListener('beforetoggle', e => {
    if (e.newState !== 'open') return;
    const at = btn.getBoundingClientRect(), up = at.bottom + 44 * items.length + 24 > innerHeight;
    box.style.right = `${innerWidth - at.right}px`; box.style.top = up ? 'auto' : `${at.bottom + 4}px`; box.style.bottom = up ? `${innerHeight - at.top + 4}px` : 'auto';
  });
  box.addEventListener('toggle', e => {
    const open = e.newState === 'open';
    btn.setAttribute('aria-expanded', String(open));
    if (open) { list()[0]?.focus(); addEventListener('scroll', close, { once: true, passive: true }); } else removeEventListener('scroll', close);
  });
  box.addEventListener('click', e => { if (e.target.closest('button') && !box.querySelector('[data-armed]')) close(); });
  box.addEventListener('keydown', e => {
    const all = list(), i = all.indexOf(document.activeElement), to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault(); all.at(to % all.length)?.focus();
  });
  return h('div', { class: 'has-menu' }, btn, box);
}

export function submit(form, run) {
  form.onsubmit = async e => {
    e.preventDefault();
    const button = form.querySelector('button[type=submit]'), error = form.querySelector('.err');
    if (button.disabled) return;
    error.textContent = ''; button.disabled = true;
    try { await run(Object.fromEntries(new FormData(form))); }
    catch (e) { error.textContent = e.message; }
    finally { button.disabled = false; }
  };
}

export function dialogs(onclose) {
  for (const d of document.querySelectorAll('dialog')) {
    d.querySelector('.close').onclick = () => d.close();
    d.onclose = () => {
      onclose?.(d);
      if (d.id === 'manual') d.querySelector('textarea').value = '';
      d.querySelector('form')?.reset();
      const error = d.querySelector('.err'); if (error) error.textContent = '';
    };
  }
}

/** Repeats while the page is visible. The returned function refreshes at once. */
export function every(ms, run) {
  let timer, generation = 0;
  async function refresh() {
    clearTimeout(timer);
    const current = ++generation;
    try { await run(() => current === generation); }
    finally { if (current === generation && !document.hidden) timer = setTimeout(refresh, ms); }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(timer); generation++; } else refresh(); });
  addEventListener('pageshow', e => { if (e.persisted) refresh(); });
  return refresh;
}

export const region = code => new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
export const when = iso => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const versus = m => `${m.a.name} vs ${m.b.name}`;
export const inTime = ms => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
