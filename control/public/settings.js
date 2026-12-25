import { $, api, confirmAction, copy, dialogs, every, h, press, put, submit, toast } from './ui.js';
let data = null, removing = null, link = '', asked = 0, previous = '';
dialogs(d => { if (d.id === 'invited') link = ''; if (d.id === 'remove-admin') removing = null; });

for (const r of document.querySelectorAll('[name=mode]')) r.onchange = async () => {
  try { await api('POST', '/api/settings/face', { mode: r.value }); toast('Saved'); } catch (e) { toast(e.message); }
  refresh();
};
submit($('invite'), async ({ username, code }) => {
  link = (await api('POST', '/api/admins', { username, code })).link;
  $('invite').reset();
  $('invited-text').textContent = `Send it to ${username} only. It works once, for 24 hours. They choose their own password.`;
  $('invited').showModal(); await refresh();
});
$('copy-invite').onclick = () => copy(link, 'Invite link');
submit($('remove-admin').querySelector('form'), async ({ code }) => { await api('POST', `/api/admins/${removing}/remove`, { code }); $('remove-admin').close(); await refresh(); toast('Admin removed'); });

const send = (action, text) => async () => { await api('POST', '/api/server', { action }); asked = Date.now(); put($('server-state'), text); };
for (const [id, text, prompt] of [['update', 'Update requested. It starts within a few seconds.', 'Cameras drop for a moment. Update?'], ['restart', 'Restart requested.', 'Cameras drop for a moment. Restart?']])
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
  throw new Error('The server hasn’t sent its logs. Try again in a minute.');
});

function render() {
  for (const r of document.querySelectorAll('[name=mode]')) if (!$('face').contains(document.activeElement)) r.checked = r.value === data.face;
  const key = JSON.stringify([data.admins, data.invites, data.me]);
  if (key !== previous) {
    previous = key;
    $('admins').replaceChildren(...data.admins.map(a => h('li', {}, h('div', {}, h('strong', {}, a.username), a.id === data.me ? h('span', {}, 'You') : null),
      h('div', {}, a.id === data.me ? null : h('button', { class: 'btn destructive', onclick: () => { removing = a.id; $('remove-title').textContent = `Remove ${a.username}?`; $('remove-admin').showModal(); } }, 'Remove')))),
    ...data.invites.map(i => h('li', {}, h('div', {}, h('strong', {}, i.username), h('span', {}, 'Invited, hasn’t joined yet')),
      h('div', {}, press(h('button', { class: 'btn ghost' }, 'Cancel invite'), async () => { await api('POST', `/api/invites/${encodeURIComponent(i.username)}/cancel`); await refresh(); })))));
  }
  const s = data.server, at = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  $('server-actions').hidden = $('auto-f').hidden = !s.installed;
  put($('version'), s.version ? `Version ${s.version}${s.updated ? `, installed ${at(s.updated)}` : ''}${s.disk ? `. Disk ${s.disk} full.` : ''}` : '');
  if (Date.now() - asked > 6000) put($('server-state'), !s.installed ? 'To update from here, run this once on the server: cd ~/isec-camera && git pull && sudo deploy/install-updater.sh'
    : !s.alive ? `The updater hasn’t reported since ${at(s.seen)}. Check the server.`
      : s.message || (s.changes.length ? `${s.changes.length} change${s.changes.length > 1 ? 's' : ''} ready to install.${s.auto && data.live ? ' It waits until nobody is live.' : ''}` : 'Up to date.'));
  $('changes').hidden = !s.changes.length;
  $('changes').replaceChildren(...s.changes.map(c => h('li', {}, c)));
  if (document.activeElement !== $('auto')) $('auto').checked = s.auto;
  const i = data.isec;
  put($('isec'), !i.configured ? 'Not connected. Set ISEC_SECRET in .env on the server.' : i.error ? i.error : i.at ? `Connected. ${i.teams} teams and ${i.matches} matches.` : 'Connecting…');
}
const refresh = every(3000, async current => {
  try { const d = await api('GET', '/api/settings'); if (current()) { data = d; $('stale').hidden = true; render(); } }
  catch { if (current()) { $('stale').hidden = false; put($('stale'), 'Can’t reach the server. If it’s updating, it’s back within a minute.'); } }
});
refresh();
