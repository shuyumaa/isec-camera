import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.js';
import { DirectError } from '../direct.js';
import { DELIVERIES } from '../db.js';
import { hashToken, isToken, isStreamId } from '../tokens.js';
import { ipKey } from '../ratelimit.js';

const ID = /^[\w-]{1,64}$/;
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const isSdp = (v: unknown): v is string => typeof v === 'string' && v.startsWith('v=0');
const BODY = 32 * 1024;

/** Aborts when the connection closes, so nothing waits for a client that has gone. */
function disconnected(reply: FastifyReply): AbortSignal {
  const gone = new AbortController();
  reply.raw.once('close', () => gone.abort());
  return gone.signal;
}
const bearer = (req: FastifyRequest) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];

/** Signalling for direct views: viewers make a WHEP-shaped request, the player page answers it through a long poll. */
export function directRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); });

    const player = (token: unknown) => isToken(token) ? ctx.db.playerByTokenHash(hashToken(token)) : undefined;
    const gone = (reply: FastifyReply) => reply.code(404).send({ error: 'This camera link is not valid. Ask the admin for a new one.' });
    const viewer = (req: FastifyRequest) => {
      const token = bearer(req), hash = isToken(token) ? hashToken(token) : undefined;
      return { hash, known: hash !== undefined && ctx.db.viewerScope(hash) !== undefined };
    };
    /** Per PD token and stream first, so a token looping on one stream does not use up its allowance for the others. */
    const within = (which: 'offer' | 'end', req: FastifyRequest, stream: string) => {
      const { hash, known } = viewer(req);
      if (known && isStreamId(stream) && ctx.db.viewerAllows(hash!, stream) && !ctx.limit[`${which}Stream`].hit(hash + ':' + stream)) return false;
      return ctx.limit[which].hit(known ? hash! : ipKey(req.ip));
    };
    const slow = (reply: FastifyReply) => reply.code(429).header('Retry-After', '2').send({ error: 'slow down' });
    /** A player who is over a limit is still there. */
    const limited = (reply: FastifyReply, p: { id: string; stream: string } | undefined) => {
      if (p) ctx.direct.touch(p.stream, p.id);
      return slow(reply);
    };

    app.post('/api/player/direct', async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const p = player(b.token);
      if (!ctx.limit.poll.hit(p?.id ?? ipKey(req.ip))) return limited(reply, p);
      if (!p) return gone(reply);
      const { tab, start, have, stop, delivery } = b;
      const bad = () => reply.code(400).send({ error: 'bad request' });
      if (!isId(tab) || (stop !== undefined && typeof stop !== 'boolean')) return bad();
      if (stop) {
        ctx.direct.leave(p.stream, tab);
        return reply.send({ delivery: ctx.db.delivery(), offers: [], keep: [] });
      }
      if (typeof start !== 'boolean' || !DELIVERIES.includes(delivery as never) || !Array.isArray(have) || have.length > 16 || !have.every(isId)) return bad();
      const state = await ctx.direct.poll({ stream: p.stream, player: p.id, tab, start, have, changed: () => ctx.db.delivery() !== delivery, signal: disconnected(reply) });
      // Not a list of permitted views: the page keeps them for its grace period and asks again after a restart.
      if (state === 'closed') return reply.code(503).send({ error: 'restarting' });
      // The link may have been revoked or replaced while the poll was held.
      if (player(b.token)?.id !== p.id) return gone(reply);
      if (state === 'replaced') return reply.code(409).send({ error: 'This link went live on another device.' });
      return reply.send({ delivery: ctx.db.delivery(), ...state });
    });

    app.post('/api/player/direct/answer', { bodyLimit: BODY }, async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const p = player(b.token);
      if (!ctx.limit.answer.hit(p?.id ?? ipKey(req.ip))) return limited(reply, p);
      if (!p) return gone(reply);
      const sdp = b.refuse === true ? null : b.sdp;
      if (!isId(b.id) || (sdp !== null && !isSdp(sdp))) return reply.code(400).send({ error: 'bad request' });
      return reply.code(ctx.direct.answer(p.stream, p.id, b.id, sdp) ? 204 : 404).send();
    });

    app.delete<{ Params: { stream: string; id: string } }>('/api/direct/:stream/:id', async (req, reply) => {
      const { hash } = viewer(req), { stream, id } = req.params;
      if (!within('end', req, stream)) return slow(reply);
      if (!hash) return reply.code(403).send();
      return reply.code(ctx.direct.end(id, hash, stream) ? 204 : 404).send();
    });

    // Its own scope: this route takes SDP and nothing else.
    await app.register(async sdpOnly => {
      sdpOnly.removeAllContentTypeParsers();
      sdpOnly.addContentTypeParser('application/sdp', { parseAs: 'string' }, (_req, body, done) => done(null, body));

      sdpOnly.post<{ Params: { stream: string } }>('/api/direct/:stream', { bodyLimit: BODY }, async (req, reply) => {
        const { hash, known } = viewer(req), { stream } = req.params;
        if (!within('offer', req, stream)) return slow(reply);
        const allowed = () => isStreamId(stream) && ctx.db.viewerAllows(hash!, stream);
        if (!known || !allowed()) return reply.code(403).send();
        if (ctx.db.delivery() === 'server') return reply.code(404).send();
        if (!isSdp(req.body)) return reply.code(400).send({ error: 'bad request' });
        const signal = disconnected(reply);
        try {
          const { id, sdp } = await ctx.direct.offer(stream, hash!, req.body, signal);
          // Access or delivery may have changed, or the viewer left, while the player was answering.
          const status = !allowed() ? 403 : ctx.db.delivery() === 'server' || signal.aborted ? 404 : 201;
          if (status !== 201) { ctx.direct.end(id, hash!); return reply.code(status).send(); }
          return reply.code(201).header('Location', `/api/direct/${stream}/${id}`).type('application/sdp').send(sdp);
        } catch (e) {
          if (e instanceof DirectError) return reply.code(e.code).send();
          throw e;
        }
      });
    });
  };
}
