// Decides which path one camera's picture comes by. No DOM: `open` starts an attempt and owns its <video>.
const RANK = ['direct', 'relay', 'hls'];
const HELD_MS = 10_000, PROBE_MS = 15_000, PROBE_MAX_MS = 120_000, PAUSE_MAX_MS = 5000;

/**
 * `open(path, { signal, onFail })` resolves once its picture shows and rejects, or calls onFail, when it breaks.
 * Aborting `signal` must remove everything the attempt made. A new picture lies over the old one until that is
 * aborted, so an upgrade has no gap. `onState` gets 'offline', 'connecting', 'retrying' or 'playing' with the path.
 */
export function createFailover({ open, onState, now = () => performance.now() }) {
  let paths = [], held;                 // held: the last path that lasted
  let main, probe;                      // { path, stop, since }; since is unset until the picture shows
  const tried = new Set();              // failed since the last pause
  let pauses = 0, pause = 0;
  let round = [], wait = PROBE_MS, timer = 0, eager = false;   // background probes of better paths

  const shows = a => a?.since !== undefined;
  const lasted = a => shows(a) && now() - a.since >= HELD_MS;
  const better = path => paths.filter(p => RANK.indexOf(p) < RANK.indexOf(path));

  function attempt(path) {
    const a = { path, stop: new AbortController(), since: undefined };
    const onFail = () => failed(a);
    open(path, { signal: a.stop.signal, onFail }).then(() => playing(a), onFail);
    return a;
  }

  function playing(a) {
    if (a !== main && a !== probe) return;
    const old = a === probe ? main : null;
    a.since = now();
    if (a === probe) { main = a; probe = null; round = []; }
    else if (probe && !better(a.path).includes(probe.path)) { probe.stop.abort(); probe = null; round = []; }
    if (old) { if (lasted(old)) held = old.path; old.stop.abort(); }
    onState('playing', a.path);
    schedule();
  }

  function failed(a) {
    if (a !== main && a !== probe) return;
    a.stop.abort();
    if (a === probe) {
      probe = null;
      if (shows(main)) next(round); else tried.add(a.path);
      return;
    }
    main = null;
    clearTimeout(timer); timer = 0; round = [];
    if (lasted(a)) { held = a.path; tried.clear(); pauses = 0; wait = PROBE_MS; }
    else tried.add(a.path);
    connect();
  }

  /** With nothing playing: the path that last held, then the others, then a pause before starting over. */
  function connect() {
    clearTimeout(pause); pause = 0;
    if (!paths.length && !probe) { tried.clear(); pauses = 0; return onState('offline'); }
    const path = [held, ...paths].find(p => paths.includes(p) && !tried.has(p) && p !== probe?.path);
    if (path) main = attempt(path);
    else if (probe) { main = probe; probe = null; }
    else {
      pause = setTimeout(() => { tried.clear(); connect(); }, Math.min(1000 * 2 ** pauses++, PAUSE_MAX_MS));
      return onState('retrying');
    }
    onState('connecting');
  }

  /** While a lower path plays, the better ones are tried in the background, less and less often. */
  function schedule() {
    clearTimeout(timer); timer = 0;
    if (!probe && shows(main) && better(main.path).length) timer = setTimeout(() => {
      if (eager) wait = PROBE_MS; else wait = Math.min(wait * 2, PROBE_MAX_MS);
      eager = false;
      next(better(main.path));
    }, eager ? 0 : wait);
  }
  function next([path, ...rest]) {
    round = rest;
    if (path) probe = attempt(path); else schedule();
  }

  return {
    /** A view that plays outlives its path's place in the list. */
    update(list) {
      const added = list.filter(p => !paths.includes(p));
      paths = list;
      for (const p of added) tried.delete(p);
      if (!main) {
        if (!pause || !list.length || list.some(p => !tried.has(p))) connect();
      } else if (better(main.path).some(p => added.includes(p))) { eager = true; schedule(); }
    },
    playing: () => shows(main),
    stop() {
      const running = [main, probe];
      main = probe = undefined;
      clearTimeout(pause); clearTimeout(timer);
      for (const a of running) a?.stop.abort();
    },
  };
}
