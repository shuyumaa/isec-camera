// Runs deploy/watch.mjs's checks against stand-ins on this computer. No Docker, no internet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createSocket, Socket } from 'node:dgram';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as tlsServer } from 'node:https';
import { createServer as tcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCertificate, checkPage, checkRelay, message, news, relayChecks } from './watch.mjs';

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
/** Binding success with an XOR-MAPPED-ADDRESS, as coturn returns. */
const answer = q => q.length >= 20 && q.readUInt16BE(0) === 1 ? Buffer.concat([
  Buffer.from([1, 1, 0, 12]), q.subarray(4, 20), Buffer.from('0020000800012c84e112a643', 'hex')
]) : null;

async function udpRelay(t, reply) {
  const udp = createSocket('udp4');
  t.after(() => udp.close());
  udp.on('message', (d, from) => {
    const a = reply(answer(d));
    if (a) udp.send(a, from.port, from.address);
  });
  await new Promise(r => udp.bind(0, '127.0.0.1', r));
  return udp.address().port;
}

test('the page must answer, and be ours', async () => {
  let say = [200, '<title>Welcome – ISEC Camera</title>'], agent = '';
  const s = createServer((q, r) => { agent = q.headers['user-agent']; r.writeHead(say[0]); r.end(say[1]); }), url = `http://127.0.0.1:${await listen(s)}`;
  assert.equal(await checkPage(url), '');
  assert.equal(agent, 'isec-camera-watch');
  say = [502, 'Bad gateway']; assert.match(await checkPage(url), /site answers 502/);
  say = [200, 'Domain for sale']; assert.match(await checkPage(url), /another page/);
  s.close(); s.closeAllConnections();
  assert.match(await checkPage(url), /site doesn’t answer/);
});

