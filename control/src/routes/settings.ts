import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.js';
import { requireAdmin, stillSignedIn } from './auth.js';
import { hashPassword, newTotpSecret, verifyPassword, verifyTotp } from '../auth.js';
import { ACTIONS, type Action } from '../ops.js';
import { hashToken, isToken, newToken } from '../tokens.js';
import { FORGET } from '../history.js';
import { qrSvg } from '../qr.js';
import { joinPage, latencyPage, settingsPage } from '../views/pages.js';
import { DIRECT_ONLY, directOnly, HIDE_IPS, hidesIps } from '../turn.js';
import { RECONNECT } from '../vpn.js';
import { ipKey } from '../ratelimit.js';
import { openTotp, sealTotp } from '../totp.js';

const NAME = /^[a-zA-Z0-9_.-]{2,32}$/, INVITE_MS = 24 * 3600_000;
const LATER = 'Too many tries. Wait 15 minutes.', BUSY = 'The server is busy. Try again in a few seconds.', SHORT = 'Use at least 12 characters for the password.';
const good = (password: unknown): password is string => typeof password === 'string' && password.length >= 12 && password.length <= 256;
const otpauth = (user: string, secret: string) => `otpauth://totp/ISEC%20Camera:${encodeURIComponent(user)}?secret=${secret}&issuer=ISEC%20Camera`;

