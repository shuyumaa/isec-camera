import { scrypt as scryptCb, randomBytes, timingSafeEqual, createHmac, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 1 << 17, R = 8, P = 1, LEN = 32;
const OPTS = { N, r: R, p: P, maxmem: 256 * N * R };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const dk = await scrypt(pw.normalize('NFKC'), salt, LEN, OPTS);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

const DUMMY = 'scrypt$131072$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

/** Constant-ish time: always runs one scrypt, even for unknown users (pass undefined). */
export async function verifyPassword(pw: string, stored: string | undefined): Promise<boolean> {
  const parts = (stored ?? DUMMY).split('$');
  const ok = parts.length === 6 && parts[0] === 'scrypt' && Number(parts[1]) === N && Number(parts[2]) === R && Number(parts[3]) === P;
  const use = ok ? parts : DUMMY.split('$');
  const salt = Buffer.from(use[4]!, 'base64');
  const want = Buffer.from(use[5]!, 'base64');
  if (want.length !== LEN) return false;
  const dk = await scrypt(String(pw).normalize('NFKC'), salt, LEN, OPTS);
  return timingSafeEqual(dk, want) && ok && stored !== undefined;
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf: Buffer): string {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function base32Decode(s: string): Buffer {
  let bits = 0, val = 0; const out: number[] = [];
  for (const c of s.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(c); if (i < 0) throw new Error('bad base32');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function newTotpSecret(): string { return base32Encode(randomBytes(20)); }

function hotp(key: Buffer, counter: number): string {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1]! & 0xf;
  const code = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(code % 1_000_000).padStart(6, '0');
}

export function totpAt(secret: string, ms: number): string { return hotp(base32Decode(secret), Math.floor(ms / 30_000)); }

/** Accepts current ±1 step; rejects reuse of a step already accepted for `who`. */
export interface TotpStore { get(who: string): number | undefined; set(who: string, step: number): unknown }

/** `secret` is null when it can't be opened: then no code is right. */
export function verifyTotp(secret: string | null, code: unknown, nowMs: number, lastUsed: TotpStore, who: string): boolean {
  if (!secret || typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
  const key = base32Decode(secret); const step = Math.floor(nowMs / 30_000);
  for (const d of [-1, 0, 1]) {
    const s = step + d;
    const a = Buffer.from(hotp(key, s)); const b = Buffer.from(code);
    if (timingSafeEqual(a, b)) {
      if ((lastUsed.get(who) ?? -Infinity) >= s) return false;
      lastUsed.set(who, s);
      return true;
    }
  }
  return false;
}

export function newSessionId(): { id: string; hash: string } {
  const id = randomBytes(32).toString('base64url');
  return { id, hash: createHash('sha256').update(id).digest('hex') };
}
export const hashSessionId = (id: string) => createHash('sha256').update(id).digest('hex');

/**
 * Marks a browser in which an admin has signed in. It opens nothing: it only gives the sign-in form limits of its own, so
 * that strangers' failed attempts cannot keep admins out.
 */
export const DEVICE_MS = 90 * 24 * 3600_000;
const deviceMac = (key: string, admin: string, expires: string, id: string) =>
  createHmac('sha256', key).update(['sign-in device', admin, expires, id].join('\n')).digest('base64url');
export function newDevice(key: string, admin: string, now: number): string {
  const expires = String(now + DEVICE_MS), id = randomBytes(16).toString('base64url');
  return `${expires}.${id}.${deviceMac(key, admin, expires, id)}`;
}
/** The device's id, if the cookie is genuine, current and belongs to this admin. */
export function deviceId(key: string, cookie: string | undefined, admin: string, now: number): string | undefined {
  const m = /^(\d{13})\.([\w-]{22})\.([\w-]{43})$/.exec(cookie ?? '');
  if (!m || Number(m[1]) <= now) return;
  return timingSafeEqual(Buffer.from(m[3]!), Buffer.from(deviceMac(key, admin, m[1]!, m[2]!))) ? m[2] : undefined;
}
