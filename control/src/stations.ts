import { dropStream, type Ctx } from './app.js';
import type { Player, Station } from './db.js';
import type { FeedMatch, FeedTeam } from './isec-feed.js';
import { newToken } from './tokens.js';

export const END_MS = 60_000;   // both sides stop this long after ISEC marks the match finished
/** Stands for the match on a station with made-up players. */
export const PRACTICE = 'practice';
export type Seat = { seat: string; ref: string; name: string; team: string };
export const seatName = (station: number, side: 'A' | 'B', order: number) => `M${station}-${side}${order}`;

export const stationOf = (ctx: Ctx, p: Pick<Player, 'seat'>): Station | undefined => p.seat ? ctx.db.station(Number(p.seat[1])) : undefined;
export const endsIn = (s: Station | undefined, now = Date.now()) => s?.endsAt == null ? null : Math.max(0, s.endsAt - now);
export const hasEnded = (s: Station | undefined, now = Date.now()) => endsIn(s, now) === 0;

const seats = (ctx: Ctx, n: number) => ctx.db.seatPlayers(`M${n}-`);
const wake = (ctx: Ctx, n: number) => { for (const p of seats(ctx, n)) ctx.direct.wake(p.stream); };

/** The players ISEC would seat: up to six active ones a side, in lineup order. */
export function lineupOf(station: number, a: FeedTeam, b: FeedTeam): Seat[] {
  const side = (t: FeedTeam, s: 'A' | 'B') => t.players.filter(p => !p.benched).slice(0, 6)
    .map((p, i) => ({ seat: seatName(station, s, i + 1), ref: p.slug, name: p.nickname, team: t.name.slice(0, 48) }));
  return [...side(a, 'A'), ...side(b, 'B')];
}

/** Puts a match on a station. Whoever keeps their seat keeps their link; everyone else on it is disconnected. */
export function seatLineup(ctx: Ctx, n: number, match: string, want: Seat[]) {
  const have = new Map(seats(ctx, n).map(p => [p.seat!, p]));
  const wanted = new Map(want.map(s => [s.seat, s]));
  const leaving = [...have].filter(([seat, p]) => wanted.get(seat)?.ref !== p.ref).map(([seat, p]) => { have.delete(seat); return p; });
  ctx.db.tx(() => {
    for (const p of leaving) ctx.db.revokePlayer(p.id);
    for (const s of want) {
      const name = `${s.seat} ${s.name}`, existing = have.get(s.seat);
      if (existing) {
        if (existing.name !== name || existing.team !== s.team) ctx.db.updateSeatLabel(existing.id, name, s.team);
        continue;
      }
      const { token, hash } = newToken();
      ctx.db.createSeatPlayer({ seat: s.seat, name, ref: s.ref, team: s.team, tokenHash: hash, tokenEnc: ctx.box.seal(token) });
    }
    const current = ctx.db.station(n);
    if (current?.match === match) ctx.db.saveStation(current);
    else ctx.db.saveStation({ n, match, status: ctx.isec.match(match)?.status ?? '', endsAt: null, keep: false });
  });
  for (const p of leaving) dropStream(ctx, p.stream);   // only once the new lineup is saved
  wake(ctx, n);
}

export function clearStation(ctx: Ctx, n: number) {
  const leaving = seats(ctx, n);
  ctx.db.tx(() => { for (const p of leaving) ctx.db.revokePlayer(p.id); ctx.db.deleteStation(n); });
  for (const p of leaving) dropStream(ctx, p.stream);
}

/** After a sync: a match that finished stops its cameras in a minute, and one that is reopened gets them back. */
export function followMatches(ctx: Ctx, now = Date.now()) {
  for (const s of ctx.db.stations()) {
    const m = ctx.isec.match(s.match);
    if (!m || m.status === s.status) continue;
    // A match that was already finished when it was put on the station was put there on purpose.
    const finished = m.status === 'completed' && s.status !== '';
    ctx.db.saveStation({ ...s, status: m.status, endsAt: s.stopped ? s.endsAt : finished && !s.keep ? now + END_MS : m.status === 'completed' ? s.endsAt : null });
    wake(ctx, s.n);
  }
}

/** After a sync: players take over their name and team from ISEC. In a match they stay on the side they are playing for. */
export function followPlayers(ctx: Ctx) {
  for (const p of ctx.db.listPlayers()) {
    const x = p.ref ? ctx.isec.player(p.ref) : undefined;
    if (!x) continue;
    const m = p.seat ? ctx.isec.match(stationOf(ctx, p)?.match ?? '') : undefined;
    const t = !p.seat ? ctx.isec.teamOf(x.slug) : m && ctx.isec.team(p.seat[3] === 'A' ? m.teamA : m.teamB);
    const name = p.seat ? `${p.seat} ${x.nickname}` : x.nickname, team = t?.name.slice(0, 48) ?? p.team ?? '';
    if (name === p.name && team === (p.team ?? '')) continue;
    ctx.db.updateSeatLabel(p.id, name, team);
    ctx.direct.wake(p.stream);
  }
}

/** Whether a player is in their team's lineup on ISEC now. Null for someone who isn't from ISEC, or before the first sync. */
export function rosterOf(ctx: Ctx, p: Pick<Player, 'ref'>): 'active' | 'benched' | 'gone' | null {
  if (!p.ref || !ctx.isec.feed.teams.length) return null;
  const x = ctx.isec.player(p.ref);
  return !x ? 'gone' : x.benched ? 'benched' : 'active';
}

export function setEnding(ctx: Ctx, n: number, end: boolean, now = Date.now()): boolean {
  const s = ctx.db.station(n);
  if (!s) return false;
  ctx.db.saveStation({ ...s, endsAt: end ? now : null, keep: !end, stopped: end });
  if (end) stopEnded(ctx, now); else wake(ctx, n);
  return true;
}

/** Ends every camera whose match is over. Runs in the sweep. */
export function stopEnded(ctx: Ctx, now = Date.now()) {
  for (const s of ctx.db.stations()) if (hasEnded(s, now)) for (const p of seats(ctx, s.n)) if (ctx.direct.online(p.stream, now)) dropStream(ctx, p.stream);
}

/** What people see about a match. */
export function matchInfo(ctx: Ctx, m: FeedMatch | undefined) {
  if (!m) return null;
  const side = (slug: string) => { const t = ctx.isec.team(slug); return { name: t?.name ?? (slug || 'TBD'), tag: t?.tag ?? '' }; };
  return { id: m.id, status: m.status, start: m.start, stage: m.stage, bestOf: m.bestOf, event: ctx.isec.event(m.event)?.name ?? '', a: side(m.teamA), b: side(m.teamB), score: [m.seriesA, m.seriesB] };
}
