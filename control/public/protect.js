// Keeps the pages' text and pictures from being copied, saved or dragged out. Fields still work, and so does what an
// admin has to copy: logs, the authenticator key and its QR code. Every page goes blank for screenshot keys and gives up its files to
// open developer tools. A capture program or a second phone still gets a picture: no web page can stop those.
import { blocked, createWatchdog, screenshotting } from './protect-core.js';

const FREE = 'input, textarea, select, pre, #key, #qr';
for (const type of ['copy', 'cut', 'contextmenu', 'dragstart', 'selectstart']) addEventListener(type, e => {
  const node = /** @type {Node | null} */ (e.target), at = node instanceof Element ? node : node?.parentElement;
  if (!at?.closest(FREE)) e.preventDefault();
}, { capture: true });

addEventListener('keydown', e => { if (blocked(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, { capture: true });
if (!location.pathname.startsWith('/grid/')) strict();   // that one is on air: nothing may ever cover it

function strict() {
  const BACK = 'back', shut = location.pathname === '/closed', phone = matchMedia('(pointer: coarse)').matches;
  const cover = Object.assign(document.createElement('div'), { id: 'cover', hidden: true });
  cover.setAttribute('role', 'alert');
  document.documentElement.append(cover);
  let closed = false, timer = 0;
  const uncover = () => { if (!closed) cover.hidden = true; };
  const show = text => { clearTimeout(timer); removeEventListener('pointermove', uncover); cover.textContent = text; cover.hidden = false; };
  /** For a screenshot. Choosing what to take can last, and the page hears nothing meanwhile. So it stays blank until the mouse is back. */
  function blank(text) {
    if (closed) return;
    show(text);
    timer = setTimeout(() => phone ? uncover() : addEventListener('pointermove', uncover, { once: true }), 2000);
  }
  addEventListener('keydown', e => { if (screenshotting(e)) blank(''); }, { capture: true });
  addEventListener('keyup', e => {   // Windows takes the picture on the way down and reports only this
    if (e.code !== 'PrintScreen') return;
    blank('Screenshots are off here.');
    navigator.clipboard?.writeText('').catch(() => {});
  }, { capture: true });
  if (phone) return;   // no developer tools of its own

  // An admin's page shows faces and links. They hide while another window is in front, such as a capture program. The player's page has its own rule.
  if (document.querySelector('meta[name=csrf]')) for (const type of ['focus', 'blur']) addEventListener(type, () => document.documentElement.toggleAttribute('data-away', !document.hasFocus()));

  let worker;
  const renew = () => {
    worker?.terminate();
    worker = new Worker('/static/watchdog.js');
    worker.onmessage = e => { if (e.currentTarget === worker) dog.hear(e.data); };
  };
  const dog = createWatchdog({ ask: () => worker.postMessage(''), renew, open: shut, onChange(open) {
    let back = null;
    try { back = sessionStorage.getItem(BACK); } catch { /* the first page, then */ }
    if (shut) { if (!open) location.replace(back?.startsWith('/') && !back.startsWith('//') ? back : '/'); return; }
    // A camera that is live says no: it stays on under the cover, because a false alarm would cost the match a picture.
    const stays = !document.dispatchEvent(new CustomEvent('tools', { cancelable: true, detail: open }));
    closed = document.body.inert = open;
    if (!open) return uncover();
    show('Close the developer tools to go on.');
    if (stays) return;
    try { sessionStorage.setItem(BACK, location.pathname + location.search); } catch { /* the first page, then */ }
    location.replace('/closed');   // so that the tools have nothing to list
  } });
  renew(); dog.start();
}
