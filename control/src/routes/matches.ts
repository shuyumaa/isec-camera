import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.js';
import { requireAdmin, stillSignedIn } from './auth.js';
import { syncStations } from '../isec-feed.js';
import { clearStation, lineupOf, matchInfo, seatLineup, setEnding } from '../stations.js';
import { matchesPage } from '../views/pages.js';

const RECENT_MS = 7 * 24 * 3600_000;

export function registerMatches(app: FastifyInstance, ctx: Ctx) {
  const page = requireAdmin(ctx, 'page'), api = requireAdmin(ctx, 'api');
  app.get('/matches', { preHandler: page }, async (req, reply) =>
    reply.header('Cache-Control', 'no-store').type('text/html').send(matchesPage({ csrf: (req as any).session.csrf, user: ctx.db.adminById((req as any).session.adminId)?.username ?? '' }).v));

  app.get('/api/matches', { preHandler: api }, async (_req, reply) => {
    const now = Date.now(), { feed, state, configured } = ctx.isec;
    const on = new Map(ctx.db.stations().map(s => [s.match, s.n])), reported = ctx.reports.has();
    const matches = feed.matches.filter(m => m.status !== 'completed' || now - Date.parse(m.start) < RECENT_MS || on.has(m.id) || reported.has(m.id))
      .map(m => {
        const a = ctx.isec.team(m.teamA), b = ctx.isec.team(m.teamB);
        const active = [a, b].map(t => t?.players.filter(p => !p.benched).slice(0, 6) ?? []);
        const station = on.get(m.id) ?? null;
        const want = station && a && b ? lineupOf(station, a, b) : [];
        const have = station ? ctx.db.seatPlayers(`M${station}-`) : [];
        const changed = !!station && (want.length !== have.length || want.some(w => !have.some(p => p.seat === w.seat && p.ref === w.ref)));
        return { ...matchInfo(ctx, m)!, version: feed.version, station, changed, revision: station ? ctx.db.stationRevision(station) : null, players: active.map(x => x.length), noPhoto: active.flat().filter(p => !p.photo).map(p => p.nickname),
          unconfirmed: active.flat().filter(p => p.photo && p.photoByTeam).map(p => p.nickname),
          report: reported.has(m.id), ready: m.teamA !== m.teamB && active.every(x => x.length > 0) };
      });
    const order = { live: 0, upcoming: 1, completed: 2 };
    matches.sort((x, y) => order[x.status] - order[y.status] || (x.status === 'completed' ? y.start.localeCompare(x.start) : x.start.localeCompare(y.start)));
    return reply.header('Cache-Control', 'no-store').send({
      sync: { configured, at: state.at, error: ctx.isec.problem(now) }, matches, now,
      revisions: Array.from({ length: 9 }, (_, i) => ctx.db.stationRevision(i + 1)),
      stations: ctx.db.stations().map(s => ({ n: s.n, match: s.match })),
    });
  });

  app.get<{ Params: { id: string } }>('/api/matches/:id/report', { preHandler: api }, async (req, reply) => {
    const players = ctx.reports.of(req.params.id);
    return players.length ? reply.header('Cache-Control', 'no-store').send({ players }) : reply.code(404).send({ error: 'No camera was live in this match.' });
  });

  app.post('/api/matches/sync', { preHandler: api }, async (req, reply) => {
    const authorized = () => stillSignedIn(ctx, req);
    await syncStations(ctx, authorized);
    if (!authorized()) return reply.code(401).send({ error: 'unauthorized' });
    return { configured: ctx.isec.configured, ...ctx.isec.state };
  });

  const station = (v: string) => /^[1-9]$/.test(v) ? Number(v) : 0;
  app.post<{ Params: { n: string } }>('/api/stations/:n', { preHandler: api }, async (req, reply) => {
    const n = station(req.params.n), b = (req.body ?? {}) as Record<string, unknown>;
    if (!n) return reply.code(404).send({ error: 'not found' });
    if (b.revision !== ctx.db.stationRevision(n)) return reply.code(409).send({ error: 'Station changed. Check again.' });
    const old = ctx.db.station(n)?.match ?? 'empty';
    if (b.action === 'end' || b.action === 'keep') {
      if (!setEnding(ctx, n, b.action === 'end')) return reply.code(404).send({ error: 'No match is on this station.' });
      ctx.history.by(req, `${b.action === 'end' ? 'Stopped' : 'Kept'} the cameras on station ${n}`);
      return { ok: true };
    }
    if (b.action === 'clear') { clearStation(ctx, n); ctx.history.by(req, `Cleared station ${n} (${old})`); return { ok: true }; }
    if (b.action !== 'seat') return reply.code(400).send({ error: 'bad request' });
    if (b.version !== ctx.isec.feed.version) return reply.code(409).send({ error: 'Lineup changed. Check again.' });
    const m = typeof b.match === 'string' ? ctx.isec.match(b.match) : undefined;
    const x = m && ctx.isec.team(m.teamA), y = m && ctx.isec.team(m.teamB);
    const seats = m && x && y && x !== y ? lineupOf(n, x, y) : [];
    if (!m || !['A', 'B'].every(s => seats.some(p => p.seat[3] === s))) return reply.code(400).send({ error: 'Both teams need active players on ISEC first.' });
    const other = ctx.db.stations().find(s => s.match === m.id && s.n !== n);
    if (other) return reply.code(409).send({ error: `This match is on station ${other.n}. Clear that station first.` });
    seatLineup(ctx, n, m.id, seats);
    ctx.history.by(req, `Put ${x!.name} vs ${y!.name} on station ${n} (${old} to ${m.id})`);
    return { ok: true };
  });
}
