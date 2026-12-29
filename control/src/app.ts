import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import type { Db } from './db.js';
import { createLimiter, createSplitLimiter, createGate, ipKey } from './ratelimit.js';
import type { TotpStore } from './auth.js';
import { createBox } from './box.js';
import { registerAuth } from './routes/auth.js';
import { registerLineup } from './routes/lineup.js';
import { registerAdmin } from './routes/admin.js';
import { registerPublic } from './routes/public.js';
import { isecRoutes } from './routes/isec.js';
import { directRoutes } from './routes/direct.js';
import { createDirect } from './direct.js';
import { createIsec, type Isec } from './isec-feed.js';
import { createFaces, type Engine, type Faces } from './face.js';
import { createOps, type Ops } from './ops.js';
import { faceRoutes } from './routes/face.js';
import { createVpn } from './vpn.js';
import { createObserver } from './observer.js';
import { createHistory, type History } from './history.js';
import { createReports, type Reports } from './report.js';
import { observerRoutes } from './routes/observer.js';
import { registerMatches } from './routes/matches.js';
import { registerPractice } from './practice.js';
import { registerSettings } from './routes/settings.js';

export interface Config {
  publicOrigin: string;      // e.g. https://cam.isec.net.cn
  dataKey: string;           // encrypts camera links and PD tokens at rest
  secureCookies: boolean;
  stun: string[];             // tells browsers their public address
  turn: string[];             // relays between two that can't connect directly
  isecSecret?: string;       // HMAC key shared with isec.net.cn, in both directions
  isecOrigin: string;        // where teams, matches and photos are read from
  opsDir: string;            // folders shared with deploy/updater.sh
}

type Gate = ReturnType<typeof createGate>;
export interface Ctx {
  db: Db; cfg: Config; box: ReturnType<typeof createBox>;
  totpUsed: TotpStore;
  limit: ReturnType<typeof makeLimits>;
  login: Gate; loginKnown: Gate;
  reported: Map<string, { at: number; width: number; height: number; fps: number; kbps?: number; relay?: boolean; loss?: number; why?: string; camera?: string; tools?: true }>; // player-reported send stats
  direct: ReturnType<typeof createDirect>;
  isec: Isec; faces: Faces; ops: Ops; vpn: ReturnType<typeof createVpn>;
  observer: ReturnType<typeof createObserver>;
  history: History;
  reports: Reports;
}
/** The stream's link or player changed: end its station and every view of it. */
export function dropStream(ctx: Ctx, stream: string) { ctx.reported.delete(stream); ctx.direct.drop(stream); }

const makeLimits = () => ({
  // Pages and files. The API has its own limits below, so that a flood can't cut off cameras that share its address.
  page: createLimiter(3000, 60_000),
  login: createLimiter(5, 60_000), loginDevice: createLimiter(5, 60_000), loginUser: createLimiter(10, 15 * 60_000),
  player: createSplitLimiter(30, 60_000), stats: createSplitLimiter(30, 60_000),
  poll: createSplitLimiter(240, 60_000), answer: createSplitLimiter(240, 60_000),
  // Each offer or hang-up wakes the player's poll, so one viewer must not be able to spend the player's budget.
  offer: createSplitLimiter(240, 60_000), offerStream: createLimiter(40, 60_000),
  end: createSplitLimiter(240, 60_000), endStream: createLimiter(40, 60_000),
  // CS2 reports at most ten times a second, and each view asks again after every change.
  observer: createSplitLimiter(1200, 60_000), photo: createSplitLimiter(600, 60_000),   // every source in OBS gets its own
  grid: createSplitLimiter(1200, 60_000),   // a refresh every 4 s per source, separate from signalling
  // A PD assigns players at human speed; a changed assignment writes SQLite and wakes every waiting view.
  observerPlayer: createSplitLimiter(30, 60_000),
  link: createLimiter(120, 60_000),   // enough for one full OBS export, without unbounded derived-token writes
  // A check costs a second of processor time and most of a megabyte.
  check: createSplitLimiter(12, 60_000), test: createSplitLimiter(12, 60_000), join: createLimiter(10, 60_000), code: createLimiter(10, 15 * 60_000),
});

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src mediastream:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export function makeCtx(db: Db, cfg: Config, engine?: Engine, get?: typeof fetch): Ctx {
  const ctx: Ctx = {
    db, cfg, box: createBox(cfg.dataKey), totpUsed: { get: id => db.totpStep(id), set: (id, step) => db.setTotpStep(id, step) },
    reported: new Map(), direct: createDirect(), limit: makeLimits(),
    login: createGate(4, 16),   // scrypt is 128 MB / ~0.3 s: never queue more than this
    loginKnown: createGate(1, 4),   // kept free for browsers that have signed in before
    isec: createIsec({ origin: cfg.isecOrigin, secret: cfg.isecSecret, saved: db.setting('feed'), save: raw => db.setSetting('feed', raw), ...(get ? { fetch: get } : {}) }),
    faces: createFaces(() => ctx, engine), ops: createOps(cfg.opsDir), vpn: createVpn(() => ctx),
    observer: createObserver(() => ctx), history: createHistory(() => ctx), reports: createReports(() => ctx),
  };
  return ctx;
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
    reply.header('Permissions-Policy', `camera=${req.routeOptions.url === '/p/' ? '(self)' : '()'}, microphone=${req.routeOptions.url === '/p/' ? '(self)' : '()'}, geolocation=(), display-capture=()`);
    reply.header('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex, noai, noimageai');
    if (!req.url.startsWith('/api/') && !ctx.limit.page.hit(ipKey(req.ip))) return reply.code(429).header('Retry-After', '60').type('text/plain').send('Too many requests. Wait a minute.');
    // The ISEC API is server-to-server, cookie-less and HMAC-signed (routes/isec.ts), and CS2 isn't a browser (routes/observer.ts); Origin does not apply.
    if (req.method !== 'GET' && req.method !== 'HEAD' && !req.url.startsWith('/api/isec/') && req.url !== '/api/observer') {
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
  registerMatches(app, ctx);
  registerPractice(app, ctx);
  registerSettings(app, ctx);
  registerLineup(app, ctx);
  registerPublic(app, ctx);
  await app.register(isecRoutes(ctx));
  await app.register(directRoutes(ctx));
  await app.register(faceRoutes(ctx));
  await app.register(observerRoutes(ctx));
  app.addHook('preClose', async () => { ctx.reports.flush(); ctx.direct.close(); ctx.observer.close(); ctx.faces.close(); });   // don't make shutdown wait out held polls
  return app as unknown as FastifyInstance & { ctx: Ctx };
}

export type Req = FastifyRequest; export type Rep = FastifyReply;
