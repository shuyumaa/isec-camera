import { randomBytes, createHash, timingSafeEqual, randomInt } from 'node:crypto';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const STREAM_RE = /^[a-z0-9]{12}$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function isToken(t: unknown): t is string {
  return typeof t === 'string' && TOKEN_RE.test(t);
}

/** The hash to look a token up by. Undefined for anything that can't be one. */
export const hashOf = (t: unknown): string | undefined => isToken(t) ? hashToken(t) : undefined;
/** The same for the token in the Authorization header. */
export const bearer = (req: { headers: { authorization?: string | undefined } }) => hashOf(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]);

export function verifyToken(token: unknown, hash: string): boolean {
  if (!isToken(token) || typeof hash !== 'string' || hash.length !== 64) return false;
  return timingSafeEqual(Buffer.from(hashToken(token), 'hex'), Buffer.from(hash, 'hex'));
}

export function newStreamId(): string {
  let s = '';
  for (let i = 0; i < 12; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

export function isStreamId(s: unknown): s is string {
  return typeof s === 'string' && STREAM_RE.test(s);
}
