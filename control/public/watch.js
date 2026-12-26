// Plays one camera over WebRTC, straight from the player's browser.
import { connection, endSession, iceGathered, openSession, preferCodecs } from './player-core.js';

const FIRST_FRAME_MS = 15_000, STALL_MS = 5000, LOST_MS = 3000;
export const HOLD_MS = 250;
const LOOK_MS = 4000, GOOD_MS = 60_000;

/** `#<token>` shows every camera in scope, `#<token>/<stream>` one of them. */
export function parseLink(hash) {
  const m = /^#([\w-]{43})(?:\/([a-z0-9]{12}))?$/.exec(hash);
  return m && { token: m[1], stream: m[2] };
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
    const share = (missing - from.missing) / Math.max(received - from.received, 100);
    good = share < .01 ? good + at - from.at : 0;
    from = { received, missing, at };
    if (share >= .02) ms = HOLD_MS; else if (good >= GOOD_MS) ms = 0;
    return ms;
  };
}

/** For a video that is already playing. A hidden page decodes but presents nothing, so do not wait for long. */
export const firstFrame = video => new Promise(resolve => {
  if (!video.requestVideoFrameCallback) return resolve();
  video.requestVideoFrameCallback(() => resolve());
  setTimeout(resolve, 1000);
});

/**
 * Resolves with { close } once frames arrive and rejects if they do not. After that, onFail is called once if the
 * picture stops. Aborting `signal` closes the view at any point, including one whose answer is still on its way.
 */
export function watch({ url, token, ice, video, signal, onFail, onPeer }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const pc = connection(ice), request = new AbortController();
    onPeer?.(pc);
    let media, session, closed = false, playing = false, frames = 0, lost = 0, moved = performance.now(), held = 0;
    const hold = createHold();

    function close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      signal?.removeEventListener('abort', aborted);
      pc.close();
      request.abort();   // an offer nobody has answered yet gives its place back
      if (media && video.srcObject === media) video.srcObject = null;
      if (session) endSession(session, token);
    }
    function fail(error) {
      if (closed) return;
      close();
      if (playing) onFail?.(); else reject(error);
    }
    function aborted() { close(); reject(new Error('aborted')); }

    async function check() {
      const receiver = pc.getTransceivers()[0]?.receiver, stats = await receiver?.getStats().catch(() => null);
      if (closed) return;
      // When the other side hangs up, only the transport says so at once.
      const state = receiver?.transport?.state === 'closed' ? 'closed' : pc.connectionState;
      const now = performance.now();
      let decoded = frames;
      stats?.forEach(r => {
        if (r.type !== 'inbound-rtp') return;
        decoded = r.framesDecoded ?? 0;
        const ms = hold({ received: r.packetsReceived ?? 0, missing: r.nackCount ?? 0, at: now });
        if (ms !== held) { held = ms; receiver.jitterBufferTarget = ms || null; receiver.playoutDelayHint = ms ? ms / 1000 : null; }   // the second is for an older OBS
      });
      if (decoded !== frames) {
        frames = decoded; moved = now;
        if (!playing) { playing = true; resolve({ close }); }
      }
      lost = state === 'disconnected' ? lost || now : 0;
      if (state === 'failed' || state === 'closed' || (lost && now - lost >= LOST_MS) || now - moved >= (playing ? STALL_MS : FIRST_FRAME_MS)) fail(new Error('no picture'));
    }
    const timer = setInterval(check, 500);
    signal?.addEventListener('abort', aborted);

    (async () => {
      preferCodecs(pc.addTransceiver('video', { direction: 'recvonly' }), RTCRtpReceiver);
      pc.addTransceiver('audio', { direction: 'recvonly' });
      // One stream for both, so that the voice stays with the lips. A player page from before mics sends no sound.
      pc.ontrack = e => { if (media) media.addTrack(e.track); else video.srcObject = media = new MediaStream([e.track]); };
      await pc.setLocalDescription();
      await iceGathered(pc);
      if (closed) return;
      moved = performance.now();   // the server gives up first, and says why
      const answer = await openSession(url, token, pc.localDescription.sdp, request.signal);
      if (closed) return endSession(answer.session, token);
      session = answer.session;
      moved = performance.now();   // connecting gets its full time however long the player took
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    })().catch(fail);
  });
}
