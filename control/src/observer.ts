import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Ctx } from './app.js';
import { createMoments, type Moment } from './moments.js';

/*
 * Whom the observer watches. CS2 on their PC tells us (Game State Integration), so that a view can follow. It knows a Steam ID and
 * the name used in the game: a player is found by the name, or by the Steam ID once the PD has said who that is.
 */
const SILENT_MS = 35_000, HOLD_MS = 10_000, SEEN_MAX = 20, WAITERS_MAX = 8, MOMENTS_MAX = 20, PLAY_MS = 12_000;
export const STEAM_ID = /^\d{17}$/;
type Seen = { steamid: string; name: string };
type State = { at: number; now: Seen | null; seen: Map<string, string>; waiters: Set<() => void>; rounds: number; /** One is being played. */ round: boolean; game: ReturnType<typeof createMoments>; moments: (Moment & { id: number })[]; /** The beginning of each round. */ starts: { id: number; n: number }[]; clips: Set<() => void> };
type Named = { stream: string; name: string; who: string; live: boolean };

const plain = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** Someone in two matches is here twice: the one that is live counts. Undefined if these are different people. */
function one<P extends Named>(players: P[]): P | undefined {
  const live = players.filter(p => p.live), of = live.length ? live : players;
  return of.every(p => p.who === of[0]!.who) ? of[0] : undefined;
}
/** The player with that name in the game, which may have a clan tag or decoration around it. Undefined if it fits several. */
export function byName<P extends Named>(players: P[], name: string): P | undefined {
  const want = plain(name);
  if (!want) return;
  const same = players.filter(p => plain(p.name) === want);
  if (same.length) return one(same);
  const inside = players.filter(p => { const n = plain(p.name); return n.length >= 3 && want.includes(n); });
  const longest = Math.max(...inside.map(p => plain(p.name).length));
  return one(inside.filter(p => plain(p.name).length === longest));
}

