// Keeps the pages' text and pictures from being copied, saved or dragged out. Fields still work, and so does what an
// admin has to copy: logs, the authenticator key and its QR code. This stops casual copying, never a screenshot.
const FREE = 'input, textarea, select, pre, #key, #qr';
for (const type of ['copy', 'cut', 'contextmenu', 'dragstart', 'selectstart']) addEventListener(type, e => {
  const at = e.target?.nodeType === 1 ? e.target : e.target?.parentElement;
  if (!at?.closest(FREE)) e.preventDefault();
}, { capture: true });
