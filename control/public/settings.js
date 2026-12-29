import { zone } from './player-core.js';
import { $, api, capital, confirmAction, copy, dialogs, every, h, menu, press, put, region, submit, toast } from './ui.js';
const when = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
let data = null, removing = null, resetting = null, link = '', asked = 0, previous = '';
dialogs(d => { if (d.id === 'invited') link = ''; if (d.id === 'remove-admin') removing = null; if (d.id === 'reset-admin') resetting = null; });
// One part at a time. The address says which, so that a reload and a link keep it.
function part() {
  const all = [...document.querySelectorAll('[data-part]')], on = all.find(s => '#' + s.dataset.part === location.hash) ?? all[0];
  for (const s of all) s.hidden = s !== on;
  for (const a of document.querySelectorAll('.side a')) if (a.hash === '#' + on.dataset.part) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
}
addEventListener('hashchange', part); part();
const sendLink = title => { $('invited-title').textContent = title; $('invited').showModal(); };

for (const r of document.querySelectorAll('[name=mode]')) r.onchange = async () => {
  try { await api('POST', '/api/settings/face', { mode: r.value }); toast('Saved'); } catch (e) { toast(e.message); }
  refresh();
};
let savingRoute = false;
async function changeRoute(change) {
  if (!data || savingRoute) return;
  savingRoute = $('video-route').disabled = $('hide-ips').disabled = true;
  try { await api('POST', '/api/settings/addresses', change); toast('Saved'); }
  catch (e) { toast(e.message); }
  finally { savingRoute = false; render(); refresh(); }
}
$('hide-ips').onchange = () => changeRoute({ hide: $('hide-ips').checked });
$('video-route').onchange = () => changeRoute({ directOnly: $('video-route').value === 'direct' });
$('forget').onchange = async () => {
  try { await api('POST', '/api/settings/forget', { days: Number($('forget').value) }); toast('Saved'); } catch (e) { toast(e.message); }
  refresh();
};
$('vpn').onchange = async () => {
  try { await api('POST', '/api/settings/vpn', { block: $('vpn').checked }); toast('Saved'); } catch (e) { toast(e.message); }
  refresh();
};
submit($('invite'), async ({ username, code }) => {
  link = (await api('POST', '/api/admins', { username, code })).link;
  $('new-admin').close();
  sendLink(`Invite for ${capital(username)}`); await refresh();
});
$('add-admin').onclick = () => $('new-admin').showModal();
$('copy-invite').onclick = () => copy(link, 'Link');
submit($('password').querySelector('form'), async ({ password, next, code }) => { await api('POST', '/api/me/password', { password, next, code }); $('password').close(); toast('Password changed'); });
submit($('reset-admin').querySelector('form'), async ({ code }) => {
  const { id, username } = resetting, made = (await api('POST', `/api/admins/${id}/reset`, { code })).link;
  $('reset-admin').close();
  if (id === data.me) { location.href = made; return; }
  link = made; sendLink(`New sign-in for ${capital(username)}`); await refresh();
});
submit($('remove-admin').querySelector('form'), async ({ code }) => { await api('POST', `/api/admins/${removing}/remove`, { code }); $('remove-admin').close(); await refresh(); toast('Admin removed'); });

const send = (action, text) => async () => { await api('POST', '/api/server', { action }); asked = Date.now(); put($('server-state'), text); };
for (const [id, text, prompt] of [['update', 'Starting the update…', 'Cameras drop for a moment. Update?'], ['restart', 'Restarting…', 'Cameras drop for a moment. Restart?']])
  confirmAction($(id), prompt, send(id, text));
$('auto').onchange = async () => { try { await send($('auto').checked ? 'auto-on' : 'auto-off', 'Saving…')(); } catch (e) { toast(e.message); } };
press($('logs'), async () => {
  const before = (await api('GET', '/api/server/logs')).at;
  await api('POST', '/api/server', { action: 'logs' });
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 1000));
    const l = await api('GET', '/api/server/logs');
    if (l.at > before) { $('log').hidden = false; $('log').textContent = l.text || 'The logs are empty.'; $('log').scrollTop = $('log').scrollHeight; return; }
  }
  throw new Error('No logs yet. Try again in a minute.');
});

