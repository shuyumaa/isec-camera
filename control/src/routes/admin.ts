import type { FastifyInstance } from 'fastify';
import { dropStream, type Ctx } from '../app.js';
import { requireAdmin } from './auth.js';
import { newToken, isStreamId } from '../tokens.js';
import { dashboardPage } from '../views/pages.js';
import { qrSvg } from '../qr.js';
import { endsIn, matchInfo } from '../stations.js';

const UUID = /^[0-9a-f-]{36}$/;
export const cleanName = (v: unknown, max = 48): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim();
  return s.length >= 1 && s.length <= max ? s : null;
};

export function registerAdmin(app: FastifyInstance, ctx: Ctx) {
  const page = requireAdmin(ctx, 'page'), api = requireAdmin(ctx, 'api');
  const noStore = { 'Cache-Control': 'no-store' };

  app.get('/', { preHandler: page }, async (req, reply) =>
    reply.headers(noStore).type('text/html').send(dashboardPage({ csrf: (req as any).session.csrf, user: ctx.db.adminById((req as any).session.adminId)?.username ?? '' }).v));

  app.get('/api/status', { preHandler: api }, async (_req, reply) => {
    const now = Date.now();
    const players = ctx.db.listPlayers().map(row => {
      const p = { ...row, check: ctx.faces.summary(row), photo: ctx.faces.photo(row), photoAt: ctx.db.photoAt(row.id) ?? 0 };
      const station = ctx.direct.online(p.stream, now), rep = ctx.reported.get(p.stream);
      if (station?.player !== p.id) return { ...p, live: null };
      const sent = rep && now - rep.at < 10_000 && rep.at >= station.since ? rep : undefined;
      return { ...p, live: { since: station.since, views: station.views, kbps: sent?.kbps ?? 0,
        ...(sent ? { width: sent.width, height: sent.height, fps: sent.fps } : {}) } };
    });
    return reply.headers(noStore).send({ players, viewers: ctx.db.listViewers(), checks: ctx.faces.pending(), face: ctx.faces.mode(),
      stations: ctx.db.stations().map(s => ({ n: s.n, endsIn: endsIn(s, now), keep: s.keep, match: matchInfo(ctx, ctx.isec.match(s.match)) })), origin: ctx.cfg.publicOrigin, now });
  });

  // Everyone on ISEC, for adding one of them without a match. `photo`: face recognition can use it.
  app.get('/api/roster', { preHandler: api }, async (_req, reply) => reply.headers(noStore).send({
    players: ctx.isec.feed.teams.flatMap(t => t.players.map(p => ({ ref: p.slug, nickname: p.nickname, team: t.name, photo: !!p.photo && !p.photoByTeam }))) }));

  app.post('/api/players', { preHandler: api }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>, ref = b.ref === undefined ? null : String(b.ref);
    const known = ref === null ? undefined : ctx.isec.player(ref);
    if (ref !== null && !known) return reply.code(400).send({ error: 'This player is no longer on ISEC.' });
    const name = cleanName(known?.nickname ?? b.name);
    if (!name) return reply.code(400).send({ error: 'Enter a name between 1 and 48 characters.' });
    const { token, hash } = newToken();
    const p = ctx.db.createPlayer(name, hash, ctx.box.seal(token), { ref, team: ref && (ctx.isec.teamOf(ref)?.name.slice(0, 48) ?? null) });
    const link = `${ctx.cfg.publicOrigin}/p/#${token}`;
    return reply.code(201).headers(noStore).send({ player: p, link, qr: qrSvg(link) });
  });

  app.post<{ Params: { id: string } }>('/api/players/:id/rotate', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not found' });
    const p = ctx.db.playerById(req.params.id);
    if (!p) return reply.code(404).send({ error: 'not found' });
    const { token, hash } = newToken();
    ctx.db.rotatePlayerToken(p.id, hash, ctx.box.seal(token));
    dropStream(ctx, p.stream);   // ends whatever used the old link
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
    dropStream(ctx, p.stream);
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
    return reply.code(201).headers(noStore).send({ viewer: v, token });
  });

  app.get<{ Params: { id: string } }>('/api/viewers/:id/token', { preHandler: api }, async (req, reply) => {
    const enc = UUID.test(req.params.id) ? ctx.db.viewerTokenEnc(req.params.id) : undefined;
    const token = enc ? ctx.box.open(enc) : null;
    if (!token) return reply.code(404).send({ error: 'not found' });
    return reply.headers(noStore).send({ token });
  });

  app.post<{ Params: { id: string } }>('/api/viewers/:id/revoke', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id) || !ctx.db.revokeViewer(req.params.id)) return reply.code(404).send({ error: 'not found' });
    return reply.send({ ok: true });
  });
}
