import { randomBytes } from 'node:crypto';

export const MAX_VIEWS = 5, MAX_VIEWS_PER_TOKEN = 4, HOLD_MS = 10_000, LEAVE_MS = 30_000, ANSWER_MS = 10_000, STATION_TTL_MS = 15_000;
// The page keeps its views for 60 s without us, so we must remember them for longer than that.
export const VIEW_MEMORY_MS = 75_000;

export class DirectError extends Error {
  constructor(public code: 403 | 404 | 409 | 503 | 504) { super('direct view ' + code); }
}

type Answer = { id: string; sdp: string };
/**
 * What a viewer asks for: a way through the network (none: whatever connects), and a small picture for a small tile. `instead`:
 * the viewer's own view that this one takes over from. It may play on beside it for a moment when there is capacity.
 */
export interface Wish { route?: 'relay' | 'tcp' | undefined; small?: boolean | undefined; instead?: string | undefined }
/** `rev` counts the times a view that is already up was agreed on again. */
type Offer = Answer & Wish & { rev?: number };
type State = { offers: Offer[]; keep: string[] };
/** `settle` is set while the viewer is still waiting for the answer, `from` is the view this one takes over from, and `leaving` runs in that one. */
interface View { hash: string; sdp: string; wish: Wish; rev: number; timer: NodeJS.Timeout; from?: string | undefined; leaving?: NodeJS.Timeout | undefined; settle: ((r: Answer | DirectError) => void) | undefined }
/** Why a held poll ends without a state. `closed`: we are shutting down, which says nothing about the views. */
type Why = 'replaced' | 'closed';
/** A live player page. `held` ends its long poll; `seen` is when the last one ended. */
interface Station { player: string; tab: string; since: number; seen: number; renews: boolean; views: Map<string, View>; held: ((why?: Why) => void) | undefined }

