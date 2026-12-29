// The player's side of direct views: a long poll that brings offers and says which views are still permitted.
import { checkedSdp, connection, iceGathered, isDirectOnly, limitVoice, post, ways, zone } from './player-core.js';

export const GRACE_MS = 60_000, DEAD_MS = 10_000;
const BLOCKED_MS = 5000, POLL_MS = 15_000;   // the server holds a poll for up to 10 s
const ufrag = sdp => /^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1];
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * `track()` is the current camera, `voice()` the current mic or null, and `tune(sender, small)` applies the
 * camera's encoding limits, or those for a small tile. `onViews` gets the number of
 * connected views, `onOnline` whether the server is reached. `onBlocked` runs when a viewer could not connect. `onMuted` says whether an admin has muted the mic. `onEnding`
 * gets the time left once the match is over (null: no end in sight), and `onEnd` why sharing has stopped for good.
 */
export function createSharer({ token, device, limit, track, voice = () => null, tune, onViews, onOnline, onBlocked, onEnding, onEnd, onMuted }) {
  const tab = crypto.randomUUID();
  const views = new Map();   // id → { pc, sender, voice, up, at, small, rev }. `at`: answered, and never connected since. No pc: refused, listed until the server knows.
  let run = 0, hurry = false, ice = [], poll, grace, online, shown = 0, muted = false;

  function count() {
    const n = [...views.values()].filter(v => v.up).length;
    if (n !== shown) onViews?.(shown = n);
  }
  function close(id) {
    const view = views.get(id);
    views.delete(id);
    clearTimeout(view?.dead);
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

  /** The page was asleep, or the network changed: whatever it was waiting for may be long gone. */
  function wake() { if (poll) { hurry = true; poll.abort(); } }

  async function negotiate(id, view, sdp, route) {
    const pc = view.pc = connection(ice, route);
    pc.addEventListener('connectionstatechange', () => {
      if (views.get(id) !== view) return;
      // The viewer looks for another way at once and asks for it here, so listen, on a new connection if the network has changed.
      if (pc.connectionState === 'disconnected') wake();
      clearTimeout(view.dead);
      if (pc.connectionState === 'failed') { if (!view.shown) return lost(id, 0); view.dead = setTimeout(() => { if (views.get(id) === view) lost(id, 0); }, DEAD_MS); }
      view.up = pc.connectionState === 'connected';
      if (view.up) { view.at = undefined; view.shown = true; }
      count();
    });
    await pc.setRemoteDescription({ type: 'offer', sdp: checkedSdp(ice, sdp) });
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
    await tune(view.sender, view.small);   // some browsers have no encodings to limit before this point
    if (view.voice) await view.voice.setParameters(limitVoice(view.voice.getParameters())).catch(() => {});
    await iceGathered(pc);
    return checkedSdp(ice, pc.localDescription.sdp);
  }

  /** The viewer of a view that is up wants it by another way, or in another size. It goes on meanwhile. */
  async function renew({ id, sdp, rev, route, small = false }) {
    const view = views.get(id), pc = view.pc;
    view.rev = rev;
    /** @type {{ refuse?: boolean, sdp?: string }} */
    let reply = { refuse: true };
    try {
      try { pc.setConfiguration(ways(ice, route)); } catch { /* It keeps the ways it has. The viewer's side decides. */ }
      const before = pc.remoteDescription?.sdp;
      await pc.setRemoteDescription({ type: 'offer', sdp: checkedSdp(ice, sdp) });
      await pc.setLocalDescription();
      if (small !== view.small) { view.small = small; await tune(view.sender, small); }
      await iceGathered(pc, ufrag(before) !== ufrag(sdp));
      reply = { sdp: checkedSdp(ice, pc.localDescription.sdp) };
    } catch { /* refused */ }
    if (views.get(id) === view && view.rev === rev) await post('/api/player/direct/answer', { token, id, rev, ...reply }).catch(() => {});
  }

  async function answer({ id, sdp, route, small = false, instead }) {
    // One that takes over from another only plays beside it for a moment.
    const view = { small }, full = !views.get(instead)?.pc && [...views.values()].filter(v => v.pc).length >= limit;
    views.set(id, view);   // before anything is awaited: the next poll must list it, or the offer comes again
    /** @type {{ refuse?: boolean, sdp?: string }} */
    let reply = { refuse: true };
    if (!full) {
      try { reply = { sdp: await negotiate(id, view, sdp, route) }; }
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
    if (r.body.directOnly && !isDirectOnly(r.body.ice)) { closeAll(); return; }
    if (views.size && (isDirectOnly(ice) !== isDirectOnly(r.body.ice) || ways(ice).iceTransportPolicy !== ways(r.body.ice).iceTransportPolicy)) closeAll();
    ice = r.body.ice;
    const keep = new Set(r.body.keep);
    for (const id of [...views.keys()]) if (!keep.has(id)) lost(id, BLOCKED_MS);
    for (const offer of r.body.offers) {
      const view = views.get(offer.id);
      if (!view) { if (!offer.rev) answer(offer); } else if (offer.rev && offer.rev !== view.rev && view.pc) renew(offer);
    }
    if (muted !== !!r.body.muted) onMuted?.(muted = !muted);
    onEnding?.(r.body.endsIn ?? null);
    setOnline(true);
    return 0;
  }

  async function loop(current) {
    let start = true, failures = 0;
    while (current === run) {
      const request = poll = new AbortController(), timer = setTimeout(() => request.abort(), POLL_MS);
      // The server answers at once when `have` holds an id it does not know, so the first poll need not be held.
      const have = start ? ['start'] : [...views].map(([id, v]) => v.rev ? `${id}:${v.rev}` : id);
      const r = await post('/api/player/direct', { token, device, tab, start, have, renews: true, muted, zone }, { signal: request.signal }).catch(() => null);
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
    wake, /** Gone without a word, like a device that lost its network. */ vanish: halt,
    senders: () => [...views.values()].flatMap(v => v.sender ?? []),
    voices: () => [...views.values()].flatMap(v => v.voice ?? []),
  };
}
