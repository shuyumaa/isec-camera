import { digits } from './otp-core.js';
// Six boxes drawn over one real field, so password managers, pasting and screen readers keep working.
for (const box of document.querySelectorAll('.otp')) {
  const input = box.querySelector('input'), cells = [...box.querySelectorAll('i')], { form } = input;
  const draw = () => {
    const at = document.activeElement === input ? Math.min(input.value.length, 5) : -1;
    cells.forEach((c, i) => { c.textContent = input.value[i] ?? ''; c.toggleAttribute('data-at', i === at); });
  };
  const toEnd = () => input.selectionStart === input.selectionEnd && input.setSelectionRange(input.value.length, input.value.length);
  input.removeAttribute('maxlength');   // it would cut "123 456" short
  box.dataset.on = '';
  // A code works once, so pressing Enter right after the last digit must not send it a second time.
  let sent = false;
  if ('go' in box.dataset) {
    form.addEventListener('submit', e => { if (sent) e.preventDefault(); sent = true; });
    addEventListener('pageshow', () => { sent = false; });
  }
  input.addEventListener('input', () => {
    const value = digits(input.value);
    if (value !== input.value) input.value = value;
    draw();
    // Signing in needs nothing more after the last digit. A form that creates or removes something waits for its button.
    if ('go' in box.dataset && value.length === 6 && form.checkValidity()) form.requestSubmit();
  });
  for (const type of ['focus', 'click', 'keyup']) input.addEventListener(type, () => { toEnd(); draw(); });
  input.addEventListener('blur', draw);
  form.addEventListener('reset', () => setTimeout(draw));
  draw();
}
