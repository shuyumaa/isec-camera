import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.js';
import { hashToken, isToken } from '../tokens.js';

export function registerPublic(app: FastifyInstance, ctx: Ctx) {
  // Player exchanges the token (from the URL fragment) for its WHIP endpoint. Token never appears in a URL.
  app.post('/api/player/session', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!ctx.limit.player.hit(req.ip)) return reply.code(429).send({ error: 'slow down' });
    const token = (req.body as any)?.token;
    const p = isToken(token) ? ctx.db.playerByTokenHash(hashToken(token)) : undefined;
    if (!p) return reply.code(404).send({ error: 'This camera link is not valid. Ask the admin for a new one.' });
    return reply.send({ name: p.name, whip: `/live/${p.stream}/whip` });
  });
}
