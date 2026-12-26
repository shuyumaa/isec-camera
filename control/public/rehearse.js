import { connection, connectionWarning, iceGathered, limitSender, post, preferCodecs, sending, virtualCamera } from './player-core.js';
/*
 * A try before the match: the page sends its camera to itself through this server for a few seconds, the longest way a picture may have
 * to go. The admins see how it went. setup.js loads this when it's needed, so what it says is here too.
 */
const LOOKS = 8, SAY = {
  'test-run': 'Testing your camera and network…', 'test-ok': 'Your camera and network work.', 'test-late': 'The test didn’t go through. Check your network.',
  'test-relay': 'Video may not get through your network. Try a phone hotspot.',
};
const wait = ms => new Promise(r => setTimeout(r, ms));

/** What an admin should know, worst first. What a browser doesn't tell is left out. */
export function problemsIn({ relay, available, target, loss, fps, light, mic }) {
  return [['relay', !relay], ['upload', connectionWarning(available, target)], ['network', loss > .03], ['camera', fps > 0 && fps < 20], ['light', light], ['mic', !mic]]
    .filter(([, bad]) => bad).map(([name]) => name);
}

/** Null when the camera closed or `stopped()` meanwhile, so there is nothing to tell. */
async function measure(ice, track, limits, stopped, ending) {
  const out = connection(ice, 'relay'), back = connection(ice, 'relay'), off = () => stopped() || track.readyState === 'ended';
  ending(() => { out.close(); back.close(); });
  try {
    const way = out.addTransceiver(track, { direction: 'sendonly' });
    preferCodecs(way, RTCRtpSender);
    await out.setLocalDescription(); await iceGathered(out);
    await back.setRemoteDescription(out.localDescription);
    await back.setLocalDescription(); await iceGathered(back);
    await out.setRemoteDescription(back.localDescription);
    for (let i = 0; i < 50 && out.connectionState !== 'connected'; i++) {
      if (off()) return null;
      if (out.connectionState === 'failed') break;
      await wait(200);
    }
    if (out.connectionState !== 'connected') return { relay: false };
    await limitSender(way.sender, limits);
    let sent, lost, available, frames = [];
    for (let i = 0; i < LOOKS; i++) {
      await wait(1000);
      if (off()) return null;
      (await out.getStats()).forEach(r => {
        if (r.type === 'outbound-rtp') sent = r.packetsSent;
        if (r.type === 'remote-inbound-rtp') lost = r.packetsLost;
        if (r.type === 'media-source' && i > 1 && r.framesPerSecond >= 0) frames.push(r.framesPerSecond);
        if (r.type === 'candidate-pair' && r.nominated && r.availableOutgoingBitrate) available = r.availableOutgoingBitrate / 1000;
      });
    }
    return { relay: true, available, loss: sent && lost > 0 ? lost / sent : 0, fps: frames.length ? frames.reduce((a, b) => a + b) / frames.length : undefined };
  } finally { out.close(); back.close(); }
}

/** Starts at once. `root` shows how it goes, and `stop` ends it: going live needs the upload for itself. */
export function rehearse({ root, token, device, video, quality, light, micProblem, t }) {
  let run = 0, close = () => {};
  const p = (text, cls = '') => Object.assign(document.createElement('p'), { textContent: text, className: cls });
  const again = () => Object.assign(document.createElement('button'), { type: 'button', className: 'btn secondary', textContent: t('su-again'), onclick: start });
  async function start() {
    const mine = ++run, stopped = () => mine !== run, track = video.srcObject?.getVideoTracks()[0];
    if (!track) return root.replaceChildren();
    root.replaceChildren(p(SAY['test-run'], 'muted'));
    // For the light. The page's own picture is hidden at this step, and a browser moves a picture only while it's drawn.
    const eye = Object.assign(document.createElement('video'), { muted: true, autoplay: true, playsInline: true, srcObject: video.srcObject });
    eye.setAttribute('aria-hidden', 'true'); eye.style.cssText = 'position:fixed;inset:0 auto auto 0;width:48px;opacity:0;pointer-events:none'; document.body.append(eye);
    const limits = sending(track.getSettings(), quality());
    let found;
    try {
      const begun = await post('/api/player/test/begin', { token, device });
      if (stopped()) return;
      if (!begun.ok) throw new Error(String(begun.status));
      found = await measure(begun.body.ice, track, limits, stopped, f => { close = f; });
      if (stopped()) return;
      if (!found) return root.replaceChildren();
      const dim = light(eye), problems = problemsIn({ ...found, target: limits.kbps, light: dim, mic: !micProblem() }), { fps, available } = found;
      const sent = await post('/api/player/test', { token, device, report: { problems, width: limits.w, height: limits.h, ...(fps === undefined ? {} : { fps: Math.round(fps) }), ...(available ? { kbps: Math.round(available) } : {}), camera: virtualCamera(track.label) || undefined } });
      if (stopped()) return;
      if (!sent.ok) throw new Error(String(sent.status));
      // More light helps a slow camera too, so it's said once.
      const say = { relay: () => SAY['test-relay'], upload: () => t('bandwidth'), network: () => t('loss'), camera: () => dim ? '' : t('dim'), light: () => t('su-l-' + dim), mic: () => t(micProblem()) };
      root.replaceChildren(...problems.length ? [...problems.map(k => say[k]()).filter(Boolean).map(x => p(x)), again()] : [p(SAY['test-ok'], 'done')]);
    } catch { if (!stopped()) root.replaceChildren(p(SAY['test-late']), again()); }
    finally { eye.srcObject = null; eye.remove(); }
  }
  start();
  return { stop() { run++; close(); root.replaceChildren(); } };
}
