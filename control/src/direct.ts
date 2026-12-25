import { randomBytes } from 'node:crypto';

export const MAX_VIEWS = 4, HOLD_MS = 10_000, ANSWER_MS = 10_000, STATION_TTL_MS = 15_000;

export class DirectError extends Error {
  constructor(public code: 403 | 404 | 503 | 504) { super('direct view ' + code); }
}

type Answer = { id: string; sdp: string };
type State = { offers: Answer[]; keep: string[] };
/** `settle` is set while the viewer is still waiting for the answer. */
interface View { hash: string; sdp: string; timer: NodeJS.Timeout; settle: ((r: Answer | DirectError) => void) | undefined }
/** A live player page. `held` ends its long poll; `seen` is when the last one ended. */
interface Station { player: string; tab: string; since: number; seen: number; views: Map<string, View>; held: ((why?: 'replaced') => void) | undefined }

/** Brokers offers and answers between viewers and live player pages. All state is in memory. */
export function createDirect({ holdMs = HOLD_MS, answerMs = ANSWER_MS, ttlMs = STATION_TTL_MS } = {}) {
  const stations = new Map<string, Station>();

  const snapshot = (st: Station, have: Set<string>): State => ({
    offers: [...st.views].filter(([id, v]) => v.settle && !have.has(id)).map(([id, v]) => ({ id, sdp: v.sdp })),
    keep: [...st.views.keys()],
  });
  function remove(st: Station, id: string, code: DirectError['code'] = 404) {
    const v = st.views.get(id);
    if (!v) return;
    st.views.delete(id);
    clearTimeout(v.timer);
    v.settle?.(new DirectError(code));
  }
  function drop(stream: string, why?: 'replaced') {
    const st = stations.get(stream);
    if (!st) return;
    stations.delete(stream);
    for (const id of [...st.views.keys()]) remove(st, id);
    st.held?.(why);
  }
  function current(stream: string, now = Date.now()) {
    const st = stations.get(stream);
    if (st && !st.held && now - st.seen >= ttlMs) { drop(stream); return; }
    return st;
  }

  return {
    poll(p: { stream: string; player: string; tab: string; start: boolean; have: string[]; changed(): boolean; signal?: AbortSignal }): Promise<State | 'replaced'> {
      let st = current(p.stream);
      if (st && st.player !== p.player) { drop(p.stream); st = undefined; }
      if (st && st.tab !== p.tab) {
        if (!p.start) return Promise.resolve('replaced');
        drop(p.stream, 'replaced'); st = undefined;
      }
      if (!st) {
        const now = Date.now();
        st = { player: p.player, tab: p.tab, since: now, seen: now, views: new Map(), held: undefined };
        stations.set(p.stream, st);
      }
      const station = st, have = new Set(p.have);
      station.held?.();
      station.seen = Date.now();
      // The page no longer has an answered view: it ended. One still waiting for its answer may not have arrived yet.
      for (const [id, v] of station.views) if (!v.settle && !have.has(id)) remove(station, id);
      const state = snapshot(station, have);
      if (p.signal?.aborted || state.offers.length || p.have.some(id => !station.views.has(id)) || p.changed()) return Promise.resolve(state);
      return new Promise(resolve => {
        const done = (why?: 'replaced') => {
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
    async offer(stream: string, viewerHash: string, sdp: string): Promise<Answer> {
      const st = current(stream);
      if (!st) throw new DirectError(404);
      if (st.views.size >= MAX_VIEWS) throw new DirectError(503);
      const id = randomBytes(16).toString('base64url');
      return new Promise((resolve, reject) => {
        const settle = (r: Answer | DirectError) => r instanceof DirectError ? reject(r) : resolve(r);
        const timer = setTimeout(() => { remove(st, id, 504); st.held?.(); }, answerMs);
        st.views.set(id, { hash: viewerHash, sdp, timer, settle });
        st.held?.();
      });
    },
    /** A null sdp refuses the view. */
    answer(stream: string, player: string, id: string, sdp: string | null): boolean {
      const st = stations.get(stream), v = st?.views.get(id);
      if (!st || st.player !== player || !v?.settle) return false;
      if (sdp === null) { remove(st, id, 503); st.held?.(); return true; }
      clearTimeout(v.timer);
      v.settle({ id, sdp });
      v.settle = undefined;
      v.sdp = '';
      return true;
    },
    end(id: string, viewerHash: string): boolean {
      for (const st of stations.values()) {
        const v = st.views.get(id);
        if (!v) continue;
        if (v.hash !== viewerHash) return false;
        remove(st, id);
        st.held?.();
        return true;
      }
      return false;
    },
    leave(stream: string, tab: string) { if (stations.get(stream)?.tab === tab) drop(stream); },
    online(stream: string, now = Date.now()) {
      const st = current(stream, now);
      return st && { since: st.since, player: st.player, views: st.views.size };
    },
    /** Enforcement: expire silent stations, then drop whatever is no longer permitted. */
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
    /** Re-evaluate every held poll (delivery changed). */
    wake() { for (const st of stations.values()) st.held?.(); },
    close() { for (const stream of [...stations.keys()]) drop(stream); },
  };
}
