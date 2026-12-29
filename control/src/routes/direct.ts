import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.js';
import { DirectError, type Wish } from '../direct.js';
import { bearer, hashToken, isToken, isStreamId } from '../tokens.js';
import { hideAddresses, isCameraSdp } from '../sdp.js';
import { directOnly, hidesIps, iceFor } from '../turn.js';
import { vpnOn } from '../vpn.js';
import { endsIn, hasEnded, stationOf } from '../stations.js';

const ID = /^[\w-]{1,64}$/;
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
/** A view the page has, with the number of times it was agreed on again. */
const isHeld = (v: unknown) => typeof v === 'string' && /^[\w-]{1,64}(:\d{1,6})?$/.test(v);
const BODY = 32 * 1024;

function wishOf(q: unknown): Wish {
  const { route, small, instead } = q as Record<string, unknown>;
  return { ...(route === 'relay' || route === 'tcp' ? { route } : {}), ...(small === '1' ? { small: true } : {}), ...(isId(instead) ? { instead } : {}) };
}

/** Aborts when the connection closes, so nothing waits for a client that has gone. */
export function disconnected(reply: FastifyReply): AbortSignal {
  const gone = new AbortController();
  reply.raw.once('close', () => gone.abort());
  return gone.signal;
}

/** Signalling for direct views: viewers make a WHEP-shaped request, the player page answers it through a long poll. */
export function directRoutes(ctx: Ctx) {
  // Reject incompatible offers, including restarts from a page still holding an old policy.
  const blocked = (sdp: string, query: unknown = {}) => directOnly(ctx) && (
    !!wishOf(query).route || !/^a=candidate:/im.test(sdp) || sdp.split(/\r?\n/).some(line =>
      /^a=(?:remote-)?candidate/i.test(line) && (!/^a=candidate:\S+ \d+ (udp|tcp) \d+ \S+ \d+ typ (host|srflx|prflx)(?: |$)/i.test(line) || /\btyp\s+relay\b/i.test(line))));
  const shown = (sdp: string) => hidesIps(ctx) ? hideAddresses(sdp) : sdp;
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); });

    const player = (token: unknown) => isToken(token) ? ctx.db.playerByTokenHash(hashToken(token)) : undefined;
    const gone = (reply: FastifyReply) => reply.code(404).send({ error: 'This camera link no longer works. Ask an admin for a new one.' });
    const viewer = (req: FastifyRequest) => {
      const hash = bearer(req);
      return { hash, known: hash !== undefined && ctx.db.viewerScope(hash) !== undefined };
    };
    /** Per PD token and stream first, so a token looping on one stream does not use up its allowance for the others. */
    const within = (which: 'offer' | 'end', req: FastifyRequest, stream: string) => {
      const { hash, known } = viewer(req);
      if (known && isStreamId(stream) && ctx.db.viewerAllows(hash!, stream) && !ctx.limit[`${which}Stream`].hit(hash + ':' + stream)) return false;
      return ctx.limit[which].hit(known ? hash : undefined, req.ip);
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
      if (!ctx.limit.poll.hit(p?.id, req.ip)) return limited(reply, p);
      if (!p) return gone(reply);
      const { tab, start, have, stop } = b;
      const bad = () => reply.code(400).send({ error: 'bad request' });
      if (!isId(tab) || (stop !== undefined && typeof stop !== 'boolean')) return bad();
      if (stop) {
        ctx.direct.leave(p.stream, tab);
        return reply.send({ offers: [], keep: [] });
      }
      const over = () => hasEnded(stationOf(ctx, p));
      // A phone that changes network stays on air. Going live on the new one takes a new check.
      const onAir = start === false && ctx.direct.holds(p.stream, tab);
      const mayShow = () => ctx.faces.allowed(p, isToken(b.device) ? hashToken(b.device) : undefined, onAir ? null : req.ip);
      const ended = () => reply.code(410).send({ error: 'The match is over.' });
      const unchecked = () => reply.code(403).send({ error: 'Finish the setup first.' });
      if (typeof start !== 'boolean' || !Array.isArray(have) || have.length > 16 || !have.every(isHeld)) return bad();
      if (over()) return ended();
      const vpn = ctx.vpn.on(p, req.ip, b.zone);
      if (vpn) { ctx.direct.leave(p.stream, tab); return vpnOn(reply, vpn); }
      if (!mayShow()) return unchecked();
      // An id nobody knows makes the server answer at once, here with a change of the mic that the page has missed.
      const missed = typeof b.muted === 'boolean' && b.muted !== p.muted ? ['mic'] : [];
      const state = await ctx.direct.poll({ stream: p.stream, player: p.id, tab, start, have: [...have, ...missed], renews: b.renews === true, signal: disconnected(reply) });
      // Not a list of permitted views: the page keeps them for its grace period and asks again after a restart.
      if (state === 'closed') return reply.code(503).send({ error: 'restarting' });
      // The link may have been revoked or replaced while the poll was held.
      const still = player(b.token);
      if (still?.id !== p.id) return gone(reply);
      if (over()) return ended();
      if (!mayShow()) { ctx.direct.leave(p.stream, tab); return unchecked(); }
      if (state === 'replaced') return reply.code(409).send({ error: 'This link went live somewhere else.' });
      return reply.send({ ...state, muted: still.muted, ...iceFor(ctx, p.id), endsIn: endsIn(stationOf(ctx, p)) });
    });

    app.post('/api/player/direct/answer', { bodyLimit: BODY }, async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const p = player(b.token);
      if (!ctx.limit.answer.hit(p?.id, req.ip)) return limited(reply, p);
      if (!p) return gone(reply);
      const sdp = b.refuse === true ? null : b.sdp;
      const rev = b.rev ?? 0;
      if (!isId(b.id) || typeof rev !== 'number' || (sdp !== null && !isCameraSdp(sdp))) return reply.code(400).send({ error: 'bad request' });
      if (sdp && blocked(sdp)) return reply.code(422).send();
      return reply.code(ctx.direct.answer(p.stream, p.id, b.id, sdp && shown(sdp), rev) ? 204 : 404).send();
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
        if (ctx.db.isHidden(stream)) return reply.code(404).send();
        if (!isCameraSdp(req.body)) return reply.code(400).send({ error: 'bad request' });
        if (blocked(req.body, req.query)) return reply.code(422).send();
        const signal = disconnected(reply);
        try {
          const { id, sdp } = await ctx.direct.offer(stream, hash!, shown(req.body), signal, wishOf(req.query));
          // Access may have ended, or the viewer left, while the player was answering.
          const status = !allowed() ? 403 : signal.aborted || ctx.db.isHidden(stream) ? 404 : 201;
          if (status !== 201) { ctx.direct.end(id, hash!); return reply.code(status).send(); }
          return reply.code(201).header('Location', `/api/direct/${stream}/${id}`).type('application/sdp').send(sdp);
        } catch (e) {
          if (e instanceof DirectError) return reply.code(e.code).send();
          throw e;
        }
      });

      // The same view by another way, or in another size.
      sdpOnly.patch<{ Params: { stream: string; id: string } }>('/api/direct/:stream/:id', { bodyLimit: BODY }, async (req, reply) => {
        const { hash, known } = viewer(req), { stream, id } = req.params;
        if (!within('offer', req, stream)) return slow(reply);
        const allowed = () => isStreamId(stream) && ctx.db.viewerAllows(hash!, stream);
        if (!known || !allowed()) return reply.code(403).send();
        if (!isId(id) || !isCameraSdp(req.body)) return reply.code(400).send({ error: 'bad request' });
        if (blocked(req.body, req.query)) return reply.code(422).send();
        try {
          const wish = wishOf(req.query), before = ctx.direct.small(stream, id);
          const { sdp } = await ctx.direct.renew(stream, id, hash!, shown(req.body), wish, disconnected(reply));
          if (before === !!wish.small) ctx.reports.repaired(stream);   // not just another size
          return allowed() ? reply.type('application/sdp').send(sdp) : reply.code(403).send();
        } catch (e) {
          if (e instanceof DirectError) return reply.code(e.code).send();
          throw e;
        }
      });
    });
  };
}
