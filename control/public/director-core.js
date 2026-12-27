// Picks one camera for the broadcast. No DOM: unit-tested in Node.
// During a round it is whoever the observer watches. Between rounds, whoever made the last play and then whoever talks.
const TALK_MS = 600;            // less is a cough, or a word in somebody else's sentence
const SHOT_MS = 3000, LONG_MS = 12_000, PLAY_MS = 6000;
const QUIET_MS = 10_000, ROUND_MS = 8000;   // when nobody says anything, everybody gets a turn

/**
 * Takes what is going on, a few times a second, and gives the camera to show, or ''. `on`: CS2 reports. `round`: one is being played.
 * `best`: who had the last ace or clutch, if that was just now. `talking` and `live` are lists of cameras.
 */
export function createDirector() {
  let shown = '', since = 0, silent = 0, idle = 0, play = '', until = 0, playing = true;
  const talks = new Map(), seen = new Map();   // since when they talk, and when they were last shown
  const cut = (to, now) => { if (to === shown) return; if (shown) seen.set(shown, now); shown = to; since = silent = now; };

  return ({ now, on, round, watched, best, talking, live }) => {
    for (const s of talks.keys()) if (!talking.includes(s)) talks.delete(s);
    for (const s of talking) if (!talks.has(s)) talks.set(s, now);
    if (!on) { cut('', now); return shown; }
    if (round) { cut(watched, now); playing = true; idle = now; return shown; }
    if (playing) { playing = false; play = best ?? ''; until = now + PLAY_MS; idle = now; }
    if (live.includes(play) && now < until) { cut(play, now); return shown; }

    if (talking.includes(shown)) silent = now;
    if (talking.length) idle = now;
    const others = live.filter(s => s !== shown), next = () => others.sort((a, b) => (seen.get(a) ?? -1) - (seen.get(b) ?? -1))[0] ?? '';
    const ready = others.filter(s => now - (talks.get(s) ?? now) >= TALK_MS).sort((a, b) => (talks.get(a) ?? 0) - (talks.get(b) ?? 0))[0];
    const gone = shown !== '' && !live.includes(shown), age = now - since;
    if (gone) cut(ready ?? next(), now);
    else if (ready && (shown === '' || age >= LONG_MS || age >= SHOT_MS && now - silent >= TALK_MS)) cut(ready, now);
    else if (now - idle >= QUIET_MS && age >= ROUND_MS && others.length) cut(next(), now);
    return shown;
  };
}
