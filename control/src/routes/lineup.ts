import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import type { Ctx } from '../app.js';
import { bearer, isStreamId, newToken } from '../tokens.js';
import { iceFor } from '../turn.js';
import { html } from '../html.js';
import { ICONS, pdPage, scripts } from '../views/pages.js';
import { endsIn } from '../stations.js';

/** Changes when the camera link is replaced or the seat gets another player: the live view then drops its connection. */
const version = (p: { id: string; rotatedAt: number }) => createHash('sha256').update(`${p.id}:${p.rotatedAt}`).digest('base64url').slice(0, 22);

/** The name to show on air: a seated player's is stored with the seat in front. */
export const nickname = (p: { name: string; seat: string | null }) => p.seat && p.name.startsWith(p.seat + ' ') ? p.name.slice(p.seat.length + 1) : p.name;

export function registerLineup(app: FastifyInstance, ctx: Ctx) {
  /** For the card that stands in for a missing picture. It goes on air, so only a photo that ISEC has confirmed, never an admin's own. */
  const photo = (p: { ref: string | null }) => { const x = p.ref ? ctx.isec.player(p.ref) : undefined; return x?.photo && !x.photoByTeam ? x.photo : null; };
  // Never expose camera links, player ids or other PD credentials to a viewer.
  app.get('/api/grid', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const hash = bearer(req), known = hash && ctx.db.viewerKnown(hash);
    if (!ctx.limit.grid.hit(known ? hash : undefined, req.ip)) return reply.code(429).header('Retry-After', '4').send();
    if (!hash || !known) return reply.code(403).send();
    const now = Date.now(), remaining = new Map(ctx.db.stations().map(s => [s.n, endsIn(s, now)]));
    return reply.send({ ...iceFor(ctx, hash), feeds: ctx.db.viewerLineup(hash).map(p => (
      { stream: p.stream, name: nickname(p), seat: p.seat, team: p.team, muted: p.muted, hidden: p.hidden, live: !p.hidden && ctx.direct.online(p.stream)?.player === p.id, version: version(p), endsIn: p.seat ? remaining.get(Number(p.seat[1])) ?? null : null, photo: photo(p) })) });
  });

  /** Mint a separate bearer for a player or team; URL selectors remain presentation state, never authority. */
  app.post('/api/grid/link', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const hash = bearer(req), streams = (req.body as Record<string, unknown> | null)?.streams;
    if (!hash || ctx.db.viewerScope(hash) === undefined) return reply.code(403).send();
    if (!ctx.limit.link.hit(hash)) return reply.code(429).header('Retry-After', '60').send();
    if (!Array.isArray(streams) || streams.length < 1 || streams.length > 6 || !streams.every(isStreamId) || new Set(streams).size !== streams.length)
      return reply.code(400).send({ error: 'bad request' });
    const issued = newToken(), derived = ctx.db.createDerivedViewer(hash, issued.hash, ctx.box.seal(issued.token), streams);
    if (!derived) return reply.code(400).send({ error: 'bad request' });
    const token = ctx.box.open(derived.tokenEnc);
    if (!token) return reply.code(500).send({ error: 'internal error' });
    return reply.code(201).send({ token });
  });

  app.get<{ Params: { stream: string } }>('/api/grid/:stream/photo', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Authorization');
    const hash = bearer(req), { stream } = req.params;
    const allowed = hash !== undefined && isStreamId(stream) && ctx.db.viewerAllows(hash, stream);
    if (!ctx.limit.photo.hit(allowed ? hash : undefined, req.ip)) return reply.code(429).header('Retry-After', '10').send();
    if (!allowed) return reply.code(403).send();
    const p = ctx.db.playerByStream(stream), v = p && photo(p);
    if (!p || !v) return reply.code(404).send();
    const body = await ctx.isec.image('photo/' + v);
    if (!ctx.db.viewerAllows(hash, stream)) return reply.code(403).send();
    if (!body || ctx.db.playerByStream(stream)?.id !== p.id || photo(p) !== v) return reply.code(404).send();
    if ((req.query as Record<string, unknown>).v === v) reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.type('image/webp').send(body);
  });

  app.get('/pd/', async (_req, reply) => reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').type('text/html').send(pdPage().v));

  app.get('/grid/', async (_req, reply) => reply.header('Cache-Control', 'no-store')
    .header('Referrer-Policy', 'no-referrer').type('text/html').send(html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Live view – ISEC Camera</title>
${ICONS}
<link rel="stylesheet" href="/static/grid.css">${scripts(['grid.js'])}</head>
<body><main></main><p id="notice" role="status">Loading cameras…</p></body></html>`.v));
}
