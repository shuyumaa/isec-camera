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

/** Check the Binding success, its cookie and transaction ID, and coturn's XOR-MAPPED-ADDRESS. */
function bindingReply(m, ask) {
  if (m.length < 20 || m.length % 4 || m.readUInt16BE(0) !== 0x0101 ||
      m.readUInt16BE(2) !== m.length - 20 || !m.subarray(4, 20).equals(ask.subarray(4))) return false;
  let mapped = false;
  for (let i = 20; i < m.length;) {
    const size = m.readUInt16BE(i + 2);
    if (i + 4 + size > m.length) return false;
    if (m.readUInt16BE(i) === 0x0020) {
      if (!(size === 8 && m[i + 5] === 1 || size === 20 && m[i + 5] === 2)) return false;
      mapped = true;
    }
    i += 4 + Math.ceil(size / 4) * 4; // attributes are padded to four bytes
  }
  return mapped;
}

/** One STUN transaction per endpoint. UDP can retry within the same deadline. */
export const checkRelay = (host, port = 3478, how = 'udp', ms = 3000) => new Promise(resolve => {
  const ask = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), randomBytes(12)]);
  const udp = how === 'udp', s = udp ? createSocket('udp4') : tcp({ host, port }, () => s.write(ask));
  let closed = false, sent = 0, retry, problem = 'timed out';
  const done = reason => {
    if (closed) return;
    closed = true;
    clearTimeout(timer); clearTimeout(retry);
    if (udp) s.close(); else s.destroy();
    resolve(reason ? `The relay check failed on ${how.toUpperCase()} port ${port} (${reason}).` : '');
  };
  const timer = setTimeout(() => done(problem), ms);
  const onError = e => {
    if (!e) return;
    problem = e.syscall === 'getaddrinfo' ? `DNS lookup failed, ${e.code}` : e.code || 'socket error';
    if (!udp || !sent) done(problem); // Only a connected UDP socket can retry.
  };
  s.on('error', onError);
  if (udp) {
    const send = () => {
      if (closed) return;
      sent++;
      s.send(ask, onError);
      if (sent < 3) retry = setTimeout(send, ms / 3);
    };
    s.on('message', m => {
      if (bindingReply(m, ask)) done();
      else problem = 'invalid STUN reply';
    });
    s.connect(port, host, send);
  } else {
    let reply = Buffer.alloc(0);
    s.on('data', chunk => {
      reply = Buffer.concat([reply, chunk]);
      if (reply.length >= 20 && reply.length >= 20 + reply.readUInt16BE(2))
        done(bindingReply(reply, ask) ? '' : 'invalid STUN reply');
    });
    s.on('end', () => done('incomplete STUN reply'));
  }
});

/** Each published STUN endpoint must answer, even if another route works. */
export const relayChecks = (host, check = checkRelay) =>
  [check(host, 3478, 'udp'), check(host, 443, 'udp'), check(host, 3478, 'tcp')];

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
    problems = (await Promise.all([checkPage(`https://${SITE}/`), checkCertificate(hostname, Number(port) || 443), ...relayChecks(hostname)])).filter(Boolean);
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
