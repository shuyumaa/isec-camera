import { openDb } from '../src/db.js';
import { buildApp, type Config } from '../src/app.js';
import { hashPassword, totpAt, newTotpSecret } from '../src/auth.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ORIGIN = 'https://cam.example.test';

export function testConfig(over: Partial<Config> = {}): Config {
  const dir = mkdtempSync(join(tmpdir(), 'isec-'));
  return {
    publicOrigin: ORIGIN, hookSecret: 'h'.repeat(40), dataKey: 'd'.repeat(40), readUser: 'packager', readPass: 'p'.repeat(40),
    keysDir: join(dir, 'keys'), hlsDir: join(dir, 'hls'), mtxApi: 'http://127.0.0.1:1', mtxRtsp: 'rtsp://127.0.0.1:1',
    secureCookies: true, stun: ['stun:cam.example.test:3478'], ...over,
  };
}

export async function setup(over: Partial<Config> = {}) {
  const db = openDb(':memory:');
  const secret = newTotpSecret();
  db.createAdmin('sean', await hashPassword('correct horse battery'), secret);
  const cfg = testConfig(over);
  const app = await buildApp({ db, cfg, startBackground: false });
  return { db, app, cfg, secret };
}

export async function login(app: Awaited<ReturnType<typeof setup>>['app'], secret: string, ip = '10.0.0.1') {
  const res = await app.inject({ method: 'POST', url: '/login', remoteAddress: ip,
    headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ username: 'sean', password: 'correct horse battery', totp: totpAt(secret, Date.now()) }).toString() });
  const cookie = String(res.headers['set-cookie'] ?? '').split(';')[0]!;
  const page = await app.inject({ url: '/', headers: { cookie } });
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1] ?? /<meta name="csrf" content="([^"]+)"/.exec(page.body)?.[1] ?? '';
  return { res, cookie, csrf };
}
