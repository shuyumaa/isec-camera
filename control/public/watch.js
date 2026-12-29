// Plays one camera over WebRTC, straight from the player's browser.
import { packetDelta, selectedPath } from './transport.js';
import { checkedSdp, isDirectOnly, connection, iceGathered, preferCodecs, ways } from './player-core.js';

// GAP_MS without a single packet means that the way is broken. A camera sends some thirty a second or more.
const FIRST_FRAME_MS = 15_000, STALL_MS = 5000, LOST_MS = 3000, GAP_MS = 1200, HEAL_MS = 9000, RENEW_MS = 7000;
export const HOLD_MS = 250;
const LOOK_MS = 4000, GOOD_MS = 60_000;

/** Posts a viewer's offer. The caller must end the returned session with endSession(). Errors carry the HTTP status. */
async function openSession(url, token, offer, signal = AbortSignal.timeout(12000), query = '') {
  const r = await fetch(url + (query && `?${query}`), { method: 'POST', signal, redirect: 'error', credentials: 'omit',
    headers: { 'content-type': 'application/sdp', authorization: `Bearer ${token}` }, body: offer });
  if (r.status !== 201) throw Object.assign(new Error(`server said ${r.status}`), { status: r.status });
  const at = new URL(r.headers.get('location') ?? '', location.href);
  if (at.origin !== location.origin || !at.pathname.startsWith(url + '/')) throw new Error('Invalid session location');
  try { return { session: at.href, sdp: await r.text() }; }
  catch (e) { endSession(at.href, token); throw e; }
}

/** The same view by another way, or in another size. Gives the answer, or throws and leaves the view as it was. */
async function renewSession(session, token, offer, signal, query = '') {
  const r = await fetch(session + (query && `?${query}`), { method: 'PATCH', signal, redirect: 'error', credentials: 'omit',
    headers: { 'content-type': 'application/sdp', authorization: `Bearer ${token}` }, body: offer });
  if (r.status !== 200) throw Object.assign(new Error(`server said ${r.status}`), { status: r.status });
  return r.text();
}

function endSession(session, token) {
  fetch(session, { method: 'DELETE', redirect: 'error', headers: { authorization: `Bearer ${token}` }, credentials: 'omit', keepalive: true }).catch(() => {});
}

/** `#<token>` shows every camera in scope, `#<token>/<stream>` one of them, several separated by commas a team in one row, `#<token>/watched` whoever the observer watches in the game, and `#<token>/auto` whoever talks between rounds as well. * @returns {{ token: string, streams: string[], watched?: boolean, auto?: boolean } | null}
 */
export function parseLink(hash) {
  const m = /^#([\w-]{43})(?:\/(watched|auto|[a-z0-9]{12}(?:,[a-z0-9]{12}){0,5}))?$/.exec(hash);
  return m && (m[2] === 'watched' || m[2] === 'auto' ? { token: m[1], streams: [], watched: true, ...(m[2] === 'auto' ? { auto: true } : {}) } : { token: m[1], streams: m[2]?.split(',') ?? [] });
}

/**
 * A lost packet is sent again, which takes a round trip or two. Holding the picture back that long hides the gap, but delays it, so
 * this asks for it only on a network that loses packets. `received` and `missing` so far; gives the ms to hold.
 */
export function createHold() {
  let ms = 0, from, good = 0;
  return ({ received, missing, at }) => {
    from ??= { received, missing, at };
    if (at - from.at < LOOK_MS) return ms;
    const lost = Math.max(0, missing - from.missing);
    const share = lost / Math.max(received - from.received + lost, 100);
    good = share < .01 ? good + at - from.at : 0;
    from = { received, missing, at };
    if (share >= .02) ms = HOLD_MS; else if (good >= GOOD_MS) ms = 0;
    return ms;
  };
}

/** For a video that is already playing. A hidden page decodes but presents nothing, so do not wait for long. */
export const firstFrame = video => /** @type {Promise<void>} */ (new Promise(resolve => {
  if (!video.requestVideoFrameCallback) return resolve();
  video.requestVideoFrameCallback(() => resolve());
  setTimeout(resolve, 1000);
}));

