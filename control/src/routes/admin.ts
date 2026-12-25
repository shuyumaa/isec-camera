import type { FastifyInstance } from 'fastify';
import type { Ctx, LiveInfo } from '../app.js';
import { requireAdmin } from './auth.js';
import { serverFresh } from '../live.js';
import { newToken, isStreamId } from '../tokens.js';
import { DELIVERIES, type Delivery, type Player } from '../db.js';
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
    const delivery = ctx.db.delivery(), now = Date.now();
    // A camera with no server feed can still be on air: its page is polling for direct viewers.
    const direct = (p: Player): LiveInfo | null => {
      const station = delivery === 'server' ? undefined : ctx.direct.online(p.stream, now);
      if (station?.player !== p.id) return null;
      const rep = ctx.reported.get(p.stream);
      const sent = rep && now - rep.at < 10_000 && rep.at >= station.since ? rep : undefined;
      return { since: station.since, bytesReceived: 0, bitrateKbps: sent?.kbps ?? 0, codec: '', packaging: false, direct: true,
        ...(sent ? { width: sent.width, height: sent.height, fps: sent.fps } : {}) };
    };
    // In direct mode there is no server feed, so what MediaMTX last reported must not stand in for one.
    const stale = delivery === 'direct' && !serverFresh(ctx, now);
    const players = ctx.db.listPlayers().map(p => ({ ...p, live: (stale ? null : ctx.live.get(p.stream)) ?? direct(p) }));
    return reply.headers(noStore).send({ delivery, players, viewers: ctx.db.listViewers(), origin: ctx.cfg.publicOrigin, now: Date.now(), lastPoll: ctx.lastPoll });
  });

  app.post('/api/delivery', { preHandler: api }, async (req, reply) => {
    const delivery = (req.body as any)?.delivery as Delivery;
    if (!DELIVERIES.includes(delivery)) return reply.code(400).send({ error: 'Choose a delivery mode.' });
    ctx.db.setDelivery(delivery);
    ctx.direct.wake();   // live player pages hear about it at once
    return reply.headers(noStore).send({ delivery });
  });

  app.post('/api/players', { preHandler: api }, async (req, reply) => {
    const name = cleanName((req.body as any)?.name);
    if (!name) return reply.code(400).send({ error: 'Enter a name between 1 and 48 characters.' });
    const { token, hash } = newToken();
    const p = ctx.db.createPlayer(name, hash, ctx.box.seal(token));
    const link = `${ctx.cfg.publicOrigin}/p/#${token}`;
    return reply.code(201).headers(noStore).send({ player: p, link, qr: qrSvg(link) });
  });

  app.post<{ Params: { id: string } }>('/api/players/:id/rotate', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not found' });
    const p = ctx.db.playerById(req.params.id);
    if (!p) return reply.code(404).send({ error: 'not found' });
    const { token, hash } = newToken();
    ctx.db.rotatePlayerToken(p.id, hash, ctx.box.seal(token));
    ctx.reported.delete(p.stream);
    await ctx.onRevoke(p.stream);   // kick the session that used the old token
    const link = `${ctx.cfg.publicOrigin}/p/#${token}`;
    return reply.headers(noStore).send({ link, qr: qrSvg(link), player: ctx.db.playerById(p.id) });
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
    if (!name) return reply.code(400).send({ error: 'Enter a name between 1 and 48 characters.' });
    let stream: string | null = null;
    if (b.stream != null) {
      const station = typeof b.stream === 'string' && /^M[1-9]$/.test(b.stream) && ctx.db.lineup(b.stream).length > 0;
      if (!station && (!isStreamId(b.stream) || !ctx.db.playerStreamActive(b.stream))) return reply.code(400).send({ error: 'Choose an active player.' });
      stream = b.stream;
    }
    const hours = b.hours === undefined ? 0 : b.hours;
    if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 30) return reply.code(400).send({ error: 'Choose an expiry of up to 30 days.' });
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
