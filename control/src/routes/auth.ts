import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { ipKey } from '../ratelimit.js';
import type { Ctx } from '../app.js';
import { verifyPassword, verifyTotp, newSessionId, hashSessionId, newDevice, deviceId, DEVICE_MS } from '../auth.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { loginPage } from '../views/pages.js';
import { openTotp } from '../totp.js';

export const COOKIE = '__Host-isec', DEVICE = '__Host-isec-device';
const SESSION_MS = 12 * 3600_000;

function readCookie(req: FastifyRequest, name: string): string | undefined {
  const h = req.headers.cookie; if (!h || h.length > 4096) return;
  for (const part of h.split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim(); }
}

export function session(ctx: Ctx, req: FastifyRequest) {
  const id = readCookie(req, COOKIE);
  if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id)) return;
  const idHash = hashSessionId(id), s = ctx.db.sessionByIdHash(idHash);
  return s && { ...s, idHash };
}

/** Recheck the session that passed requireAdmin after waiting on work outside the database. */
export function stillSignedIn(ctx: Ctx, req: FastifyRequest): boolean {
  const before = (req as any).session as ReturnType<typeof session>;
  if (!before) return false;
  const now = ctx.db.sessionByIdHash(before.idHash);
  return now?.adminId === before.adminId && now.csrf === before.csrf;
}

/** preHandler for admin pages (redirect) and APIs (401); enforces CSRF on unsafe methods. */
export function requireAdmin(ctx: Ctx, kind: 'page' | 'api') {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const s = session(ctx, req);
    if (!s) return kind === 'page' ? reply.code(303).header('Location', '/login').send() : reply.code(401).send({ error: 'unauthorized' });
    (req as any).session = s;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const sent = (req.headers['x-csrf'] as string | undefined) ?? (req.body as any)?.csrf;
      if (typeof sent !== 'string' || sent.length !== s.csrf.length || !timingEq(sent, s.csrf)) return reply.code(403).send({ error: 'csrf' });
    }
  };
}
function timingEq(a: string, b: string) { const left = Buffer.from(a), right = Buffer.from(b); return left.length === right.length && timingSafeEqual(left, right); }

export function registerAuth(app: FastifyInstance, ctx: Ctx) {
  app.get('/login', async (req, reply) => {
    if (session(ctx, req)) return reply.code(303).header('Location', '/').send();
    reply.header('Cache-Control', 'no-store').type('text/html').send(loginPage({}).v);
  });

  app.post('/login', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const b = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof b.username === 'string' ? b.username.slice(0, 64) : '';
    const tooMany = () => reply.code(429).header('Retry-After', '60').type('text/html').send(loginPage({ error: 'Too many attempts. Wait a minute and try again.' }).v);
    const ipk = ipKey(req.ip), userKey = 'u:' + username.toLowerCase(), admin = ctx.db.adminByUsername(username);
    // A browser that has signed in before has its own limit and hashing slot, out of strangers' reach.
    const device = admin && deviceId(ctx.cfg.dataKey, readCookie(req, DEVICE), admin.id, Date.now());
    if (!(device ? ctx.limit.loginDevice.hit(device) : ctx.limit.login.hit(ipk))) return tooMany();
    let pwOk: boolean;
    try { pwOk = await (device ? ctx.loginKnown : ctx.login).run(() => verifyPassword(typeof b.password === 'string' ? b.password.slice(0, 256) : '', admin?.pwHash)); }
    catch { return reply.code(503).header('Retry-After', '5').type('text/html').send(loginPage({ error: 'The server is busy. Try again in a few seconds.' }).v); }
    const { id, hash } = newSessionId();
    // A password reset can finish while scrypt is queued. Check both factors against the same account revision.
    const signedIn = admin && pwOk && ctx.db.tx(() => {
      const current = ctx.db.adminById(admin.id);
      if (!current || current.pwHash !== admin.pwHash || current.totpSecret !== admin.totpSecret) return false;
      if (!verifyTotp(openTotp(ctx.box, current), b.totp, Date.now(), ctx.totpUsed, current.id)) return false;
      return ctx.db.createSession(hash, current.id, randomBytes(32).toString('base64url'), Date.now() + SESSION_MS);
    });
    // The per-account lock counts failures only and never blocks the right password + code: an attacker who
    // knows the username must not be able to keep the admin out (TOTP already makes guessing infeasible).
    if (!admin || !signedIn) {
      if (!ctx.limit.loginUser.hit(userKey)) return tooMany();
      return reply.code(401).type('text/html').send(loginPage({ error: 'Those details don’t match. Check the password and the 6-digit code.' }).v);
    }
    ctx.limit.loginUser.reset(userKey);
    if (device) ctx.limit.loginDevice.reset(device); else ctx.limit.login.reset(ipk);
    ctx.history.add(admin.username, 'Signed in');
    const attributes = (ms: number) => `Path=/; HttpOnly; ${ctx.cfg.secureCookies ? 'Secure; ' : ''}SameSite=Strict; Max-Age=${ms / 1000}`;
    reply.header('Set-Cookie', [`${COOKIE}=${id}; ${attributes(SESSION_MS)}`, `${DEVICE}=${newDevice(ctx.cfg.dataKey, admin.id, Date.now())}; ${attributes(DEVICE_MS)}`]);
    return reply.code(303).header('Location', '/').send();
  });

  app.post('/logout', { preHandler: requireAdmin(ctx, 'api') }, async (req, reply) => {
    ctx.db.deleteSession((req as any).session.idHash);
    reply.header('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; ${ctx.cfg.secureCookies ? 'Secure; ' : ''}SameSite=Strict; Max-Age=0`);
    return reply.code(303).header('Location', '/login').header('Clear-Site-Data', '"cache"').send();   // players' photos too
  });
}
