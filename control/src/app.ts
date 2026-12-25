import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import type { Db } from './db.js';
import { createLimiter, createGate } from './ratelimit.js';
import type { TotpStore } from './auth.js';
type Limiter = ReturnType<typeof createLimiter>;
import { createKeyring, type Keyring } from './keys.js';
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
  hookSecret: string;        // control's credential for the MediaMTX API
  dataKey: string;           // encrypts PD tokens at rest
  readUser: string; readPass: string; // packager RTSP read creds
  keysDir: string; hlsDir: string;
  mtxApi: string; mtxRtsp: string;
  secureCookies: boolean;
  stun: string[];             // ICE servers advertised to browsers
  isecSecret?: string;       // HMAC key shared with isec.net.cn for the provisioning API
}

export interface Ctx {
  db: Db; cfg: Config; keyring: Keyring; box: ReturnType<typeof createBox>;
  totpUsed: TotpStore;
  limit: Record<'login' | 'loginUser' | 'player' | 'stats' | 'poll' | 'answer' | 'offer' | 'offerStream' | 'end' | 'endStream', Limiter>;
  login: { run<T>(fn: () => Promise<T>): Promise<T> };
  lastPoll: number | null;
  strikes: Map<string, number>;
  live: Map<string, LiveInfo>;          // stream -> live info (from MediaMTX poller)
  reported: Map<string, { at: number; width: number; height: number; fps: number; kbps?: number }>; // player-reported send stats
  direct: ReturnType<typeof createDirect>;
  readers: Map<string, { hash: string; stream: string; at: number }>; // relay session id -> who the hook let in
  readersDown: boolean;                       // the last attempt to list relay sessions failed
  kickReader: (id: string) => Promise<boolean>;
  /** Kick the live session and stop packaging. Resolves false if MediaMTX could not be told (the poller retries). */
  onRevoke: (stream: string) => Promise<boolean>;
}
export interface LiveInfo { since: number; bytesReceived: number; bitrateKbps: number; codec: string; width?: number; height?: number; fps?: number; packaging: boolean; direct?: true }

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self' blob: mediastream:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export function makeCtx(db: Db, cfg: Config): Ctx {
  const ctx: Ctx = {
    db, cfg, keyring: createKeyring(cfg.keysDir), box: createBox(cfg.dataKey), totpUsed: { get: id => db.totpStep(id), set: (id, step) => db.setTotpStep(id, step) }, lastPoll: null, strikes: new Map(), live: new Map(), reported: new Map(), direct: createDirect(), readers: new Map(), readersDown: false, kickReader: async () => false,
    limit: {
      login: createLimiter(5, 60_000), loginUser: createLimiter(10, 15 * 60_000),
      player: createLimiter(30, 60_000), stats: createLimiter(30, 60_000),
      poll: createLimiter(240, 60_000), answer: createLimiter(240, 60_000),
      // Each offer or hang-up wakes the player's poll, so one viewer must not be able to spend the player's budget.
      offer: createLimiter(240, 60_000), offerStream: createLimiter(20, 60_000),
      end: createLimiter(240, 60_000), endStream: createLimiter(20, 60_000),
    },
    login: createGate(4, 16),   // scrypt is 128 MB / ~0.3 s: never queue more than this
    onRevoke: async stream => { ctx.direct.drop(stream); return true; },
  };
  return ctx;
}

export async function buildApp(opts: { db: Db; cfg: Config; ctx?: Ctx; startBackground?: boolean }): Promise<FastifyInstance & { ctx: Ctx }> {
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