/** Brokers offers and answers between viewers and live player pages. All state is in memory. */
export function createDirect({ holdMs = HOLD_MS, answerMs = ANSWER_MS, ttlMs = STATION_TTL_MS, memoryMs = VIEW_MEMORY_MS, leaveMs = LEAVE_MS } = {}) {
  const stations = new Map<string, Station>();
  let closed = false;

  const snapshot = (st: Station, have: Set<string>): State => ({
    offers: [...st.views].filter(([id, v]) => v.settle && !have.has(v.rev ? `${id}:${v.rev}` : id)).map(([id, v]) => ({ id, sdp: v.sdp, ...v.wish, ...(v.rev ? { rev: v.rev } : {}) })),
    keep: [...st.views.keys()],
  });
  function remove(st: Station, id: string, code: DirectError['code'] = 404) {
    const v = st.views.get(id);
    if (!v) return;
    st.views.delete(id);
    clearTimeout(v.timer); clearTimeout(v.leaving);
    v.settle?.(new DirectError(code));
    const from = v.from && st.views.get(v.from);
    if (from) { clearTimeout(from.leaving); from.leaving = undefined; }   // it stays after all
  }
  function drop(stream: string, why?: Why) {
    const st = stations.get(stream);
    if (!st) return;
    stations.delete(stream);
    for (const id of [...st.views.keys()]) remove(st, id, why === 'closed' ? 503 : 404);
    st.held?.(why);
  }
  const offline = (st: Station, now: number) => !st.held && now - st.seen >= ttlMs;
  /** The station, online or still remembered. */
  function current(stream: string, now = Date.now()) {
    const st = stations.get(stream);
    if (st && !st.held && now - st.seen >= memoryMs) { drop(stream); return; }
    return st;
  }
  function online(stream: string, now = Date.now()) {
    const st = current(stream, now);
    return st && !offline(st, now) ? st : undefined;
  }
  /** The player page was heard from; `since` restarts if it had been offline. */
  function see(st: Station) {
    const now = Date.now();
    if (offline(st, now)) st.since = now;
    st.seen = now;
  }

  /** Puts an offer to the player's page and waits for the answer. `withdraw` runs if none comes, or if the viewer hangs up. */
  function ask(st: Station, id: string, v: Omit<View, 'timer' | 'settle'>, withdraw: (code: DirectError['code']) => void, signal?: AbortSignal): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const abort = () => withdraw(404);
      const settle = (r: Answer | DirectError) => {
        signal?.removeEventListener('abort', abort);
        if (r instanceof DirectError) reject(r); else resolve(r);
      };
      signal?.addEventListener('abort', abort, { once: true });
      st.views.set(id, { ...st.views.get(id), ...v, timer: setTimeout(() => withdraw(504), answerMs), settle });
      st.held?.();
    });
  }
  /** Ends the wait for an answer about a view that is up. The view itself stays as it was. */
  function unanswered(v: View | undefined, rev: number, code: DirectError['code']) {
    if (!v?.settle || v.rev !== rev) return;
    clearTimeout(v.timer);
    const settle = v.settle;
    v.settle = undefined; v.sdp = '';
    settle(new DirectError(code));
  }

  return {
    /** `have`: the views the page knows, with `:rev` after those it has been asked about again. `renews`: whether it understands that. */
    poll(p: { stream: string; player: string; tab: string; start: boolean; have: string[]; renews?: boolean; signal?: AbortSignal }): Promise<State | Why> {
      if (closed) return Promise.resolve('closed');
      let st = current(p.stream);
      if (st && st.player !== p.player) { drop(p.stream); st = undefined; }
      if (st && st.tab !== p.tab) {
        if (!p.start) return Promise.resolve('replaced');
        drop(p.stream, 'replaced'); st = undefined;
      }
      if (!st) {
        const now = Date.now();
        st = { player: p.player, tab: p.tab, since: now, seen: now, renews: false, views: new Map(), held: undefined };
        stations.set(p.stream, st);
      }
      const station = st, have = new Set(p.have), ids = new Set(p.have.map(id => id.split(':')[0]!));
      station.renews = p.renews ?? false;
      station.held?.();
      see(station);
      // The page no longer has an answered view: it ended. One still waiting for its answer may not have arrived yet.
      for (const [id, v] of station.views) if ((!v.settle || v.rev) && !ids.has(id)) remove(station, id);
      const state = snapshot(station, have);
      if (p.signal?.aborted || state.offers.length || [...ids].some(id => !station.views.has(id))) return Promise.resolve(state);
      return new Promise(resolve => {
        const done = (why?: Why) => {
          clearTimeout(timer);
          p.signal?.removeEventListener('abort', abort);
          station.held = undefined;
          station.seen = Date.now();
          resolve(why ?? snapshot(station, have));
        };
        const abort = () => done();
        const timer = setTimeout(abort, holdMs);
        p.signal?.addEventListener('abort', abort, { once: true });
        station.held = done;
      });
    },
    /** Aborting `signal` (the viewer hung up) withdraws an unanswered offer. */
    async offer(stream: string, viewerHash: string, sdp: string, signal?: AbortSignal, wish: Wish = {}): Promise<Answer> {
      if (closed) throw new DirectError(503);
      const st = online(stream);
      if (!st || signal?.aborted) throw new DirectError(404);
      const id = randomBytes(16).toString('base64url');
      if (wish.instead) {
        // One successor at a time, and only from a view belonging to this viewer.
        const from = st.views.get(wish.instead);
        if (!from || from.hash !== viewerHash) throw new DirectError(404);
        if (!st.renews || from.settle || from.leaving || st.views.has(from.from ?? '')) throw new DirectError(409);
      }
      // Leaving predecessors still consume a peer and encoder until the player drops them.
      const views = [...st.views.values()];
      if (views.length >= MAX_VIEWS || views.filter(v => v.hash === viewerHash).length >= MAX_VIEWS_PER_TOKEN) throw new DirectError(503);
      if (wish.instead) {
        const from = st.views.get(wish.instead)!;
        from.leaving = setTimeout(() => { remove(st, wish.instead!); st.held?.(); }, leaveMs);
      }
      return ask(st, id, { hash: viewerHash, sdp, wish, rev: 0, from: wish.instead }, code => { remove(st, id, code); st.held?.(); }, signal);
    },
    /** Agrees again on a view that is up, after its connection broke or for another size. It keeps playing meanwhile, and if this fails. */
    async renew(stream: string, id: string, viewerHash: string, sdp: string, wish: Wish = {}, signal?: AbortSignal): Promise<Answer> {
      const st = current(stream), v = st?.views.get(id);
      if (closed) throw new DirectError(503);
      if (!st || !v || v.hash !== viewerHash || signal?.aborted) throw new DirectError(404);
      if (!st.renews || v.settle) throw new DirectError(409);
      const rev = v.rev + 1;
      return ask(st, id, { hash: viewerHash, sdp, wish, rev }, code => unanswered(st.views.get(id), rev, code), signal);
    },
    /** Whether that view was asked for in a small size. */
    small: (stream: string, id: string) => !!stations.get(stream)?.views.get(id)?.wish.small,
    /** A null sdp refuses the view. */
    answer(stream: string, player: string, id: string, sdp: string | null, rev = 0): boolean {
      const st = stations.get(stream), v = st?.views.get(id);
      if (!st || st.player !== player || !v?.settle || v.rev !== rev) return false;
      if (sdp === null && rev) { unanswered(v, rev, 503); return true; }
      if (sdp === null) { remove(st, id, 503); st.held?.(); return true; }
      clearTimeout(v.timer);
      v.settle({ id, sdp });
      v.settle = undefined;
      v.sdp = '';
      return true;
    },
    end(id: string, viewerHash: string, stream?: string): boolean {
      const st = stream === undefined ? [...stations.values()].find(s => s.views.has(id)) : stations.get(stream);
      if (!st || st.views.get(id)?.hash !== viewerHash) return false;
      remove(st, id);
      st.held?.();
      return true;
    },
    leave(stream: string, tab: string) { if (stations.get(stream)?.tab === tab) drop(stream); },
    online(stream: string, now = Date.now()) {
      const st = online(stream, now);
      return st && { since: st.since, player: st.player, views: st.views.size };
    },
    /** Whether this very page is the one on air, or was until its network dropped a moment ago. */
    holds: (stream: string, tab: string) => current(stream)?.tab === tab,
    touch(stream: string, player: string) {
      const st = current(stream);
      if (st?.player === player) see(st);
    },
    /** Ends every view of a camera at once. It stays live, and may be watched again. */
    cut(stream: string) {
      const st = stations.get(stream);
      if (!st) return;
      for (const id of [...st.views.keys()]) remove(st, id);
      st.held?.();
    },
    /** Answers the player's held poll now, because something else in the reply changed. */
    wake(stream: string) { stations.get(stream)?.held?.(); },
    /** Enforcement: forget long-silent stations, then drop whatever is no longer permitted. */
    sweep(ok: { station(stream: string, player: string, since: number): boolean; view(viewerHash: string, stream: string): boolean }, now = Date.now()) {
      for (const stream of [...stations.keys()]) {
        const st = current(stream, now);
        if (!st) continue;
        if (!ok.station(stream, st.player, st.since)) { drop(stream); continue; }
        const lost = [...st.views].filter(([, v]) => !ok.view(v.hash, stream));
        for (const [id] of lost) remove(st, id, 403);
        if (lost.length) st.held?.();
      }
    },
    drop: (stream: string) => drop(stream),
    close() { closed = true; for (const stream of [...stations.keys()]) drop(stream, 'closed'); },
  };
}
