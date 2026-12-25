import { openDb } from '../src/db.js';
import { buildApp, makeCtx, type Config } from '../src/app.js';
import type { Engine } from '../src/face.js';
import { hashPassword, totpAt, newTotpSecret } from '../src/auth.js';

export const ORIGIN = 'https://cam.example.test';
/** The least a browser sends: one DTLS-SRTP video stream. */
export const sdp = (extra = '') => `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96 97\r\na=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}\r\n${extra}`;

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    publicOrigin: ORIGIN, dataKey: 'd'.repeat(40), secureCookies: true, stun: ['stun:cam.example.test:3478'], turn: ['turn:cam.example.test:3478?transport=udp', 'turn:cam.example.test:3478?transport=tcp'],
    isecOrigin: 'https://isec.example.test', opsDir: '/nonexistent', ...over,
  };
}

export async function setup(over: Partial<Config> = {}, engine?: Engine, get?: typeof fetch) {
  const db = openDb(':memory:');
  const secret = newTotpSecret();
  db.createAdmin('sean', await hashPassword('correct horse battery'), secret);
  const cfg = testConfig(over);
  const ctx = makeCtx(db, cfg, engine, get), app = await buildApp({ db, cfg, ctx });
  return { db, app, cfg, secret, ctx };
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
