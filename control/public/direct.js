// The player's side of direct views: a long poll that brings offers and says which views are still permitted.
import { connection, iceGathered, limitVoice, post, zone } from './player-core.js';

export const GRACE_MS = 60_000;
const BLOCKED_MS = 5000, POLL_MS = 15_000;   // the server holds a poll for up to 10 s
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * `track()` is the current camera, `voice()` the current mic or null, and `tune(sender)` applies the camera's encoding limits. `onViews` gets the number of
 * connected views, `onOnline` whether the server is reached. `onBlocked` runs when a viewer could not connect. `onEnding`
 * gets the time left once the match is over (null: no end in sight), and `onEnd` why sharing has stopped for good.
 */
export function createSharer({ token, device, limit, track, voice = () => null, tune, onViews, onOnline, onBlocked, onEnding, onEnd }) {
  const tab = crypto.randomUUID();
  const views = new Map();   // id → { pc, sender, voice, up, at }. `at`: answered, and never connected since. No pc: refused, listed until the server knows.
  let run = 0, hurry = false, ice = [], poll, grace, online, shown = 0;

  function count() {
    const n = [...views.values()].filter(v => v.up).length;
    if (n !== shown) onViews?.(shown = n);
  }
  function close(id) {
    const view = views.get(id);
    views.delete(id);
    view?.pc?.close();
    count();
    return view;
  }
  /** For a view that failed, or that its viewer gave up on after waiting: did it ever connect? */
  function lost(id, waited) { if (Date.now() - close(id)?.at >= waited) onBlocked?.(); }
  const closeAll = () => { for (const id of [...views.keys()]) close(id); };
  function setOnline(up) { if (up !== online) onOnline?.(online = up); }

  function halt() {
    run++;
    poll?.abort(); poll = undefined;
    clearTimeout(grace);
    closeAll();
  }

  async function negotiate(id, view, sdp) {
    const pc = view.pc = connection(ice);
    pc.addEventListener('connectionstatechange', () => {
      if (views.get(id) !== view) return;
      if (pc.connectionState === 'failed') return lost(id, 0);
      view.up = pc.connectionState === 'connected';
      if (view.up) view.at = undefined;
      count();
    });
    await pc.setRemoteDescription({ type: 'offer', sdp });
    const [transceiver, mic] = pc.getTransceivers(), together = globalThis.MediaStream && new MediaStream();
    transceiver.direction = 'sendonly';
    // From here a camera switch reaches this view too, so it must start with the current track.
    view.sender = transceiver.sender;
    if (together) view.sender.setStreams?.(together);
    await view.sender.replaceTrack(track());
    // Open even without a mic, so that one can be turned on later. In one stream with the picture, the viewer keeps them in step.
    if (mic) {
      mic.direction = 'sendonly';
      view.voice = mic.sender;
      if (together) mic.sender.setStreams?.(together);
      await mic.sender.replaceTrack(voice());
    }
    await pc.setLocalDescription();
    await tune(view.sender);   // some browsers have no encodings to limit before this point
    if (view.voice) await view.voice.setParameters(limitVoice(view.voice.getParameters())).catch(() => {});
    await iceGathered(pc);
    return pc.localDescription.sdp;
  }

  async function answer({ id, sdp }) {
    const view = {}, full = [...views.values()].filter(v => v.pc).length >= limit;
    views.set(id, view);   // before anything is awaited: the next poll must list it, or the offer comes again
    let reply = { refuse: true };
    if (!full) {
      try { reply = { sdp: await negotiate(id, view, sdp) }; }
      catch { view.pc?.close(); view.pc = view.sender = view.voice = undefined; }
    }
    if (views.get(id) !== view) return;
    const r = await post('/api/player/direct/answer', { token, id, ...reply }).catch(() => null);
    // Unlisted again, a view whose answer did not get through is offered once more.
    if (views.get(id) !== view) return;
    if (reply.refuse || !r?.ok) close(id); else if (!view.up) view.at = Date.now();
  }

  /** How long to wait before the next poll. */
  function handle(r) {
    const why = { 403: r?.body?.vpn ? 'vpn' : 'check', 404: 'revoked', 409: 'replaced', 410: 'over' }[r?.status];
    if (why) { halt(); onEnd(why, r.body?.vpn); return 0; }
    if (r?.status === 429) return 2000;
    if (!r?.ok || !r.body) return;
    clearTimeout(grace);
    grace = setTimeout(closeAll, GRACE_MS);   // permission can no longer be checked
    ice = r.body.ice;
    const keep = new Set(r.body.keep);
    for (const id of [...views.keys()]) if (!keep.has(id)) lost(id, BLOCKED_MS);
    for (const offer of r.body.offers) if (!views.has(offer.id)) answer(offer);
    onEnding?.(r.body.endsIn ?? null);
    setOnline(true);
    return 0;
  }

  async function loop(current) {
    let start = true, failures = 0;
    while (current === run) {
      const request = poll = new AbortController(), timer = setTimeout(() => request.abort(), POLL_MS);
      // The server answers at once when `have` holds an id it does not know, so the first poll need not be held.
      const have = start ? ['start'] : [...views.keys()];
      const r = await post('/api/player/direct', { token, device, tab, start, have, zone }, { signal: request.signal }).catch(() => null);
      clearTimeout(timer);
      if (current !== run) return;
      if (r?.ok) start = false;
      if (hurry) { hurry = false; if (!r) continue; }
      const wait = handle(r);
      if (wait === undefined) setOnline(false);
      failures = wait === undefined ? failures + 1 : 0;
      if (failures || wait) await sleep(wait ?? Math.min(1000 * 2 ** (failures - 1), 4000));
    }
  }

  return {
    start() { halt(); online = undefined; loop(run); },
    stop() {
      if (!poll) return;
      halt();
      post('/api/player/direct', { token, tab, stop: true }, { keepalive: true }).catch(() => {});
    },
    /** The page was asleep: whatever it was waiting for may be long gone. */
    wake() { if (poll) { hurry = true; poll.abort(); } },
    senders: () => [...views.values()].flatMap(v => v.sender ?? []),
    voices: () => [...views.values()].flatMap(v => v.voice ?? []),
  };
}
