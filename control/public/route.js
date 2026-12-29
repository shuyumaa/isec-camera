// Which way a camera's picture comes: directly from the player, or through the server. No DOM: unit-tested in Node.
// Networks don't say which is better, so this tries: when the way in use is bad, it goes through the others and keeps the best.
import { isDirectOnly, ways } from './player-core.js';

export const WINDOW_MS = 4000, BAD = .03;
const TRIAL = 3, AGAIN_MS = 2 * 60_000, AGAIN_MAX_MS = 32 * 60_000, KEEP_MS = 12 * 3600_000;

/** The ways to choose from, most direct first. Without a STUN server in the list, addresses are to stay hidden, and '' is the relay itself. */
export const waysFor = ice => isDirectOnly(ice) ? [''] : ['', ...(ways(ice).iceTransportPolicy === 'all' ? ['relay'] : []),
  ...(ways(ice, 'tcp').iceServers.length ? ['tcp'] : [])];

/** How bad a way is: the share of packets that went missing, plus a little for a long delay. */
export const cost = ({ received, missing, rtt = 0 }) => missing / Math.max(received + missing, 100) + Math.max(0, rtt - .3) / 5;

/**
 * `look` takes what has come so far, a few times a second (`received` and `missing` packets, `rtt` in seconds, `at` in ms), and gives
 * the way to change to, or undefined. Tell `moved` once the change has worked, or `stuck` if it hasn't.
 */
export function createRouter(routes, start = '') {
  let route = routes.includes(start) ? start : routes[0], from, bad = 0, skip = 1, trial = null, changing = false, next = 0, wait = AGAIN_MS;

  const average = list => list.reduce((a, b) => a + b, 0) / list.length;
  /** The first way not tried yet, or the best of all. The one it came from only loses to a clearly better one. */
  function choose(at) {
    const untried = routes.find(r => !trial.costs.has(r));
    if (untried !== undefined && !(trial.costs.get(route) < BAD)) return untried;
    let best = trial.home;
    for (const [r, c] of trial.costs) if (r !== trial.home && c < trial.costs.get(trial.home) * .6 && (best === trial.home || c < trial.costs.get(best))) best = r;
    if (best === trial.home) { next = at + wait; wait = Math.min(wait * 2, AGAIN_MAX_MS); } else { next = at + AGAIN_MS; wait = AGAIN_MS; }
    trial = null; bad = 0;
    return best;
  }

  return {
    get route() { return route; },
    look({ received, missing, rtt, at }) {
      if (changing) return;   // the old connection goes on for a moment
      from ??= { received, missing, at };
      if (at - from.at < WINDOW_MS || routes.length < 2) return;
      const now = { received: received - from.received, missing: missing - from.missing, rtt };
      from = { received, missing, at };
      if (now.received < 20) return;   // nothing to judge by
      if (skip) { skip--; return; }    // every way starts slowly
      const c = cost(now);
      if (trial) {
        trial.seen.push(c);
        if (trial.seen.length < TRIAL) return;
        trial.costs.set(route, average(trial.seen)); trial.seen = [];
      } else {
        bad = c >= BAD ? bad + 1 : 0;
        if (bad < 2 || at < next) return;
        trial = { home: route, costs: new Map([[route, c]]), seen: [] };
      }
      const to = choose(at);
      changing = to !== route;
      return changing ? to : undefined;
    },
    moved(to) { route = to; from = undefined; skip = 1; changing = false; },
    /** That way doesn't connect. Gives the next one to try, if any. */
    stuck(to, at) {
      changing = false;
      if (!trial) return;
      trial.costs.set(to, Infinity);
      const other = choose(at);
      changing = other !== route;
      return changing ? other : undefined;
    },
    /** The picture had stopped, and any way at all is good. */
    reset(to) { route = routes.includes(to) ? to : routes[0]; from = undefined; skip = 1; trial = null; bad = 0; next = 0; changing = false; },
  };
}

/** The best way to each camera, kept in this browser for a day of matches. */
export function createMemory(store, now = Date.now) {
  const key = stream => `way:${stream}`;
  return {
    get(stream, scope = '') { try { const { route, at, context = '' } = JSON.parse(store.getItem(key(stream))); return context === scope && now() - at < KEEP_MS ? route : ''; } catch { return ''; } },
    set(stream, route, context = '') { try { if (route) store.setItem(key(stream), JSON.stringify({ route, at: now(), context })); else store.removeItem(key(stream)); } catch { /* Storage is optional. */ } },
  };
}
