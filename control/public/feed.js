// Keeps one camera's picture up. No DOM: `open` starts an attempt and owns its <video>.
const HELD_MS = 10_000, PAUSE_MAX_MS = 5000;

/**
 * `open({ signal, onFail })` resolves once its picture shows and rejects, or calls onFail, when it breaks. Aborting
 * `signal` must remove everything the attempt made. `onState` gets 'offline', 'connecting', 'retrying' or 'playing',
 * and the last error for as long as there is no picture.
 */
export function createFeed({ open, onState, now = () => performance.now() }) {
  let live = false, version, current, timer = 0, failures = 0, reason;

  function halt() {
    clearTimeout(timer); timer = 0; failures = 0; reason = undefined;
    const old = current;
    current = undefined;
    old?.stop.abort();
  }
  function offline() { halt(); onState('offline'); }

  function connect() {
    timer = 0;
    const attempt = current = { stop: new AbortController(), since: undefined };
    const onFail = error => failed(attempt, error);
    onState('connecting', reason);
    open({ signal: attempt.stop.signal, onFail }).then(() => {
      if (attempt !== current) return;
      attempt.since = now(); reason = undefined;
      onState('playing');
    }, onFail);
  }

  function failed(attempt, error) {
    if (attempt !== current) return;
    const held = now() - attempt.since >= HELD_MS;   // false for one that never showed a picture
    current = undefined;
    attempt.stop.abort();
    if (!live) return offline();
    reason = error;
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
    playing: () => current?.since !== undefined,
    stop: halt,
  };
}
