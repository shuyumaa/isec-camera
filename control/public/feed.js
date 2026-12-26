// Keeps one camera's picture up. No DOM: `open` starts an attempt and owns its <video>.
const HELD_MS = 10_000, PAUSE_MAX_MS = 5000, STILL_MS = 8000;

/**
 * `open({ signal, onFail })` resolves once its picture shows and rejects, or calls onFail, when it breaks. Aborting `signal` must
 * remove everything the attempt made. An error with `held` leaves the last frame up until the next picture, but not for long.
 * `onState` gets 'offline', 'connecting', 'retrying' or 'playing', and the last error for as long as there is no picture.
 */
export function createFeed({ open, onState, now = () => performance.now() }) {
  let live = false, version, current, next, timer = 0, failures = 0, reason, still;

  /** Takes down the last frame of a picture that broke. */
  function wipe() { clearTimeout(still?.timer); still?.stop.abort(); still = undefined; }
  function halt() {
    wipe();
    clearTimeout(timer); timer = 0; failures = 0; reason = undefined;
    const old = [current, next];
    current = next = undefined;
    for (const attempt of old) attempt?.stop.abort();
  }
  function offline() { halt(); onState('offline'); }

  function begin(attempt, how, done) {
    const onFail = error => {
      if (attempt === next) { next = undefined; attempt.stop.abort(); done?.(false); } else failed(attempt, error);
    };
    open({ ...how, signal: attempt.stop.signal, onFail }).then(() => {
      if (attempt !== current && attempt !== next) return;
      const old = attempt === next ? current : undefined;
      next = undefined; current = attempt;
      attempt.since = old?.since ?? now(); reason = undefined; wipe(); old?.stop.abort();
      done?.(true);
      onState('playing');
    }, onFail);
  }
  function connect() {
    timer = 0;
    current = { stop: new AbortController(), since: undefined };
    onState('connecting', reason);
    begin(current);
  }

  function failed(attempt, error) {
    if (attempt !== current) return;
    const held = now() - attempt.since >= HELD_MS;   // false for one that never showed a picture
    current = next; next = undefined;
    if (error?.held && live) { wipe(); still = attempt; attempt.timer = setTimeout(wipe, STILL_MS); } else attempt.stop.abort();
    if (!live) return offline();
    reason = error;
    if (current) return onState('connecting', reason);   // the one that was to take over is on its way
    if (held) { failures = 0; return connect(); }
    timer = setTimeout(connect, Math.min(1000 * 2 ** failures++, PAUSE_MAX_MS));
    onState('retrying', reason);
  }

  return {
    /** A new `version` means another camera link or player: whatever is open must not stay on screen. */
    update(feed) {
      if (version !== feed.version) halt();
      const appeared = feed.live && !live;
      live = feed.live; version = feed.version;
      if (current) return;   // a picture that plays outlives a server that lost sight of the camera
      if (!live) offline();
      else if (!timer || appeared) { clearTimeout(timer); connect(); }
    },
    /** Opens another beside the picture that plays, which goes once the new one shows. `how` goes to `open`, `done` says whether it worked. */
    swap(how, done) {
      if (next || current?.since === undefined) return done?.(false);
      begin(next = { stop: new AbortController(), since: undefined }, how, done);
    },
    playing: () => current?.since !== undefined,
    stop: halt,
  };
}