/**
 * Resolves with { close } once frames arrive and rejects if they do not. After that, onFail is called once if the
 * picture stops, with `held` on the error if its last frame may stay until there is another. Aborting `signal` closes the view at
 * any point, including one whose answer is still on its way. `small()` says whether a small picture will do, and may change its mind.
 * `route` is the way to take, `router` judges it, and `onRoute` gets the way it wants instead. A browser doesn't leave a way that still
 * works a little, so that takes a new connection, which names the `id` of the old one as `instead`.
 */
export function watch({ url, token, ice, video, signal, onFail = undefined, onPeer = undefined, onMetrics = undefined, small = () => false, route = '', router = undefined, onRoute = undefined, instead = undefined }) {
  return new Promise((resolve, reject) => {
    const started = performance.now(), cancel = () => new DOMException('aborted', 'AbortError');
    if (signal?.aborted) return reject(cancel());
    if (isDirectOnly(ice)) route = '';
    const pc = connection(ice, route), request = new AbortController();
    onPeer?.(pc);
    let media, session, closed = false, playing = false, frames = 0, lost = 0, moved = performance.now(), held = 0;
    let size = small(), busy = false, packets = 0, heard = 0, healing = 0, renews = true, asked = -STALL_MS;
    let previous, arrived = 0, missed = 0, audio = 0, audible = -Infinity, firstFrameMs, stalled = false, stalls = 0, checked = -1;
    const hold = createHold();

    /** Gives the place back. */
    function end() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      pc.close();
      request.abort();   // an offer nobody has answered yet gives its place back
      if (session) endSession(session, token);
    }
    function cleanup() {
      end();
      signal?.removeEventListener('abort', close);
      if (media && video.srcObject === media) video.srcObject = null;
    }
    function close() { cleanup(); if (!playing) reject(cancel()); }
    /** `held`: the network's doing, so the last frame may stay up until this is aborted. */
    function fail(error, held = false) {
      if (closed) return;
      if (!instead) router?.reset('');
      if (!playing) { cleanup(); return reject(error); }
      if (held) end(); else cleanup();
      onFail?.(Object.assign(error, { held }));
    }

    /** Agrees on the view again while it plays. False if that didn't work, which changes nothing. */
    async function renew(restart) {
      if (busy || closed || !renews) return false;
      busy = true; asked = performance.now();
      const want = small(), query = `${new URLSearchParams(want ? { small: '1' } : {})}`;
      try {
        if (restart) { pc.setConfiguration(ways(ice)); pc.restartIce(); }
        await pc.setLocalDescription();
        await iceGathered(pc, restart);
        const sdp = await renewSession(session, token, checkedSdp(ice, pc.localDescription.sdp), AbortSignal.any([request.signal, AbortSignal.timeout(RENEW_MS)]), query);
        if (closed) return false;
        await pc.setRemoteDescription({ type: 'answer', sdp: checkedSdp(ice, sdp) });
        size = want;
        return true;
      } catch (e) {
        if (e.status === 409 || e.status === 404) renews = false;   // a player's page from before this existed, or one that lost the view
        if (!closed && pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
        return false;
      } finally { busy = false; }
    }
    /** Nothing comes any more. The old way may be gone, so take any that works. */
    async function heal(now) {
      healing = now;
      if (await renew(true)) router?.reset(''); else healing = 0;
    }

    async function check() {
      const at = performance.now(), receiver = pc.getTransceivers()[0]?.receiver;
      const stats = await (pc.getStats ? pc.getStats() : receiver?.getStats())?.catch(() => null);
      if (closed || at <= checked) return;
      checked = at;
      // When the other side hangs up, only the transport says so at once.
      const state = receiver?.transport?.state === 'closed' ? 'closed' : pc.connectionState;
      const now = performance.now();
      const { route: path, rtt } = selectedPath(stats);
      if (isDirectOnly(ice) && path === 'Relayed') return fail(Object.assign(new Error('Relay blocked'), { name: 'DirectPathError' }));
      let decoded = frames, got = 0, any, loss = null;
      stats?.forEach(r => {
        if (r.type === 'transport' && Number.isFinite(r.packetsReceived)) any = (any ?? 0) + r.packetsReceived;
        if (r.type !== 'inbound-rtp') return;
        got += r.packetsReceived ?? 0;
        if (r.kind === 'audio') {
          const samples = Math.max(0, (r.totalSamplesReceived ?? 0) - (r.concealedSamples ?? 0));
          if (samples > audio && r.packetsReceived > 0) audible = now;
          audio = samples;
          return;
        }
        if (r.framesDecoded === undefined) return;
        decoded = r.framesDecoded;
        const delta = packetDelta(previous, r);
        previous = { ssrc: r.ssrc, id: r.id, packetsReceived: r.packetsReceived, packetsLost: r.packetsLost };
        if (delta) { arrived += delta.received; missed += delta.missing; loss = delta.loss; }
        const ms = hold({ received: arrived, missing: missed, at: now });
        if (ms !== held) { held = ms; receiver.jitterBufferTarget = ms || null; receiver.playoutDelayHint = ms ? ms / 1000 : null; }
      });
      any ??= got;   // with the sound's: a camera that a phone has paused is no broken connection
      if (any !== packets || !heard) { packets = any; heard = now; }
      if (decoded > 0 && decoded !== frames && session) {
        frames = decoded; moved = now; stalled = false; if (now - healing > 1000) healing = 0;
        if (!playing) { firstFrameMs = Math.round(now - started); playing = true; resolve({ close, id: session.split('/').at(-1) }); }
      }
      if (playing && !stalled && now - moved >= GAP_MS) { stalled = true; stalls++; }
      const sound = now - audible < GAP_MS, picture = playing && !stalled;
      onMetrics?.({ route: path, firstFrameMs, stalls, loss, sound, picture,
        ready: state === 'connected' && path !== 'Unknown' && picture && sound });
      lost = state === 'disconnected' ? lost || now : 0;
      if (state === 'closed') return fail(new Error('no picture'));
      if (playing && !healing && !busy && renews && (state === 'failed' || now - heard >= GAP_MS) && now - moved < STALL_MS && now - asked > STALL_MS) heal(now);
      if (healing ? now - moved >= HEAL_MS : state === 'failed' || (lost && now - lost >= LOST_MS) || now - moved >= (playing ? STALL_MS : FIRST_FRAME_MS)) return fail(!playing && !session ? new DOMException('Offer timed out', 'TimeoutError') : new Error('no picture'), true);
      if (!playing || busy || healing) return;
      const to = router?.look({ received: arrived, missing: missed, rtt, at: now });
      if (to !== undefined) onRoute(to); else if (small() !== size && now - asked > STALL_MS) renew(false);
    }
    const timer = setInterval(check, 500);
    signal?.addEventListener('abort', close);

    (async () => {
      preferCodecs(pc.addTransceiver('video', { direction: 'recvonly' }), RTCRtpReceiver);
      pc.addTransceiver('audio', { direction: 'recvonly' });
      // One stream for both, so that the voice stays with the lips. A player page from before mics sends no sound.
      pc.ontrack = e => { if (media) media.addTrack(e.track); else video.srcObject = media = new MediaStream([e.track]); };
      await pc.setLocalDescription();
      await iceGathered(pc);
      if (closed) return;
      moved = performance.now();   // the server gives up first, and says why
      const query = new URLSearchParams({ ...(route ? { route } : {}), ...(size ? { small: '1' } : {}), ...(instead ? { instead } : {}) });
      const answer = await openSession(url, token, checkedSdp(ice, pc.localDescription.sdp), request.signal, `${query}`);
      if (closed) return endSession(answer.session, token);
      session = answer.session;
      moved = performance.now();   // connecting gets its full time however long the player took
      await pc.setRemoteDescription({ type: 'answer', sdp: checkedSdp(ice, answer.sdp) });
    })().catch(fail);
  });
}
