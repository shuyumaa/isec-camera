// Looks at the site from outside, as a player's browser would, and tells a chat when it breaks and when it works again. No packages.
// GitHub runs it (.github/workflows/watch.yml). Any computer but the server itself can too: README, "Alerts".
//   SITE=cam.isec.net.cn ALERT_WEBHOOK=https://discord.com/api/webhooks/... LAST=success|failure node deploy/watch.mjs
// Exit code: 0 all is well, 1 something is wrong, 2 not set up. LAST is how the run before ended: only news is sent.
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { connect as tcp } from 'node:net';
import { connect as tls } from 'node:tls';

const DAYS = 7, DAY = 24 * 3600_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Each check gives '' or a sentence that says what is wrong. */
export async function checkPage(url, ms = 10_000) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'isec-camera-watch' }, redirect: 'manual', signal: AbortSignal.timeout(ms) }), body = await r.text();
    return r.status !== 200 ? `The site answers ${r.status}.` : body.includes('ISEC Camera') ? '' : 'The site shows another page.';
  } catch { return 'The site doesn’t answer.'; }
}

export const checkCertificate = (host, port = 443, options = {}, ms = 10_000) => new Promise(resolve => {
  const done = said => { socket.destroy(); resolve(said); };
  const socket = tls({ host, port, servername: host, ...options, rejectUnauthorized: false }, () => {
    const days = Math.floor((Date.parse(socket.getPeerCertificate().valid_to) - Date.now()) / DAY);
    done(!socket.authorized ? `The certificate isn’t valid (${socket.authorizationError}).` : days < DAYS ? `The certificate runs out in ${days} days.` : '');
  });
  socket.setTimeout(ms, () => done('The certificate can’t be read.'));
  socket.on('error', () => done('The certificate can’t be read.'));
});

/** One STUN question to the relay. An answer to it means that the relay runs and that the port is open. */
export const checkRelay = (host, port = 3478, how = 'udp', ms = 3000) => new Promise(resolve => {
  const id = randomBytes(12), ask = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]);
  let close = () => {}, timer = 0;
  const done = ok => { clearTimeout(timer); close(); resolve(ok ? '' : `The relay doesn’t answer over ${how.toUpperCase()}.`); };
  const heard = m => { if (m.length >= 20 && m.readUInt16BE(0) === 0x0101 && m.subarray(8, 20).equals(id)) done(true); };
  timer = setTimeout(done, ms, false);
  if (how === 'udp') {
    const s = createSocket('udp4'); close = () => { close = () => {}; s.close(); };
    s.on('message', heard); s.on('error', () => done(false));
    s.connect(port, host, () => { for (const at of [0, ms / 3, ms * 2 / 3]) setTimeout(() => { try { s.send(ask, () => {}); } catch { /* closed: an answer came */ } }, at); });   // packets get lost
  } else {
    const s = tcp({ host, port }, () => s.write(ask)); close = () => s.destroy();
    s.on('data', heard); s.on('error', () => done(false));
  }
});

/** What to send, if anything. */
export function news(problems, last, site) {
  if (problems.length) return last === 'failure' ? '' : `${site} has a problem. ${problems.join(' ')}`;
  return last === 'failure' ? `${site} works again.` : '';
}

/** Chats want the words under different names. */
export function message(webhook, text) {
  const { hostname } = new URL(webhook);
  if (/(^|\.)discord(app)?\.com$/.test(hostname)) return { content: text };
  if (/(^|\.)(feishu\.cn|larksuite\.com)$/.test(hostname)) return { msg_type: 'text', content: { text } };
  if (hostname === 'qyapi.weixin.qq.com' || hostname === 'oapi.dingtalk.com') return { msgtype: 'text', text: { content: text } };
  return { text };
}

async function main({ SITE, ALERT_WEBHOOK, LAST = '', TRIES = '3', PAUSE_MS = '20000' }) {
  if (!SITE) { console.error('Set SITE to the domain, such as cam.isec.net.cn.'); return 2; }
  const { hostname, port } = new URL(`https://${SITE}`);
  let problems = [];
  // The internet hiccups. It counts only if it goes on.
  for (let i = 0; i < Number(TRIES); i++) {
    if (i) await sleep(Number(PAUSE_MS));
    problems = (await Promise.all([checkPage(`https://${SITE}/`), checkCertificate(hostname, Number(port) || 443), checkRelay(hostname), checkRelay(hostname, 3478, 'tcp')])).filter(Boolean);
    if (!problems.length) break;
  }
  console.log(problems.join('\n') || 'All is well.');
  const text = news(problems, LAST, SITE);
  if (text && ALERT_WEBHOOK) {
    const sent = await fetch(ALERT_WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message(ALERT_WEBHOOK, text)), signal: AbortSignal.timeout(10_000) }).then(r => r.ok, () => false);
    if (!sent) { console.error('The message didn’t go out. Check ALERT_WEBHOOK.'); return 1; }   // never print it: whoever has it can post
  }
  return problems.length ? 1 : 0;
}
if (process.argv[1] && import.meta.filename === process.argv[1]) process.exitCode = await main(process.env);
