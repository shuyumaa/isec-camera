import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.js';
import { serverFresh } from '../live.js';
import { hashToken, isToken } from '../tokens.js';
import { html } from '../html.js';

export function registerLineup(app: FastifyInstance, ctx: Ctx) {
  // Use one authorization query for both representations. Never expose ingest links,
  // player IDs or other PD credentials to a viewer.
  function feeds(token: string) {
    if (!isToken(token)) return;
    const scope = ctx.db.viewerScope(hashToken(token));
    if (scope === undefined) return;
    return ctx.db.lineup(scope);
  }

  app.get<{ Params: { token: string } }>('/lineup/:token/index.m3u', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('Referrer-Policy', 'no-referrer');
    const { token } = req.params;
    const players = feeds(token);
    if (!players) return reply.code(403).send();
    // Extended M3U channel list. Offline inputs stay in position across reconnects.
    const lines = ['#EXTM3U'];
    for (const p of players) {
      lines.push(`#EXTINF:-1,${p.name.replace(/[\r\n\u2028\u2029]/g, ' ')}`,
        `${ctx.cfg.publicOrigin}/hls/${token}/${p.stream}/index.m3u8`);
    }
    return reply.header('Content-Disposition', 'attachment; filename="lineup.m3u"')
      .type('audio/x-mpegurl; charset=utf-8').send(lines.join('\n') + '\n');
  });

  app.get('/api/grid', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const players = feeds(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
    if (!players) return reply.code(403).send();
    const delivery = ctx.db.delivery();
    const fresh = serverFresh(ctx);
    return reply.send({ delivery, stun: ctx.cfg.stun, feeds: players.map(p => {
      const live = fresh ? ctx.live.get(p.stream) : undefined;
      // Ways to watch, best first.
      const paths = [
        delivery !== 'server' && ctx.direct.online(p.stream) && 'direct',
        delivery !== 'direct' && live && 'relay',
        delivery !== 'direct' && live?.packaging && 'hls',
      ].filter(Boolean);
      return { ...p, paths };
    }) });
  });

  app.get('/grid/', async (_req, reply) => reply.header('Cache-Control', 'no-store')
    .header('Referrer-Policy', 'no-referrer').type('text/html').send(html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Lineup – ISEC Camera</title>
<link rel="stylesheet" href="/static/grid.css"><script type="module" src="/static/grid.js"></script></head>
<body><main></main><p id="notice" role="status">Loading lineup…</p></body></html>`.v));
}
