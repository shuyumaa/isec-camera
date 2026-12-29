import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.js';
import { STEAM_ID } from '../observer.js';
import { nickname } from './lineup.js';
import { disconnected } from './direct.js';
import { bearer, isStreamId } from '../tokens.js';

export function observerRoutes(ctx: Ctx) {
  /** Who a player is for good: on ISEC, or here. A seat gets a new player for every match. */
  const who = (p: { id: string; ref: string | null }) => p.ref ?? p.id;
  const viewer = (req: FastifyRequest) => { const hash = bearer(req); return hash && ctx.db.viewerOf(hash) || undefined; };
  const players = (scope: string | null) => ctx.db.lineup(scope).map(p => ({ stream: p.stream, name: nickname(p), who: who(p), live: ctx.direct.online(p.stream)?.player === p.id }));

  return async (app: FastifyInstance) => {
    // The game says what it likes about its content type.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => { try { done(null, JSON.parse(body as string)); } catch { done(null, {}); } });
    app.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); });

    // From CS2. The one POST without an Origin, because it isn't a browser: the key in the body is all that counts.
    app.post('/api/observer', { bodyLimit: 64 * 1024 }, async (req, reply) => {
      const b = req.body as any, id = ctx.observer.owner(b?.auth?.token);
      if (!ctx.limit.observer.hit(id, req.ip)) return reply.code(429).send();
      if (!id) return reply.code(403).send();
      ctx.observer.report(id, b);
      return reply.code(200).send();
    });

    /** Who is watched now. With `was`, once that is somebody else, and with `round` too, once a round starts or ends. */
    app.get('/api/observer', async (req, reply) => {
      const v = viewer(req), { was, round } = req.query as Record<string, unknown>;
      if (!ctx.limit.observer.hit(v?.id, req.ip)) return reply.code(429).header('Retry-After', '2').send();
      if (!v) return reply.code(403).send();
      const look = () => ctx.observer.look(v.id, players(v.scope));
      const now = look();
      if (typeof was !== 'string' || was !== (now.stream ?? '') || (round !== undefined && round !== String(now.round ?? false))) return now;
      if (!await ctx.observer.wait(v.id, disconnected(reply))) return reply.code(503).header('Retry-After', '2').send();
      if (!ctx.db.viewerActive(v.id)) return reply.code(403).send();
      return look();
    });

    /** Aces and clutches, for the view that saves clips of them. With `after`, once there is a new one. */
    app.get('/api/observer/moments', async (req, reply) => {
      const v = viewer(req), { after: sent, rounds } = req.query as Record<string, unknown>, after = sent && Number.isSafeInteger(Number(sent)) ? Number(sent) : undefined;
      if (!ctx.limit.observer.hit(v?.id, req.ip)) return reply.code(429).header('Retry-After', '2').send();
      if (!v) return reply.code(403).send();
      const look = () => ctx.observer.moments(v.id, players(v.scope), after, rounds === '1');
      const now = look();
      if (after === undefined || now.moments.length) return now;
      if (!await ctx.observer.wait(v.id, disconnected(reply), 'clips')) return reply.code(503).header('Retry-After', '2').send();
      if (!ctx.db.viewerActive(v.id)) return reply.code(403).send();
      return look();
    });

    app.get('/api/observer/file', async (req, reply) => {
      const v = viewer(req);
      if (!v) return reply.code(403).send();
      return reply.type('text/plain; charset=utf-8').send(`"ISEC Camera"
{
  "uri" "${ctx.cfg.publicOrigin}/api/observer"
  "timeout" "5.0"
  "buffer" "0.0"
  "throttle" "0.1"
  "heartbeat" "10.0"
  "auth" { "token" "${ctx.observer.key(v.id)}" }
  "data" { "provider" "1" "player_id" "1" "map" "1" "round" "1" "allplayers_id" "1" "allplayers_state" "1" }
}
`);
    });

    /** The PD says who a name in the game is. */
    app.post('/api/observer/player', async (req, reply) => {
      const v = viewer(req), b = req.body as any;
      if (!v) return reply.code(403).send();
      const p = isStreamId(b?.stream) ? ctx.db.lineup(v.scope).find(x => x.stream === b.stream) : undefined;
      if (!p || typeof b.steamid !== 'string' || !STEAM_ID.test(b.steamid) || !ctx.observer.seen(v.id, b.steamid)) return reply.code(400).send({ error: 'bad request' });
      const assigned = who(p);
      if (ctx.db.steamPlayer(v.id, b.steamid) === assigned) return { ok: true };
      if (!ctx.limit.observerPlayer.hit(v.id, req.ip)) return reply.code(429).header('Retry-After', '60').send();
      ctx.db.setSteamPlayer(v.id, b.steamid, assigned);
      ctx.observer.changed(v.id);
      return { ok: true };
    });
  };
}
