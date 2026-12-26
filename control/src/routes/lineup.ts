import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import type { Ctx } from '../app.js';
import { hashToken, isToken } from '../tokens.js';
import { iceFor } from '../turn.js';
import { html } from '../html.js';
import { ICONS, pdPage } from '../views/pages.js';
import { endsIn, stationOf } from '../stations.js';

/** Changes when the camera link is replaced or the seat gets another player: the live view then drops its connection. */
const version = (p: { id: string; rotatedAt: number }) => createHash('sha256').update(`${p.id}:${p.rotatedAt}`).digest('base64url').slice(0, 22);

/** The name to show on air: a seated player's is stored with the seat in front. */
export const nickname = (p: { name: string; seat: string | null }) => p.seat && p.name.startsWith(p.seat + ' ') ? p.name.slice(p.seat.length + 1) : p.name;

export function registerLineup(app: FastifyInstance, ctx: Ctx) {
  // Never expose camera links, player ids or other PD credentials to a viewer.
  app.get('/api/grid', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const hash = isToken(token) ? hashToken(token) : undefined, scope = hash && ctx.db.viewerScope(hash);
    if (!hash || scope === undefined) return reply.code(403).send();
    return reply.send({ ice: iceFor(ctx, hash), feeds: ctx.db.lineup(scope).map(p => (
      { stream: p.stream, name: nickname(p), seat: p.seat, team: p.team, muted: p.muted, hidden: p.hidden, live: !p.hidden && ctx.direct.online(p.stream)?.player === p.id, version: version(p), endsIn: endsIn(stationOf(ctx, p)) })) });
  });

  app.get('/pd/', async (_req, reply) => reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').type('text/html').send(pdPage().v));

  app.get('/grid/', async (_req, reply) => reply.header('Cache-Control', 'no-store')
    .header('Referrer-Policy', 'no-referrer').type('text/html').send(html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Live view – ISEC Camera</title>
${ICONS}
<link rel="stylesheet" href="/static/grid.css"><script type="module" src="/static/protect.js"></script><script type="module" src="/static/grid.js"></script></head>
<body><main></main><p id="notice" role="status">Loading cameras…</p></body></html>`.v));
}
