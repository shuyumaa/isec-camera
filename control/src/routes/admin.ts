import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.js';
import { requireAdmin } from './auth.js';
import { newToken } from '../tokens.js';
import { dashboardPage } from '../views/pages.js';
import { qrSvg } from '../qr.js';

const UUID = /^[0-9a-f-]{36}$/;
export const cleanName = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim();
  return s.length >= 1 && s.length <= 48 ? s : null;
};

export function registerAdmin(app: FastifyInstance, ctx: Ctx) {
  const page = requireAdmin(ctx, 'page'), api = requireAdmin(ctx, 'api');
  const noStore = { 'Cache-Control': 'no-store' };

  app.get('/', { preHandler: page }, async (req, reply) =>
    reply.headers(noStore).type('text/html').send(dashboardPage({ csrf: (req as any).session.csrf, user: ctx.db.adminById((req as any).session.adminId)?.username ?? '' }).v));

  app.get('/api/status', { preHandler: api }, async (_req, reply) => {
    const players = ctx.db.listPlayers().map(p => ({ ...p, live: ctx.live.get(p.stream) ?? null }));
    return reply.headers(noStore).send({ players, viewers: ctx.db.listViewers(), origin: ctx.cfg.publicOrigin });
  });

  app.post('/api/players', { preHandler: api }, async (req, reply) => {
    const name = cleanName((req.body as any)?.name);
    if (!name) return reply.code(400).send({ error: 'name must be 1–48 characters' });
    const { token, hash } = newToken();
    const p = ctx.db.createPlayer(name, hash, ctx.box.seal(token));
    return reply.code(201).headers(noStore).send({ player: p, link: `${ctx.cfg.publicOrigin}/p/#${token}` });
  });

  app.post<{ Params: { id: string } }>('/api/players/:id/rotate', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not found' });
    const p = ctx.db.playerById(req.params.id);
    if (!p) return reply.code(404).send({ error: 'not found' });
    const { token, hash } = newToken();
    ctx.db.rotatePlayerToken(p.id, hash);
    ctx.db.setPlayerTokenEnc(p.id, ctx.box.seal(token)); // the admin board and ISEC can show the new link
    await ctx.onRevoke(p.stream);   // kick the session that used the old token
    return reply.headers(noStore).send({ link: `${ctx.cfg.publicOrigin}/p/#${token}` });
  });

  // The player's current link and QR code (token stored sealed with DATA_KEY, like PD tokens).
  app.get<{ Params: { id: string } }>('/api/players/:id/link', { preHandler: api }, async (req, reply) => {
    const enc = UUID.test(req.params.id) ? ctx.db.playerTokenEnc(req.params.id) : undefined;
    const token = enc ? ctx.box.open(enc) : null;
    if (!token) return reply.code(404).send({ error: 'not found' });
    const link = `${ctx.cfg.publicOrigin}/p/#${token}`;
    return reply.headers(noStore).send({ link, qr: qrSvg(link) });
  });

  app.post<{ Params: { id: string } }>('/api/players/:id/revoke', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not found' });
    const p = ctx.db.revokePlayer(req.params.id);
    if (!p) return reply.code(404).send({ error: 'not found' });
    await ctx.onRevoke(p.stream);
    return reply.send({ ok: true });
  });

  app.post('/api/viewers', { preHandler: api }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    const name = cleanName(b.name);
    if (!name) return reply.code(400).send({ error: 'name must be 1–48 characters' });
    let stream: string | null = null;
    if (b.stream) { const p = ctx.db.listPlayers().find(x => x.stream === b.stream); if (!p) return reply.code(400).send({ error: 'unknown player' }); stream = p.stream; }
    const hours = Number(b.hours ?? 0);
    if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 30) return reply.code(400).send({ error: 'hours must be 0–720' });
    const { token, hash } = newToken();
    const v = ctx.db.createViewer(name, hash, stream, hours ? Date.now() + hours * 3600_000 : null, ctx.box.seal(token));
    return reply.code(201).headers(noStore).send({ viewer: v, token, base: `${ctx.cfg.publicOrigin}/hls/${token}/` });
  });

  app.get<{ Params: { id: string } }>('/api/viewers/:id/token', { preHandler: api }, async (req, reply) => {
    const enc = UUID.test(req.params.id) ? ctx.db.viewerTokenEnc(req.params.id) : undefined;
    const token = enc ? ctx.box.open(enc) : null;
    if (!token) return reply.code(404).send({ error: 'not found' });
    return reply.headers(noStore).send({ token, base: `${ctx.cfg.publicOrigin}/hls/${token}/` });
  });

  app.post<{ Params: { id: string } }>('/api/viewers/:id/revoke', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id) || !ctx.db.revokeViewer(req.params.id)) return reply.code(404).send({ error: 'not found' });
    return reply.send({ ok: true });
  });
}
