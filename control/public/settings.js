import { zone } from './player-core.js';
import { $, api, capital, confirmAction, copy, dialogs, every, h, press, put, region, submit, toast } from './ui.js';
const when = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
let data = null, removing = null, resetting = null, link = '', asked = 0, previous = '';
dialogs(d => { if (d.id === 'invited') link = ''; if (d.id === 'remove-admin') removing = null; if (d.id === 'reset-admin') resetting = null; });
const sendLink = (title, text) => { $('invited-title').textContent = title; $('invited-text').textContent = text; $('invited').showModal(); };

for (const r of document.querySelectorAll('[name=mode]')) r.onchange = async () => {
  try { await api('POST', '/api/settings/face', { mode: r.value }); toast('Saved'); } catch (e) { toast(e.message); }
  refresh();
};
$('hide-ips').onchange = async () => {
  try { await api('POST', '/api/settings/addresses', { hide: $('hide-ips').checked }); toast('Saved'); } catch (e) { toast(e.message); }
  refresh();
};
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
  $('invite').reset();
  sendLink(`Invite for ${capital(username)}`, 'Works once, for 24 hours.'); await refresh();
});
$('copy-invite').onclick = () => copy(link, 'Link');
submit($('password').querySelector('form'), async ({ password, next, code }) => { await api('POST', '/api/me/password', { password, next, code }); $('password').close(); toast('Password changed'); });
submit($('reset-admin').querySelector('form'), async ({ code }) => {
  const { id, username } = resetting, made = (await api('POST', `/api/admins/${id}/reset`, { code })).link;
  $('reset-admin').close();
  if (id === data.me) { location.href = made; return; }
  link = made; sendLink(`New sign-in for ${capital(username)}`, 'Works once, for 24 hours. The old one works until then.'); await refresh();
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
  $('hide-ips').checked = data.hideIps; $('vpn').checked = data.vpn;
  if (document.activeElement !== $('forget')) $('forget').value = String(data.forget);
  // 1.2 Mbps is a 480p camera at its best, see player-core.js.
  put($('relay'), data.relay ? `${data.hideIps ? 'Now' : 'With the cameras open now,'} about ${Math.ceil(data.relay / 1000)} Mbps in and out.` : 'Ten cameras take about 12 Mbps in and out for each person watching.');
  put($('own'), `Your connection: ${data.own.on ? 'VPN on' : 'no VPN'}${data.own.country ? `, ${region(data.own.country)}` : ''}`);
  const key = JSON.stringify([data.admins, data.invites, data.me]);
  if (key !== previous) {
    previous = key;
    $('admins').replaceChildren(...data.admins.map(a => h('li', {}, h('div', {}, h('strong', {}, capital(a.username) + (a.id === data.me ? ' (you)' : ''))),
      h('div', {}, a.id === data.me ? h('button', { class: 'btn ghost', onclick: () => $('password').showModal() }, 'Change password') : null,
        h('button', { class: 'btn ghost', onclick: () => { resetting = a; $('reset-title').textContent = a.id === data.me ? 'Reset your sign-in?' : `Reset ${capital(a.username)}’s sign-in?`; $('reset-admin').querySelector('p').textContent = a.id === data.me ? 'You choose a new password and authenticator next.' : 'They get a link to choose a new password and authenticator.'; $('reset-admin').showModal(); } }, 'Reset sign-in'),
        a.id === data.me ? null : h('button', { class: 'btn destructive', onclick: () => { removing = a.id; $('remove-title').textContent = `Remove ${capital(a.username)}?`; $('remove-admin').showModal(); } }, 'Remove')))),
    ...data.invites.map(i => h('li', {}, h('div', {}, h('strong', {}, capital(i.username)), h('span', {}, i.again ? 'Resetting their sign-in' : 'Invited')),
      h('div', {}, press(h('button', { class: 'btn ghost' }, i.again ? 'Cancel reset' : 'Cancel invite'), async () => { await api('POST', `/api/invites/${encodeURIComponent(i.username)}/cancel`); await refresh(); })))));
  }
  const s = data.server, at = when;
  $('server-actions').hidden = $('auto-f').hidden = !s.installed;
  put($('version'), [s.updated && `Updated ${at(s.updated)}`, s.backup && `Backed up ${at(s.backup)}`, parseInt(s.disk) >= 80 && `Disk ${s.disk} full`].filter(Boolean).join('. '));
  if (Date.now() - asked > 6000) put($('server-state'), !s.installed ? 'Run this once on the server:'
    : !s.alive ? `The updater hasn’t reported since ${at(s.seen)}.`
      : s.message || (s.changes.length ? `${s.changes.length} change${s.changes.length > 1 ? 's' : ''} ready` : 'Up to date.'));
  if (!s.installed) { $('log').hidden = false; put($('log'), 'cd ~/isec-camera && git pull && sudo deploy/install-updater.sh'); }
  if (document.activeElement !== $('auto')) $('auto').checked = s.auto;
}
const refresh = every(3000, async current => {
  try { const d = await api('GET', `/api/settings?zone=${encodeURIComponent(zone)}`); if (current()) { data = d; $('stale').hidden = true; render(); } }
  catch { if (current()) { $('stale').hidden = false; put($('stale'), 'Can’t reach the server. Retrying…'); } }
});
refresh();
