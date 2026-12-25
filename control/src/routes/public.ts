import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.js';
import { hashToken, isToken } from '../tokens.js';
import { registerStatic } from '../static.js';
import { ipKey } from '../ratelimit.js';
import { playerPage } from '../views/pages.js';

const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null;

export function registerPublic(app: FastifyInstance, ctx: Ctx) {
  registerStatic(app);
  app.get('/p/', async (_req, reply) => reply.header('Cache-Control', 'no-store').type('text/html').send(playerPage().v));
  app.get('/p', async (_req, reply) => reply.code(301).header('Location', '/p/').send());

  // Player-reported send stats (resolution/fps actually encoded), shown in admin.
  app.post('/api/player/stats', async (req, reply) => {
    const b = (req.body ?? {}) as any;
    // Only authenticated tokens get their own bucket. Random guesses share one per IP.
    const p = isToken(b.token) ? ctx.db.playerByTokenHash(hashToken(b.token)) : undefined;
    if (!ctx.limit.stats.hit(p?.id ?? ipKey(req.ip))) return reply.code(429).send();
    const width = int(b.width, 1, 8192), height = int(b.height, 1, 8192), fps = int(b.fps, 0, 240);
    const kbps = b.kbps;
    if (width === null || height === null || fps === null || (kbps !== undefined && !(Number.isInteger(kbps) && kbps >= 0 && kbps <= 100_000))) return reply.code(400).send();
    if (!p) return reply.code(404).send();
    ctx.reported.set(p.stream, { at: Date.now(), width, height, fps, ...(kbps === undefined ? {} : { kbps }) });
    return reply.code(204).send();
  });

  // Player exchanges the token (from the URL fragment) for its WHIP endpoint. Token never appears in a URL.
  app.post('/api/player/session', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const token = (req.body as any)?.token;
    const p = isToken(token) ? ctx.db.playerByTokenHash(hashToken(token)) : undefined;
    if (!ctx.limit.player.hit(p?.id ?? ipKey(req.ip))) return reply.code(429).header('Retry-After', '10').send({ error: 'slow down' });
    if (!p) return reply.code(404).send({ error: 'This camera link is not valid. Ask the admin for a new one.' });
    return reply.send({ name: p.name, whip: `/live/${p.stream}/whip`, delivery: ctx.db.delivery(), stun: ctx.cfg.stun });
  });
}
