import type { Ctx } from './app.js';
import type { Player } from './db.js';
import { PRACTICE } from './stations.js';

/*
 * How each camera did in a match, so that what went wrong gets fixed before the next one. The server counts how long a camera was
 * connected and how often it disconnected. The player's page says what it sent and what held it back. No addresses.
 */
const SAVE_MS = 30_000, STEP_MAX_MS = 5000;
const OFF_MS = 10_000;          // shorter than this was a reload
const SLOW_FPS = 20, SHARE = .1, BREAKS = 3, EARLY_MS = 5 * 60_000, LOOK_BACK = 10;
type Sent = { width: number; height: number; fps: number; kbps?: number; why?: string; relay?: boolean };
interface Row { name: string; seat: string; team: string | null; last: number; live: number; offs: number; off: number; repairs: number;
  /** Sums over `n` reports from the player's page, one every five seconds or so. */
  n: number; fps: number; slow: number; kbps: number; relay: number; knownPaths?: number; why: Record<string, number>; width: number; height: number }
type Kept = { match: string; who: string; at: number; row: Row; /** How long it has been off, once it has been on. */ gone: number; dirty: boolean };

export function createReports(ctx: () => Ctx) {
  const rows = new Map<string, Kept>();
  let ticked = 0, saved = 0;
  const whoIs = (p: Player) => p.ref ?? p.id, key = (match: string, who: string) => `${match}\n${who}`;

  function kept(match: string, p: Player, now: number): Kept {
    const who = whoIs(p), k = key(match, who);
    let x = rows.get(k);
    if (!x) {
      const old = ctx().db.reports(match).find(r => r.who === who);   // from before a restart
      rows.set(k, x = { match, who, at: now, gone: 0, dirty: false, row: old ? JSON.parse(old.report) as Row
        : { name: '', seat: '', team: null, last: now, live: 0, offs: 0, off: 0, repairs: 0, n: 0, fps: 0, slow: 0, kbps: 0, relay: 0, why: {}, width: 0, height: 0 } });
    }
    x.row.name = p.name.replace(/^M\d-[AB]\d /, ''); x.row.seat = p.seat!; x.row.team = p.team;
    return x;
  }
  /** The row of a player who is on a station and has been live. */
  const mine = (p: Player) => { const match = p.seat && ctx().db.station(Number(p.seat[1]))?.match; return match ? rows.get(key(match, whoIs(p))) : undefined; };

  function flush() {
    for (const x of rows.values()) if (x.dirty) { ctx().db.saveReport(x.match, x.who, x.at, JSON.stringify(x.row)); x.dirty = false; }
  }
  const share = (n: number, of: number) => of ? Math.round(n / of * 100) / 100 : 0;
  /** What to look into, worst first. `ended`: when the last camera of the match was on. */
  function trouble(r: Row, ended = r.last) {
    return [r.offs ? 'off' : '', ended - r.last > EARLY_MS ? 'gone' : '', r.repairs >= BREAKS ? 'breaks' : '', share(r.slow, r.n) > SHARE ? 'slow' : '',
      ...Object.keys(r.why).filter(w => share(r.why[w]!, r.n) > SHARE)].filter(Boolean);
  }

  return {
    /** Every second or so. */
    tick(now = Date.now()) {
      const step = ticked ? Math.min(STEP_MAX_MS, Math.max(0, now - ticked)) : 0; ticked = now;
      const { db, direct } = ctx();
      for (const s of db.stations()) if (s.match && s.match !== PRACTICE) for (const p of db.seatPlayers(`M${s.n}-`)) {
        const on = direct.online(p.stream)?.player === p.id;
        if (!on && !rows.has(key(s.match, whoIs(p)))) continue;   // hasn't been live yet
        const x = kept(s.match, p, now), r = x.row;
        if (!on) { x.gone += step; continue; }
        if (x.gone >= OFF_MS) { r.offs++; r.off += x.gone; }
        x.gone = 0; x.at = r.last = now; r.live += step; x.dirty = true;
      }
      if (now - saved < SAVE_MS) return;
      saved = now; flush();
      const on = new Set(db.stations().map(s => s.match));
      for (const [k, x] of rows) if (!on.has(x.match)) rows.delete(k);
    },
    /** What a player's page says it is sending. With nobody watching it sends nothing, and that says nothing. */
    sent(p: Player, { width, height, fps, kbps = 0, why, relay }: Sent) {
      const x = mine(p);
      if (!x || !kbps) return;
      const r = x.row;
      r.knownPaths ??= r.n;
      if (relay !== undefined) r.knownPaths++;
      r.n++; r.fps += fps; r.kbps += kbps; if (fps < SLOW_FPS) r.slow++; if (relay) r.relay++; if (why) r.why[why] = (r.why[why] ?? 0) + 1;
      if (width * height > r.width * r.height) { r.width = width; r.height = height; }
      x.dirty = true;
    },
    /** A view broke, and the PD's page got it back. */
    repaired(stream: string) { const p = ctx().db.playerByStream(stream), x = p && mine(p); if (x) { x.row.repairs++; x.dirty = true; } },
    flush,
    has: () => { const all = ctx().db.reportedMatches(); for (const x of rows.values()) all.add(x.match); return all; },
    of(match: string) {
      flush();
      const all = ctx().db.reports(match).map(({ who, at, report }) => ({ who, at, r: JSON.parse(report) as Row })), ended = Math.max(...all.map(x => x.r.last));
      return all.sort((a, b) => a.r.seat.localeCompare(b.r.seat)).map(({ who, at, r }) => {
        const wrong = trouble(r, ended), avg = (sum: number) => r.n ? Math.round(sum / r.n) : null;
        const again = wrong.length ? ctx().db.reportsOf(who, at, LOOK_BACK).filter(old => trouble(JSON.parse(old.report) as Row).some(t => wrong.includes(t))).length : 0;
        return { name: r.name, seat: r.seat, team: r.team, live: r.live, offs: r.offs, off: r.off, early: ended - r.last, repairs: r.repairs,
          fps: avg(r.fps), slow: share(r.slow, r.n), kbps: avg(r.kbps), width: r.width, height: r.height, relay: r.n && (r.knownPaths ?? r.n) ? share(r.relay, r.knownPaths ?? r.n) : null,
          why: Object.fromEntries(Object.entries(r.why).map(([w, n]) => [w, share(n, r.n)])), trouble: wrong, again };
      });
    },
  };
}
export type Reports = ReturnType<typeof createReports>;
