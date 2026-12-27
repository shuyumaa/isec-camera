import { type Ctx } from './app.js';
import type { FastifyInstance } from 'fastify';
import { requireAdmin } from './routes/auth.js';
import { clearStation, PRACTICE, seatName } from './stations.js';
import { newToken } from './tokens.js';
import { practicePage } from './views/pages.js';

const HOURS_4 = 4 * 3600_000;
const TEAMS = { A: ['Anchor', 'Bolt', 'Comet', 'Drift', 'Ember'], B: ['Flint', 'Gale', 'Harbor', 'Iris', 'Juno'] };
const practising = (ctx: Ctx) => ctx.db.stations().filter(s => s.match === PRACTICE);

/** Ten made-up players, whose cameras an admin's page draws. No ISEC profile, so nothing to consent to and no face to check. */
function seatPractice(ctx: Ctx, n: number) {
  for (const s of practising(ctx)) clearStation(ctx, s.n);
  return ctx.db.tx(() => {
    ctx.db.saveStation({ n, match: PRACTICE, status: '', endsAt: null, keep: false });
    return (['A', 'B'] as const).flatMap(side => TEAMS[side].map((name, i) => {
      const { token, hash } = newToken(), seat = seatName(n, side, i + 1);
      const p = ctx.db.createSeatPlayer({ seat, name: `${seat} ${name}`, ref: null, team: `Practice ${side}`, tokenHash: hash, tokenEnc: ctx.box.seal(token) });
      ctx.db.allowVpn(p.id, true);
      return { id: p.id, seat, name, token };
    }));
  });
}

/** The page ends it when it closes. If it couldn't, this does. */
export function endPractice(ctx: Ctx, now = Date.now()) {
  for (const s of practising(ctx)) if (!ctx.db.seatPlayers(`M${s.n}-`).some(p => now - p.createdAt < HOURS_4)) clearStation(ctx, s.n);
}

export function registerPractice(app: FastifyInstance, ctx: Ctx) {
  app.get('/practice', { preHandler: requireAdmin(ctx, 'page') }, async (req, reply) =>
    reply.header('Cache-Control', 'no-store').type('text/html').send(practicePage({ csrf: (req as any).session.csrf, user: ctx.db.adminById((req as any).session.adminId)?.username ?? '' }).v));
  app.post('/api/practice', { preHandler: requireAdmin(ctx, 'api') }, async (req, reply) => {
    const { station: n, end } = (req.body ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 9) return reply.code(400).send({ error: 'bad request' });
    const there = ctx.db.station(n as number);
    if (end) { if (there?.match === PRACTICE) { clearStation(ctx, n as number); ctx.history.by(req, `Ended practice on station ${n}`); } return { ok: true }; }
    if (there && there.match !== PRACTICE) return reply.code(409).send({ error: `Station ${n} has a match.` });
    const players = seatPractice(ctx, n as number);
    ctx.history.by(req, `Started practice on station ${n}`);
    return reply.header('Cache-Control', 'no-store').send({ players });
  });
}