test('the certificate must last another week', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-'));
  try {
    for (const [days, said] of [[30, /^$/], [3, /certificate runs out in [23] days/]]) {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', join(dir, 'k'), '-out', join(dir, 'c'), '-days', String(days), '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
      const ca = readFileSync(join(dir, 'c')), s = tlsServer({ key: readFileSync(join(dir, 'k')), cert: ca }), port = await listen(s);
      assert.match(await checkCertificate('localhost', port, { ca }), said);
      assert.match(await checkCertificate('localhost', port), /certificate isn’t valid/);   // nobody vouches for it
      s.close();
      assert.match(await checkCertificate('localhost', port, { ca }), /certificate can’t be read/);
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test('the relay must answer over UDP and TCP', async t => {
  let deaf = false;
  const udp = createSocket('udp4'), tcp = tcpServer(c => { c.on('error', () => {}); c.on('data', d => { const a = answer(d); if (a && !deaf) c.write(a); }); });
  const port = await listen(tcp);
  t.after(() => { udp.close(); tcp.close(); });
  udp.on('message', (d, from) => { const a = answer(d); if (a && !deaf) udp.send(a, from.port, from.address); });
  await new Promise(r => udp.bind(port, '127.0.0.1', r));
  for (const how of ['udp', 'tcp']) assert.equal(await checkRelay('127.0.0.1', port, how, 300), '');
  deaf = true;
  for (const how of ['udp', 'tcp']) assert.match(await checkRelay('127.0.0.1', port, how, 300), new RegExp(`${how.toUpperCase()}.*${port}.*timed out`));
});

test('UDP retries a refusal and a lost packet within the original deadline', async t => {
  let received = 0;
  const port = await udpRelay(t, a => ++received === 2 ? a : null);
  t.mock.method(Socket.prototype, 'send', function () {
    queueMicrotask(() => this.emit('error', Object.assign(new Error(), { code: 'ECONNREFUSED' })));
  }, { times: 1 });
  assert.equal(await checkRelay('127.0.0.1', port, 'udp', 450), '');
  assert.equal(received, 2);
});

test('a persistent UDP refusal identifies the port and socket error', async t => {
  const port = await udpRelay(t, () => null);
  const sends = t.mock.method(Socket.prototype, 'send', function (data, callback) {
    queueMicrotask(() => callback(Object.assign(new Error(), { code: 'ECONNREFUSED' })));
  });
  assert.equal(await checkRelay('127.0.0.1', port, 'udp', 150), `The relay check failed on UDP port ${port} (ECONNREFUSED).`);
  assert.equal(sends.mock.callCount(), 3);
});

test('DNS errors are distinct from UDP timeouts', async t => {
  t.mock.method(Socket.prototype, 'connect', function () {
    queueMicrotask(() => this.emit('error', Object.assign(new Error(), { syscall: 'getaddrinfo', code: 'ENOTFOUND' })));
  });
  assert.match(await checkRelay('cam.test', 443, 'udp', 150), /UDP.*443.*DNS.*ENOTFOUND/);
});

test('a late DNS lookup cannot start sending after the deadline', async t => {
  let connected;
  t.mock.method(Socket.prototype, 'connect', (port, host, callback) => { connected = callback; });
  const sends = t.mock.method(Socket.prototype, 'send', () => {});
  assert.match(await checkRelay('cam.test', 3478, 'udp', 30), /timed out/);
  connected();
  await new Promise(r => setTimeout(r, 40));
  assert.equal(sends.mock.callCount(), 0);
});

test('a successful fallback does not hide a failed port', async () => {
  for (const failed of ['udp/3478', 'udp/443', 'tcp/3478']) {
    const answers = await Promise.all(relayChecks('cam.test', async (host, port, how) => {
      assert.equal(host, 'cam.test');
      return `${how}/${port}` === failed ? failed : '';
    }));
    assert.deepEqual(answers.filter(Boolean), [failed]);
  }
});

test('a malformed or unrelated Binding reply cannot clear an alert', async t => {
  let change;
  const port = await udpRelay(t, a => change(a));
  for (const offset of [0, 3, 4, 8, 21, 23, 25]) { // type, length, cookie, ID, attribute, size, address family
    change = a => { a[offset] ^= 1; return a; };
    assert.match(await checkRelay('127.0.0.1', port, 'udp', 90), /invalid STUN/, `offset ${offset}`);
  }
  change = a => a.subarray(0, 20);
  assert.match(await checkRelay('127.0.0.1', port, 'udp', 90), /invalid STUN/);
});

test('TCP may deliver one Binding reply in several pieces', async t => {
  const tcp = tcpServer(c => c.once('data', d => {
    const a = answer(d);
    c.write(a.subarray(0, 12));
    setTimeout(() => c.end(a.subarray(12)), 20);
  }));
  t.after(() => tcp.close());
  assert.equal(await checkRelay('127.0.0.1', await listen(tcp), 'tcp', 300), '');
});

test('only news is sent', () => {
  assert.equal(news([], 'success', 'cam.test'), '');
  assert.equal(news([], '', 'cam.test'), '');
  assert.equal(news([], 'failure', 'cam.test'), 'cam.test works again.');
  assert.equal(news(['The site answers 502.'], 'success', 'cam.test'), 'cam.test has a problem. The site answers 502.');
  assert.equal(news(['The site answers 502.'], '', 'cam.test'), 'cam.test has a problem. The site answers 502.');
  assert.equal(news(['The site answers 502.'], 'failure', 'cam.test'), '');
});

test('Discord and the others want the words under different names', () => {
  assert.deepEqual(message('https://discord.com/api/webhooks/1/x', 'hi'), { content: 'hi' });
  assert.deepEqual(message('https://hooks.slack.com/services/x', 'hi'), { text: 'hi' });
  assert.deepEqual(message('https://open.feishu.cn/open-apis/bot/v2/hook/x', 'hi'), { msg_type: 'text', content: { text: 'hi' } });
  assert.deepEqual(message('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', 'hi'), { msgtype: 'text', text: { content: 'hi' } });
});

test('as a program: fails, and tells the webhook without printing its address', async () => {
  const got = [], hook = createServer((q, r) => { let b = ''; q.on('data', d => { b += d; }); q.on('end', () => { got.push(JSON.parse(b)); r.end(); }); }), port = await listen(hook);
  const run = env => new Promise(done => {
    let said = '';
    const p = spawn(process.execPath, [new URL('watch.mjs', import.meta.url).pathname], { env: { PATH: process.env.PATH, SITE: '127.0.0.1:1', TRIES: '2', PAUSE_MS: '10', ALERT_WEBHOOK: `http://127.0.0.1:${port}/secret`, ...env } });
    for (const s of [p.stdout, p.stderr]) s.on('data', d => { said += d; });
    p.on('close', code => done({ code, said }));
  });
  const first = await run({ LAST: 'success' });
  assert.equal(first.code, 1);
  assert.equal(got.length, 1);
  assert.match(got[0].text, /^127\.0\.0\.1:1 has a problem\. The site doesn’t answer\./);
  assert.doesNotMatch(first.said, /secret/);
  assert.equal((await run({ LAST: 'failure' })).code, 1);
  assert.equal(got.length, 1);   // said already
  assert.equal((await run({ SITE: '' })).code, 2);
  hook.close();
});
