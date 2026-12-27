// An admin invite. The token is in the fragment, which browsers don't send to servers.
/** @type {(id: string) => any} */
const $ = id => document.getElementById(id);
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const post = async (path, body) => {
  const r = await fetch(path, { method: 'POST', credentials: 'omit', redirect: 'error', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, ...body }) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? 'Something went wrong. Try again.');
  return data;
};
const form = $('join');
try {
  const i = await post('/api/join/open');
  if (i.again) { $('title').textContent = 'Reset your sign-in'; form.querySelector('.btn').textContent = 'Reset sign-in'; }
  form.username.value = i.username;
  $('name').textContent = i.username[0].toUpperCase() + i.username.slice(1);
  $('qr').src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(i.qr);
  $('key').textContent = i.secret.replace(/(.{4})(?=.)/g, '$1 ');
  form.hidden = false; $('wait').hidden = true;
} catch (e) { $('wait').textContent = e.message; }
form.onsubmit = async e => {
  e.preventDefault();
  const button = form.querySelector('.btn'), error = form.querySelector('.err');
  button.disabled = true; error.textContent = '';
  try { await post('/api/join', { password: form.password.value, code: form.code.value }); location.replace('/login'); }
  catch (x) { error.textContent = x.message; button.disabled = false; }
};