export function createObserver(ctx: () => Ctx) {
  const states = new Map<string, State>();
  const mac = (viewer: string) => createHmac('sha256', ctx().cfg.dataKey).update('observer:' + viewer).digest('base64url');
  const state = (viewer: string) => {
    let s = states.get(viewer);
    if (!s) states.set(viewer, s = { at: 0, now: null, seen: new Map(), waiters: new Set(), rounds: 0, round: false, game: createMoments(), moments: [], starts: [], clips: new Set() });
    return s;
  };
  const wake = (waiters: Set<() => void>) => { for (const go of [...waiters]) go(); };
  type Finder = (x: Seen) => Named | undefined;
  const finder = (viewer: string, players: Named[]): Finder => x => { const who = ctx().db.steamPlayer(viewer, x.steamid); return one(players.filter(p => p.who === who)) ?? byName(players, x.name); };
  return {
    /** Goes into the file for CS2. It can only say who is watched, and ends with the PD's access. */
    key: (viewer: string) => `${viewer}.${mac(viewer)}`,
    /** The PD access a report belongs to. */
    owner(key: unknown): string | undefined {
      const [id, sent] = typeof key === 'string' && key.length < 200 ? key.split('.') : [];
      if (!id || !sent) return;
      const a = Buffer.from(sent), b = Buffer.from(mac(id));
      return a.length === b.length && timingSafeEqual(a, b) && ctx().db.viewerActive(id) ? id : undefined;
    },
    report(viewer: string, body: any, now = Date.now()) {
      const s = state(viewer), { steamid, name } = body?.player ?? {};
      // With nobody chosen, CS2 names the observer.
      const seen = typeof steamid === 'string' && STEAM_ID.test(steamid) && typeof name === 'string' && steamid !== body.provider?.steamid ? { steamid, name: name.slice(0, 64) } : null;
      s.at = now;
      if (body?.allplayers) s.rounds = now;
      const round = body?.map?.phase === 'live' && body?.round?.phase === 'live', turned = round !== s.round;
      s.round = round;
      const next = () => Math.max(now, (s.moments.at(-1)?.id ?? 0) + 1, (s.starts.at(-1)?.id ?? 0) + 1);
      if (turned && round && Number.isInteger(body.map.round)) { s.starts.push({ id: next(), n: body.map.round + 1 }); s.starts.splice(0, s.starts.length - MOMENTS_MAX); wake(s.clips); }
      const fresh = s.game.feed(body);
      if (fresh.length) {
        for (const m of fresh) s.moments.push({ ...m, id: next() });
        s.moments.splice(0, s.moments.length - MOMENTS_MAX); wake(s.clips);
      }
      if (seen) { s.seen.delete(seen.steamid); s.seen.set(seen.steamid, seen.name); if (s.seen.size > SEEN_MAX) s.seen.delete(s.seen.keys().next().value!); }
      const same = seen?.steamid === s.now?.steamid && seen?.name === s.now?.name;
      if (!same) s.now = seen;
      if (!same || turned) wake(s.waiters);
    },
    /** `players`: those this access covers. `on`: CS2 is talking to us. `unknown`: names no player goes with. */
    look(viewer: string, players: Named[], now = Date.now()) {
      const s = states.get(viewer), on = !!s && now - s.at < SILENT_MS;
      if (!s || !on) return { on, name: null, stream: null, unknown: [] as Seen[] };
      const find = finder(viewer, players), last = s.moments.at(-1);
      return { on, round: s.round, /** Who has just had an ace or a clutch. */ best: (last && now - last.id < PLAY_MS && find(last)?.stream) || null, name: s.now?.name ?? null, stream: (s.now && find(s.now)?.stream) ?? null, unknown: [...s.seen].map(([steamid, name]) => ({ steamid, name })).filter(x => !find(x)) };
    },
    /** Aces and clutches since the one with the id `after`, or with none only where to go on from. `on`: CS2 reports the rounds. `rounds`: when they began, too. */
    moments(viewer: string, players: Named[], after: number | undefined, rounds = false, now = Date.now()) {
      const s = states.get(viewer), find = finder(viewer, players), starts = rounds && after !== undefined ? (s?.starts ?? []).filter(r => r.id > after).map(({ id, n }) => ({ id, kind: 'round', n, ago: now - id })) : [];
      return { on: !!s && now - s.rounds < SILENT_MS, last: Math.max(s?.moments.at(-1)?.id ?? 0, s?.starts.at(-1)?.id ?? 0) || (after ?? now - 1),
        moments: after === undefined ? [] : [...(s?.moments ?? []).filter(m => m.id > after).map(({ id, kind, versus, steamid, name }) => { const p = find({ steamid, name }); return { id, kind, versus, name: p?.name ?? name, stream: p?.stream ?? null, ago: now - id }; }), ...starts].sort((a, b) => a.id - b.id) };
    },
    /** Resolves when somebody else is watched, or at a `clips` moment, or after a while. False if too many wait already. */
    wait(viewer: string, gone: AbortSignal, what: 'waiters' | 'clips' = 'waiters'): Promise<boolean> {
      const s = { waiters: state(viewer)[what] };
      if (s.waiters.size >= WAITERS_MAX) return Promise.resolve(false);
      return new Promise(resolve => {
        const go = () => { clearTimeout(timer); s.waiters.delete(go); gone.removeEventListener('abort', go); resolve(true); };
        const timer = setTimeout(go, HOLD_MS);
        gone.addEventListener('abort', go, { once: true });
        s.waiters.add(go);
      });
    },
    seen: (viewer: string, steamid: string) => !!states.get(viewer)?.seen.has(steamid),
    changed(viewer: string) { const s = states.get(viewer); if (s) wake(s.waiters); },
    /** Forgets accesses that have ended. */
    sweep() { for (const [id, s] of states) if (!ctx().db.viewerActive(id)) { wake(s.waiters); wake(s.clips); states.delete(id); } },
    close() { for (const s of states.values()) { wake(s.waiters); wake(s.clips); } },
  };
}
