import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Ctx } from './app.js';

/*
 * Whom the observer watches. CS2 on their PC tells us (Game State Integration), so that a view can follow. It knows a Steam ID and
 * the name used in the game: a player is found by the name, or by the Steam ID once the PD has said who that is.
 */
const SILENT_MS = 35_000, HOLD_MS = 10_000, SEEN_MAX = 20, WAITERS_MAX = 8;
export const STEAM_ID = /^\d{17}$/;
type Seen = { steamid: string; name: string };
type State = { at: number; now: Seen | null; seen: Map<string, string>; waiters: Set<() => void> };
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
    if (!s) states.set(viewer, s = { at: 0, now: null, seen: new Map(), waiters: new Set() });
    return s;
  };
  const wake = (s: State) => { for (const go of [...s.waiters]) go(); };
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
      if (seen) { s.seen.delete(seen.steamid); s.seen.set(seen.steamid, seen.name); if (s.seen.size > SEEN_MAX) s.seen.delete(s.seen.keys().next().value!); }
      if (seen?.steamid === s.now?.steamid && seen?.name === s.now?.name) return;
      s.now = seen; wake(s);
    },
    /** `players`: those this access covers. `on`: CS2 is talking to us. `unknown`: names no player goes with. */
    look(viewer: string, players: Named[], now = Date.now()) {
      const s = states.get(viewer), on = !!s && now - s.at < SILENT_MS;
      if (!s || !on) return { on, name: null, stream: null, unknown: [] as Seen[] };
      const find = (x: Seen) => { const who = ctx().db.steamPlayer(x.steamid); return one(players.filter(p => p.who === who)) ?? byName(players, x.name); };
      return { on, name: s.now?.name ?? null, stream: (s.now && find(s.now)?.stream) ?? null, unknown: [...s.seen].map(([steamid, name]) => ({ steamid, name })).filter(x => !find(x)) };
    },
    /** Resolves when somebody else is watched, or after a while. False if too many wait already. */
    wait(viewer: string, gone: AbortSignal): Promise<boolean> {
      const s = state(viewer);
      if (s.waiters.size >= WAITERS_MAX) return Promise.resolve(false);
      return new Promise(resolve => {
        const go = () => { clearTimeout(timer); s.waiters.delete(go); gone.removeEventListener('abort', go); resolve(true); };
        const timer = setTimeout(go, HOLD_MS);
        gone.addEventListener('abort', go, { once: true });
        s.waiters.add(go);
      });
    },
    seen: (viewer: string, steamid: string) => !!states.get(viewer)?.seen.has(steamid),
    changed(viewer: string) { const s = states.get(viewer); if (s) wake(s); },
    /** Forgets accesses that have ended. */
    sweep() { for (const [id, s] of states) if (!ctx().db.viewerActive(id)) { wake(s); states.delete(id); } },
    close() { for (const s of states.values()) wake(s); },
  };
}