// The latest few at once, older ones on demand.
const past = [];
let first = 5, last = '', end = false;
async function more() {
  if (!past.length) { const { entries } = await api('GET', `/api/history${last && `?before=${last}`}`); past.push(...entries); last = entries.at(-1)?.id ?? last; end = entries.length < 50; }
  $('history').append(...past.splice(0, first).map(e => h('li', {}, h('div', {}, e.text), h('div', { class: 'muted' }, `${capital(e.who)}, ${new Date(e.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`))));
  first = 50;
  $('older').hidden = !past.length && end;
}
press($('older'), more); more().catch(() => {});

function render() {
  for (const r of document.querySelectorAll('[name=mode]')) if (!$('face').contains(document.activeElement)) r.checked = r.value === data.face;
  if (!savingRoute) {
    $('hide-ips').checked = data.hideIps; $('hide-ips').disabled = !!data.directOnly;
    $('video-route').disabled = data.hideIps;
    $('video-route').value = data.hideIps ? 'private' : data.directOnly ? 'direct' : 'auto';
  }
  $('vpn').checked = data.vpn;
  if (document.activeElement !== $('forget')) $('forget').value = String(data.forget);
  put($('own'), `Your connection: ${data.own.on ? 'VPN on' : 'no VPN'}${data.own.country ? `, ${region(data.own.country)}` : ''}`);
  const key = JSON.stringify([data.admins, data.invites, data.me]);
  if (key !== previous && !$('admins').querySelector('[aria-expanded=true]')) {
    previous = key;
    const reset = a => h('button', { onclick: () => { resetting = a; $('reset-title').textContent = a.id === data.me ? 'Reset your sign-in?' : `Reset ${capital(a.username)}’s sign-in?`; $('reset-admin').showModal(); } }, 'Reset sign-in');
    const more = a => a.id === data.me ? [h('button', { onclick: () => $('password').showModal() }, 'Change password'), reset(a)]
      : [reset(a), h('button', { class: 'destructive', onclick: () => { removing = a.id; $('remove-title').textContent = `Remove ${capital(a.username)}?`; $('remove-admin').showModal(); } }, 'Remove')];
    $('admins').replaceChildren(...data.admins.map(a => h('li', {}, h('div', {}, h('strong', {}, capital(a.username) + (a.id === data.me ? ' (you)' : ''))), h('div', {}, menu(`More for ${capital(a.username)}`, ...more(a))))),
    ...data.invites.map(i => h('li', {}, h('div', {}, h('strong', {}, capital(i.username)), h('span', {}, i.again ? 'Resetting their sign-in' : 'Invited')),
      h('div', {}, press(h('button', { class: 'btn secondary' }, i.again ? 'Cancel reset' : 'Cancel invite'), async () => { await api('POST', `/api/invites/${encodeURIComponent(i.username)}/cancel`); await refresh(); })))));
  }
  $('own').className = data.own.on ? 'badge' : ''; $('own').dataset.state = data.own.on ? 'warn' : '';
  const s = data.server, at = when, disk = parseInt(s.disk) >= 80 ? `The disk is ${s.disk} full` : '';
  $('server-actions').hidden = $('auto-f').hidden = !s.installed;
  put($('version'), [s.updated && `Updated ${at(s.updated)}`, s.backup && `Backed up ${at(s.backup)}`].filter(Boolean).join('. '));
  put($('server-warn'), s.installed && !s.alive ? `The updater hasn’t reported since ${at(s.seen)}` : disk);
  if (Date.now() - asked > 6000) put($('server-state'), !s.installed ? 'Run this once on the server:'
    : !s.alive ? 'No answer from the updater'
      : s.message || (s.changes.length ? `${s.changes.length} change${s.changes.length > 1 ? 's' : ''} ready` : 'Up to date'));
  if (!s.installed) { $('log').hidden = false; put($('log'), 'cd /opt/isec-camera && sudo git pull && sudo deploy/install-updater.sh'); }
  if (document.activeElement !== $('auto')) $('auto').checked = s.auto;
}
const refresh = every(3000, async current => {
  try { const d = await api('GET', `/api/settings?zone=${encodeURIComponent(zone)}`); if (current()) { data = d; $('stale').hidden = true; render(); } }
  catch { if (current()) { $('stale').hidden = false; put($('stale'), 'Can’t reach the server. Retrying…'); } }
});
refresh();
