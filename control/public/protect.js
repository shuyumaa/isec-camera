// Keeps the pages' text and pictures from being copied, saved or dragged out. Fields still work, and so does what an
// admin has to copy: logs, the authenticator key and its QR code. Everyone but a signed-in admin also gets no developer tools,
// and a blank page when they start a screenshot. A second phone or a capture program still gets a picture: no web page can stop those.
import { blocked, createWatchdog, screenshotting } from './protect-core.js';

const FREE = 'input, textarea, select, pre, #key, #qr';
for (const type of ['copy', 'cut', 'contextmenu', 'dragstart', 'selectstart']) addEventListener(type, e => {
  const node = /** @type {Node | null} */ (e.target), at = node instanceof Element ? node : node?.parentElement;
  if (!at?.closest(FREE)) e.preventDefault();
}, { capture: true });

const live = location.pathname.startsWith('/grid/');   // on air: nothing may ever cover it
if (!live && !document.querySelector('meta[name=csrf]')) strict();

function strict() {
  const cover = Object.assign(document.createElement('div'), { id: 'cover', hidden: true });
  cover.setAttribute('role', 'alert');
  document.documentElement.append(cover);
  let closed = false, timer = 0;
  function show(text, ms) {
    clearTimeout(timer);
    cover.textContent = text; cover.hidden = false;
    if (ms) timer = setTimeout(() => { if (!closed) cover.hidden = true; }, ms);
  }

  addEventListener('keydown', e => {
    if (blocked(e)) { e.preventDefault(); e.stopImmediatePropagation(); }
    if (screenshotting(e) && !closed) show('', 2000);
  }, { capture: true });
  addEventListener('keyup', e => {   // Windows takes the picture on the way down and reports only this
    if (e.code !== 'PrintScreen') return;
    if (!closed) show('Screenshots are off here.', 2000);
    navigator.clipboard?.writeText('').catch(() => {});
  }, { capture: true });

  if (matchMedia('(pointer: coarse)').matches) return;   // phones have no developer tools of their own
  let worker;
  const renew = () => {
    worker?.terminate();
    worker = new Worker('/static/watchdog.js');
    worker.onmessage = e => { if (e.currentTarget === worker) dog.hear(e.data); };
  };
  const dog = createWatchdog({ ask: () => worker.postMessage(''), renew, onChange(open) {
    // A camera that is live says no, and warns an admin instead: a false alarm would cost the match a picture.
    const stays = !document.dispatchEvent(new CustomEvent('tools', { cancelable: true, detail: open }));
    if (!open) { if (closed) location.reload(); return; }
    if (stays) return;
    closed = true;
    document.body.inert = true;
    show('Close the developer tools to go on.');
  } });
  renew(); dog.start();
}