export function registerSettings(app: FastifyInstance, ctx: Ctx) {
  const page = requireAdmin(ctx, 'page'), api = requireAdmin(ctx, 'api');
  const me = (req: FastifyRequest) => ctx.db.adminById((req as any).session.adminId)!;
  /** Accounts change only with a fresh code, so a browser left signed in is not enough to add an admin. */
  const code = (req: FastifyRequest): string | null => {
    const a = me(req);
    if (!ctx.limit.code.hit(a.id)) return LATER;
    if (!verifyTotp(openTotp(ctx.box, a), (req.body as any)?.code, Date.now(), ctx.totpUsed, a.id)) return 'That code didn’t work. Wait for the next one in your authenticator app.';
    ctx.limit.code.reset(a.id);
    return null;
  };

  app.get('/settings', { preHandler: page }, async (req, reply) =>
    reply.header('Cache-Control', 'no-store').type('text/html').send(settingsPage({ csrf: (req as any).session.csrf, user: me(req)?.username ?? '' }).v));

  app.get('/latency', { preHandler: page }, async (req, reply) =>
    reply.header('Cache-Control', 'no-store').type('text/html').send(latencyPage({ csrf: (req as any).session.csrf, user: me(req)?.username ?? '' }).v));

  app.get<{ Querystring: { zone?: unknown } }>('/api/settings', { preHandler: api }, async (req, reply) => {
    const own = ctx.vpn.look(req.ip, req.query.zone);   // so that an admin can see what the server makes of a VPN
    if (own.on) reply.header(RECONNECT, '1');
    return reply.header('Cache-Control', 'no-store').send({
      own, me: me(req).id, admins: ctx.db.listAdmins(), invites: ctx.db.listInvites(), face: ctx.faces.mode(), hideIps: hidesIps(ctx), directOnly: directOnly(ctx), forget: ctx.history.forget(), vpn: ctx.vpn.blocks(),
      server: ctx.ops.status(), live: liveCount(ctx), now: Date.now(),
    });
  });

  app.post('/api/settings/face', { preHandler: api }, async (req, reply) => {
    const mode = (req.body as any)?.mode;
    if (mode !== 'auto' && mode !== 'manual' && mode !== 'off') return reply.code(400).send({ error: 'bad request' });
    ctx.faces.setMode(mode);
    ctx.history.by(req, `Set the player check to ${{ auto: 'Automatic', manual: 'By hand', off: 'Off' }[mode as 'auto' | 'manual' | 'off']}`);
    return { ok: true };
  });

  app.post('/api/settings/addresses', { preHandler: api }, async (req, reply) => {
    const { hide, directOnly: direct } = (req.body ?? {}) as Record<string, unknown>;
    const privacy = hide !== undefined;
    const enable = privacy ? hide : direct;
    if (typeof enable !== 'boolean' || (privacy && direct !== undefined)) return reply.code(400).send({ error: 'bad request' });
    if (enable && (privacy ? directOnly(ctx) : hidesIps(ctx)))
      return reply.code(409).send({ error: privacy ? 'Turn off Direct only first.' : 'Hide IP addresses requires the relay.' });
    if (enable !== (privacy ? hidesIps(ctx) : directOnly(ctx))) {
      ctx.db.setSetting(privacy ? HIDE_IPS : DIRECT_ONLY, enable ? 'on' : 'off');
      ctx.history.by(req, privacy ? (enable ? 'Hid IP addresses' : 'Stopped hiding IP addresses') : (enable ? 'Set video to Direct only' : 'Set video to Auto'));
      ctx.reported.clear();
      ctx.direct.sweep({ station: () => true, view: () => false });   // open views reconnect the new way
    }
    return { ok: true };
  });

  app.post('/api/settings/forget', { preHandler: api }, async (req, reply) => {
    const days = (req.body as any)?.days;
    if (!FORGET.includes(days)) return reply.code(400).send({ error: 'bad request' });
    ctx.history.setForget(days);
    ctx.history.by(req, days ? `Set removed players to be deleted after ${days} days` : 'Set removed players to be kept');
    return { ok: true };
  });

  app.post('/api/settings/vpn', { preHandler: api }, async (req, reply) => {
    const block = (req.body as any)?.block;
    if (typeof block !== 'boolean') return reply.code(400).send({ error: 'bad request' });
    ctx.vpn.setBlock(block);
    ctx.history.by(req, `${block ? 'Blocked' : 'Allowed'} VPNs for everyone`);
    return { ok: true };
  });

  // ---- server ----
  app.post('/api/server', { preHandler: api }, async (req, reply) => {
    const action = (req.body as any)?.action as Action;
    if (!ACTIONS.includes(action)) return reply.code(400).send({ error: 'bad request' });
    if (!ctx.ops.ask(action)) return reply.code(503).send({ error: 'The updater isn’t set up on this server yet.' });
    ctx.history.by(req, { update: 'Started an update', restart: 'Restarted the server', logs: 'Looked at the server logs', 'auto-on': 'Turned automatic updates on', 'auto-off': 'Turned automatic updates off' }[action]);
    return { ok: true };
  });
  app.get('/api/server/logs', { preHandler: api }, async (_req, reply) => reply.header('Cache-Control', 'no-store').send(ctx.ops.logs()));

  /** For the updater, which asks from inside the container: is this a bad moment to restart? */
  app.get('/healthz', async (req, reply) => {
    if (!/^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.ip)) return reply.code(404).type('text/plain').send('Not found');
    const now = Date.now();
    const soon = ctx.db.stations().some(s => { const m = ctx.isec.match(s.match); return m && (m.status === 'live' || (m.status === 'upcoming' && Math.abs(Date.parse(m.start) - now) < 3600_000)); });
    return reply.type('text/plain').send(liveCount(ctx) || soon ? 'busy' : 'free');
  });

  // ---- admins ----
  app.post('/api/admins', { preHandler: api }, async (req, reply) => {
    const username = (req.body as any)?.username;
    if (typeof username !== 'string' || !NAME.test(username)) return reply.code(400).send({ error: 'Use 2 to 32 letters, digits, dots, dashes or underscores.' });
    if (ctx.db.adminByUsername(username)) return reply.code(409).send({ error: 'That username is taken.' });
    const wrong = code(req);
    if (wrong) return reply.code(403).send({ error: wrong });
    const { token, hash } = newToken();
    ctx.db.createInvite({ tokenHash: hash, username, totpEnc: ctx.box.seal(newTotpSecret()), invitedBy: me(req).username, expiresAt: Date.now() + INVITE_MS });
    ctx.history.by(req, `Invited the admin ${username}`);
    return reply.code(201).header('Cache-Control', 'no-store').send({ link: `${ctx.cfg.publicOrigin}/join/#${token}` });
  });
  app.post<{ Params: { name: string } }>('/api/invites/:name/cancel', { preHandler: api }, async (req, reply) => {
    if (!ctx.db.cancelInvite(req.params.name)) return reply.code(404).send({ error: 'This invite is already gone.' });
    ctx.history.by(req, `Cancelled the invite for ${req.params.name}`);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/admins/:id/remove', { preHandler: api }, async (req, reply) => {
    if (req.params.id === me(req).id) return reply.code(400).send({ error: 'You can’t remove yourself. Ask another admin.' });
    const wrong = code(req);
    if (wrong) return reply.code(403).send({ error: wrong });
    const name = ctx.db.adminById(req.params.id)?.username;
    if (!ctx.db.deleteAdmin(req.params.id)) return reply.code(404).send({ error: 'This admin is already gone.' });
    ctx.history.by(req, `Removed the admin ${name}`);
    return { ok: true };
  });

  /** For an admin who lost their authenticator or forgot the password. Nothing changes until they use the link. */
  app.post<{ Params: { id: string } }>('/api/admins/:id/reset', { preHandler: api }, async (req, reply) => {
    const a = ctx.db.adminById(req.params.id);
    if (!a) return reply.code(404).send({ error: 'This admin is already gone.' });
    const wrong = code(req);
    if (wrong) return reply.code(403).send({ error: wrong });
    const { token, hash } = newToken();
    ctx.db.createInvite({ tokenHash: hash, username: a.username, totpEnc: ctx.box.seal(newTotpSecret()), invitedBy: me(req).username, expiresAt: Date.now() + INVITE_MS, admin: a.id });
    ctx.history.by(req, `Made a link to reset the sign-in of ${a.username}`);
    return reply.code(201).header('Cache-Control', 'no-store').send({ link: `${ctx.cfg.publicOrigin}/join/#${token}` });
  });
  app.post('/api/me/password', { preHandler: api }, async (req, reply) => {
    const { password, next } = (req.body ?? {}) as Record<string, unknown>, a = me(req);
    if (!good(next)) return reply.code(400).send({ error: SHORT });
    if (!ctx.limit.code.hit(a.id)) return reply.code(429).send({ error: LATER });
    let right: boolean, hash = '';
    // The password first, so that a wrong one doesn't use up the code.
    try { right = await ctx.loginKnown.run(() => verifyPassword(typeof password === 'string' ? password.slice(0, 256) : '', a.pwHash)); } catch { return reply.code(503).send({ error: BUSY }); }
    const current = () => stillSignedIn(ctx, req) && me(req)?.pwHash === a.pwHash;
    if (!current()) return reply.code(401).send({ error: 'unauthorized' });
    if (!right) return reply.code(403).send({ error: 'That isn’t your current password.' });
    const wrong = code(req);
    if (wrong) return reply.code(403).send({ error: wrong });
    try { hash = await ctx.loginKnown.run(() => hashPassword(next)); } catch { return reply.code(503).send({ error: BUSY }); }
    const saved = ctx.db.tx(() => {
      if (!current()) return false;
      ctx.db.setPassword(a.id, hash, (req as any).session.idHash);
      ctx.history.by(req, 'Changed their password');
      return true;
    });
    if (!saved) return reply.code(401).send({ error: 'unauthorized' });
    return { ok: true };
  });

  // ---- accepting an invite, or a link that resets a sign-in ----
  app.get('/join/', async (_req, reply) => reply.header('Cache-Control', 'no-store').type('text/html').send(joinPage().v));
  const gone = 'This invite has been used or has expired. Ask for a new one.';
  const invited = (req: FastifyRequest) => { const t = (req.body as any)?.token; return isToken(t) ? ctx.db.invite(hashToken(t)) : undefined; };
  app.post('/api/join/open', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!ctx.limit.join.hit(ipKey(req.ip))) return reply.code(429).send({ error: 'Too many tries. Wait a minute.' });
    const i = invited(req), secret = i && ctx.box.open(i.totpEnc);
    return i && secret ? { username: i.username, again: !!i.admin, secret, qr: qrSvg(otpauth(i.username, secret)) } : reply.code(404).send({ error: gone });
  });
  app.post('/api/join', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!ctx.limit.join.hit(ipKey(req.ip))) return reply.code(429).send({ error: 'Too many tries. Wait a minute.' });
    const b = req.body as any, i = invited(req), secret = i && ctx.box.open(i.totpEnc);
    if (!i || !secret) return reply.code(404).send({ error: gone });
    if (!good(b.password)) return reply.code(400).send({ error: SHORT });
    let step: number | undefined;
    if (!verifyTotp(secret, b.code, Date.now(), { get: () => undefined, set: (_who, s) => { step = s; } }, '')) return reply.code(400).send({ error: 'That code didn’t work. Check that you scanned this QR code, then use the newest code.' });
    let hash: string;
    try { hash = await ctx.login.run(() => hashPassword(b.password)); } catch { return reply.code(503).send({ error: BUSY }); }
    const joined = ctx.db.tx(() => {
      if ((!i.admin && ctx.db.adminByUsername(i.username)) || !ctx.db.takeInvite(hashToken(b.token))) return false;
      if (i.admin) return ctx.db.setSignIn(i.admin, hash, sealTotp(ctx.box, secret), step!);
      ctx.db.setTotpStep(ctx.db.createAdmin(i.username, hash, sealTotp(ctx.box, secret)).id, step!);   // this code can't be used again to sign in
      return true;
    });
    if (joined) ctx.history.add(i.username, i.admin ? 'Reset their sign-in' : `Joined, invited by ${i.invitedBy}`);
    return joined ? { ok: true } : reply.code(404).send({ error: gone });
  });
}
export const liveCount = (ctx: Ctx) => ctx.db.listPlayers().filter(p => ctx.direct.online(p.stream)?.player === p.id).length;
