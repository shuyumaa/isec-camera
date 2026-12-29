import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.js';
import { hashToken, isToken } from '../tokens.js';
import { registerStatic } from '../static.js';
import { cameraName } from '../rehearsal.js';
import { RECONNECT } from '../vpn.js';
import { closedPage, playerPage } from '../views/pages.js';
import { session } from './auth.js';
import { endsIn, matchInfo, stationOf } from '../stations.js';

const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null;

/** What holds a player's picture back. */
const WHY = ['camera', 'upload', 'network', 'device'];

export function registerPublic(app: FastifyInstance, ctx: Ctx) {
  registerStatic(app, req => !!session(ctx, req));
  app.get('/closed', async (_req, reply) => reply.header('Cache-Control', 'no-store').type('text/html').send(closedPage().v));
  app.get('/robots.txt', async (_req, reply) => reply.type('text/plain').send('User-agent: *\nDisallow: /\n'));
  app.get('/p/', async (_req, reply) => reply.header('Cache-Control', 'no-store').type('text/html').send(playerPage().v));
  app.get('/p', async (_req, reply) => reply.code(301).header('Location', '/p/').send());

  // Player-reported send stats (resolution/fps actually encoded), shown in admin.
  app.post('/api/player/stats', async (req, reply) => {
    const b = (req.body ?? {}) as any;
    // Only authenticated tokens get their own bucket. Random guesses share one per IP.
    const p = isToken(b.token) ? ctx.db.playerByTokenHash(hashToken(b.token)) : undefined;
    if (!ctx.limit.stats.hit(p?.id, req.ip)) return reply.code(429).send();
    const width = int(b.width, 1, 8192), height = int(b.height, 1, 8192), fps = int(b.fps, 0, 240);
    const { kbps, why, tools, relay, loss } = b, camera = cameraName(b.camera);
    if (loss !== undefined && (typeof loss !== 'number' || !Number.isFinite(loss) || loss < 0 || loss > 1)) return reply.code(400).send();
    if (width === null || height === null || fps === null || (kbps !== undefined && !(Number.isInteger(kbps) && kbps >= 0 && kbps <= 100_000))) return reply.code(400).send();
    if (camera === null || (why !== undefined && !WHY.includes(why)) || [tools, relay].some(x => x !== undefined && typeof x !== 'boolean')) return reply.code(400).send();
    if (!p) return reply.code(404).send();
    ctx.reported.set(p.stream, { at: Date.now(), width, height, fps, ...(relay === undefined ? {} : { relay }), ...(loss === undefined ? {} : { loss }), ...(kbps === undefined ? {} : { kbps }), ...(why === undefined ? {} : { why }), ...(camera ? { camera } : {}), ...(tools ? { tools } : {}) });
    ctx.reports.sent(p, { width, height, fps, kbps, why, relay });
    if (tools) ctx.history.once(p.name, 'Opened developer tools while live');
    return reply.code(204).send();
  });

  // Player exchanges the token (from the URL fragment) for its name. Token never appears in a URL.
  app.post('/api/player/session', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { token, device, zone } = (req.body ?? {}) as Record<string, unknown>;
    const p = isToken(token) ? ctx.db.playerByTokenHash(hashToken(token)) : undefined;
    if (!ctx.limit.player.hit(p?.id, req.ip)) return reply.code(429).header('Retry-After', '10').send({ error: 'slow down' });
    if (!p) return reply.code(404).send({ error: 'This camera link no longer works. Ask an admin for a new one.' });
    const vpn = ctx.vpn.on(p, req.ip, zone);
    if (vpn) reply.header(RECONNECT, '1');
    const station = stationOf(ctx, p), profile = p.ref ? ctx.isec.player(p.ref) : undefined;
    return reply.send({ name: p.name.replace(/^M\d-[AB]\d /, ''), seat: p.seat, team: p.team, photo: profile?.photo ?? null,
      match: matchInfo(ctx, station && ctx.isec.match(station.match)), endsIn: endsIn(station), vpn,
      check: isToken(device) ? { ...ctx.faces.status(p, hashToken(device), req.ip), mode: ctx.faces.mode(), under14: ctx.faces.under14(p) } : null });
  });
}
