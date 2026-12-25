import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import type { Db } from './db.js';
import { createLimiter, createSplitLimiter, createGate } from './ratelimit.js';
import type { TotpStore } from './auth.js';
import { createBox } from './box.js';
import { registerAuth } from './routes/auth.js';
import { registerLineup } from './routes/lineup.js';
import { registerAdmin } from './routes/admin.js';
import { registerPublic } from './routes/public.js';
import { isecRoutes } from './routes/isec.js';
import { directRoutes } from './routes/direct.js';
import { createDirect } from './direct.js';

export interface Config {
  publicOrigin: string;      // e.g. https://cam.isec.net.cn
  dataKey: string;           // encrypts camera links and PD tokens at rest
  secureCookies: boolean;
  stun: string[];             // ICE servers advertised to browsers
  isecSecret?: string;       // HMAC key shared with isec.net.cn for the provisioning API
}

type Gate = ReturnType<typeof createGate>;
export interface Ctx {
  db: Db; cfg: Config; box: ReturnType<typeof createBox>;
  totpUsed: TotpStore;
  limit: ReturnType<typeof makeLimits>;
  login: Gate; loginKnown: Gate;
  reported: Map<string, { at: number; width: number; height: number; fps: number; kbps?: number }>; // player-reported send stats
  direct: ReturnType<typeof createDirect>;
}
/** The stream's link or player changed: end its station and every view of it. */
export function dropStream(ctx: Ctx, stream: string) { ctx.reported.delete(stream); ctx.direct.drop(stream); }

const makeLimits = () => ({
  login: createLimiter(5, 60_000), loginDevice: createLimiter(5, 60_000), loginUser: createLimiter(10, 15 * 60_000),
  player: createSplitLimiter(30, 60_000), stats: createSplitLimiter(30, 60_000),
  poll: createSplitLimiter(240, 60_000), answer: createSplitLimiter(240, 60_000),
  // Each offer or hang-up wakes the player's poll, so one viewer must not be able to spend the player's budget.
  offer: createSplitLimiter(240, 60_000), offerStream: createLimiter(20, 60_000),
  end: createSplitLimiter(240, 60_000), endStream: createLimiter(20, 60_000),
});

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src mediastream:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export function makeCtx(db: Db, cfg: Config): Ctx {
  return {
    db, cfg, box: createBox(cfg.dataKey), totpUsed: { get: id => db.totpStep(id), set: (id, step) => db.setTotpStep(id, step) },
    reported: new Map(), direct: createDirect(), limit: makeLimits(),
    login: createGate(4, 16),   // scrypt is 128 MB / ~0.3 s: never queue more than this
    loginKnown: createGate(1, 4),   // kept free for browsers that have signed in before
  };
}

export async function buildApp(opts: { db: Db; cfg: Config; ctx?: Ctx }): Promise<FastifyInstance & { ctx: Ctx }> {
  const ctx = opts.ctx ?? makeCtx(opts.db, opts.cfg);
  const app = Fastify({
    bodyLimit: 16 * 1024, trustProxy: process.env.TRUST_PROXY ?? false, logger: false,
    routerOptions: { maxParamLength: 128 }, requestTimeout: 15_000, return503OnClosing: true,
  });
  app.decorate('ctx', ctx);

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    try { done(null, Object.fromEntries(new URLSearchParams(body as string))); } catch (e) { done(e as Error); }
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Permissions-Policy', `camera=${req.routeOptions.url === '/p/' ? '(self)' : '()'}, microphone=(), geolocation=(), display-capture=()`);
    // The ISEC API is server-to-server, cookie-less and HMAC-signed (routes/isec.ts); Origin does not apply.
    if (req.method !== 'GET' && req.method !== 'HEAD' && !req.url.startsWith('/api/isec/')) {
      // Cross-site request defence: Origin must match exactly.
      if (req.headers.origin !== ctx.cfg.publicOrigin) return reply.code(403).send({ error: 'bad origin' });
    }
  });

  app.setErrorHandler((err: any, _req, reply) => {
    const code = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    reply.code(code).send({ error: code === 500 ? 'internal error' : err.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ? 'too large' : 'bad request' });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).type('text/plain').send('Not found'));

  registerAuth(app, ctx);
  registerAdmin(app, ctx);
  registerLineup(app, ctx);
  registerPublic(app, ctx);
  await app.register(isecRoutes(ctx));
  await app.register(directRoutes(ctx));
  app.addHook('preClose', async () => ctx.direct.close());   // don't make shutdown wait out held polls
  return app as unknown as FastifyInstance & { ctx: Ctx };
}

export type Req = FastifyRequest; export type Rep = FastifyReply;
