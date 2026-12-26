// Pressure test against the local test stack: `e2e/run.sh load [players] [seconds]`. Never against the real server.
// Everything but the video, which doesn't pass through the server: links, long polls, reports, view requests, boards, sign-ins.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import https from 'node:https';

const PLAYERS = Number(process.argv[2] ?? 72), SECONDS = Number(process.argv[3] ?? 30), PDS = 3;
const agent = new https.Agent({ keepAlive: true, maxSockets: 2000, rejectUnauthorized: false });   // localhost, with a certificate of its own
const P = ['compose', '--env-file', 'e2e/.env.test', '-p', 'isec-e2e'], ORIGIN = 'https://localhost';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const took = new Map(), failed = new Map();
const note = (name, ms) => { if (!took.has(name)) took.set(name, []); took.get(name).push(ms); };
const fail = why => failed.set(why, (failed.get(why) ?? 0) + 1);

function call(name, method, path, { body, headers = {}, expect = [200, 201, 204, 303] } = {}) {
  const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  return new Promise(resolve => {
    const at = performance.now();
    const req = https.request({ host: 'localhost', port: 443, method, path, agent, headers: { origin: ORIGIN, ...(data === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }), ...headers } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', d => { text += d; });
      res.on('end', () => {
        if (name) note(name, performance.now() - at);
        if (!expect.includes(res.statusCode)) fail(`${name ?? path} ${res.statusCode}`);
        let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', e => { fail(`${name ?? path} ${e.code}`); resolve({ status: 0, headers: {}, text: '' }); });
    req.end(data);
  });
}
function totp(secret) {
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const key = [];
  for (const c of secret) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { key.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', Buffer.from(key)).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const sdp = way => `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96 97\r\na=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}\r\na=${way}\r\n`;
const newAdmin = name => /secret: ([A-Z2-7]+)/.exec(execFileSync('docker', [...P, 'exec', '-T', 'control', 'node', 'dist/cli.js', 'create-admin', name], { input: 'load-password-123\n', stdio: ['pipe', 'pipe', 'ignore'] }).toString())[1];
const signIn = async (name, secret) => {
  const r = await call('Sign-in', 'POST', '/login', { body: new URLSearchParams({ username: name, password: 'load-password-123', totp: totp(secret) }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  return String(r.headers['set-cookie'] ?? '').split(';')[0];
};

const admins = [0, 1, 2].map(() => { const name = 'load' + crypto.randomBytes(3).toString('hex'); return { name, secret: newAdmin(name) }; });
const cookie = await signIn(admins[0].name, admins[0].secret);
const csrf = /name="csrf" content="([^"]+)"/.exec((await call(null, 'GET', '/', { headers: { cookie } })).text)?.[1];
if (!csrf) throw new Error('could not sign in');
const admin = { cookie, 'x-csrf': csrf };
const players = [], pds = [];
for (let i = 0; i < PLAYERS; i++) { const r = await call(null, 'POST', '/api/players', { body: { name: `Load ${i + 1}` }, headers: admin }); players.push({ token: r.json.link.split('#')[1], stream: r.json.player.stream, tab: crypto.randomUUID(), views: new Set() }); }
for (let i = 0; i < PDS; i++) pds.push((await call(null, 'POST', '/api/viewers', { body: { name: `Load PD ${i + 1}` }, headers: admin })).json.token);
console.log(`${PLAYERS} players, ${PDS} PDs with every camera open, ${SECONDS} seconds`);

let on = true, polls = 0;
/** What a player's page does: hold a poll, answer whoever wants to watch, report every 2 s. */
async function play(p) {
  let start = true;
  await call('Open the player page', 'POST', '/api/player/session', { body: { token: p.token } });
  const report = (async () => { while (on) { await call('Player report', 'POST', '/api/player/stats', { body: { token: p.token, width: 1920, height: 1080, fps: 30, kbps: 6000 } }); await sleep(2500); } })();
  while (on) {
    const r = await call(start ? 'Go live' : null, 'POST', '/api/player/direct', { body: { token: p.token, tab: p.tab, start, have: start ? ['start'] : [...p.views] } });
    if (r.status !== 200) { await sleep(1000); continue; }
    polls++; start = false;
    for (const id of p.views) if (!r.json.keep.includes(id)) p.views.delete(id);
    for (const { id } of r.json.offers) if (!p.views.has(id)) { p.views.add(id); call(null, 'POST', '/api/player/direct/answer', { body: { token: p.token, id, sdp: sdp('sendonly') } }); }
  }
  await report;
}
/** What a PD's grid does: ask who is live, connect to all of them at once, keep asking. */
async function direct(token) {
  const headers = { authorization: 'Bearer ' + token };
  await sleep(1500);
  await Promise.all(players.map(p => call('Connect a camera to a PD', 'POST', `/api/direct/${p.stream}`, { body: sdp('recvonly'), headers: { ...headers, 'content-type': 'application/sdp' } })));
  while (on) { await call('PD grid refresh', 'GET', '/api/grid', { headers }); await sleep(4000); }
}
async function board() { while (on) { await call('Admin board refresh', 'GET', '/api/status', { headers: { cookie } }); await sleep(2000); } }
const usage = [];
async function watchUse() { while (on) { usage.push(await new Promise(r => { import('node:child_process').then(c => c.execFile('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.CPUPerc}} {{.MemUsage}}'], (_e, out) => r(out ?? ''))); })); await sleep(1000); } }

const all = [...players.map(play), ...pds.map(direct), board(), board(), watchUse()];
await sleep(SECONDS * 500);
await Promise.all(admins.slice(1).map(a => signIn(a.name, a.secret)));   // the heaviest thing the server does, in the middle of it
await sleep(SECONDS * 500);
on = false;
await Promise.race([Promise.all(all), sleep(15_000)]);

const at = (list, q) => list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))];
console.log('\n' + 'Request'.padEnd(28) + 'count'.padStart(7) + 'half under'.padStart(13) + '95% under'.padStart(13) + 'slowest'.padStart(12));
for (const [name, list] of took) console.log(name.padEnd(28) + String(list.length).padStart(7) + [.5, .95, 1].map((q, i) => `${at(list, q).toFixed(0)} ms`.padStart(i === 2 ? 12 : 13)).join(''));
for (const part of ['control', 'caddy', 'front', 'stun']) {
  const seen = usage.join('').split('\n').filter(l => l.includes(`-${part}-`)).map(l => l.split(' '));
  if (seen.length) console.log(`${part}: at most ${Math.max(...seen.map(l => parseFloat(l[1])))}% of one core, ${seen.map(l => l[2]).sort((a, b) => parseFloat(a) - parseFloat(b)).at(-1)} memory`);
}
console.log(`${polls} held polls. ` + (failed.size ? `FAILED: ${[...failed].map(([k, n]) => `${k} ×${n}`).join(', ')}` : 'No request failed.'));
process.exit(failed.size ? 1 : 0);
