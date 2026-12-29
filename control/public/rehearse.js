import { selectedPath } from './transport.js';
import { connection, connectionWarning, iceGathered, limitSender, post, preferCodecs, sending, virtualCamera } from './player-core.js';
/*
 * A try before the match: the page sends its camera to itself through this server for a few seconds, the longest way a picture may have
 * to go. The admins see how it went. setup.js loads this when it's needed, so what it says is here too.
 */
const LOOKS = 8, BLOCKED = 'Video may not get through your network. Try a phone hotspot.';
const wait = ms => new Promise(r => setTimeout(r, ms));

/** What an admin should know, worst first. What a browser doesn't tell is left out. */
export function problemsIn({ relay, available = undefined, target, loss = undefined, fps = undefined, light, mic }) {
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
    const frames = [];
    let sent, lost, available;
    for (let i = 0; i < LOOKS; i++) {
      await wait(1000);
      if (off()) return null;
      const stats = await out.getStats();
      const path = selectedPath(stats);
      if (path.available) available = path.available / 1000;
      stats.forEach(r => {
        if (r.type === 'outbound-rtp') sent = r.packetsSent;
        if (r.type === 'remote-inbound-rtp') lost = r.packetsLost;
        if (r.type === 'media-source' && i > 1 && r.framesPerSecond >= 0) frames.push(r.framesPerSecond);
      });
    }
    return { relay: true, available, loss: sent && lost > 0 ? lost / sent : 0, fps: frames.length ? frames.reduce((a, b) => a + b) / frames.length : undefined };
  } finally { out.close(); back.close(); }
}

/**
 * Starts at once. `show` gets what to say: Tally's pose, a title, and the advice, whose presence offers another try. Null: nothing was
 * learnt. `stop` ends it, because going live needs the upload for itself.
 */
export async function rehearse({ show, token, device, video, quality, light, micProblem, t, ended }) {
  let close = () => {};
  const stream = video.srcObject, track = stream?.getVideoTracks()[0], stopped = () => ended.aborted;
  if (!track) return show(null);
  ended.addEventListener('abort', () => close());
  show({ pose: 'check', title: 'Checking relay access' });
  // For the light. The page's own picture is hidden at this step, and a browser moves a picture only while it's drawn.
  const eye = Object.assign(document.createElement('video'), { muted: true, autoplay: true, playsInline: true, srcObject: stream });
  eye.setAttribute('aria-hidden', 'true'); eye.style.cssText = 'position:fixed;inset:0 auto auto 0;width:48px;opacity:0;pointer-events:none'; document.body.append(eye);
  const limits = sending(track.getSettings(), quality), send = async (path, more) => { const r = await post(path, { token, device, ...more }); if (!r.ok) throw new Error(String(r.status)); return r.body; };
  try {
    const { ice, directOnly } = await send('/api/player/test/begin');
    if (stopped()) return;
    if (directOnly) return show({ pose: 'check', title: 'Direct only. Check with your PD.' });
    show({ pose: 'check', title: 'Testing the relay' });
    const found = await measure(ice, track, limits, stopped, f => { close = f; });
    if (stopped()) return;
    if (!found) return show(null);
    const dim = light(eye), problems = problemsIn({ ...found, target: limits.kbps, light: dim, mic: !micProblem() }), { fps, available } = found;
    await send('/api/player/test', { report: { problems, width: limits.w, height: limits.h, ...(fps === undefined ? {} : { fps: Math.round(fps) }), ...(available ? { kbps: Math.round(available) } : {}), camera: virtualCamera(track.label) || undefined } });
    if (stopped()) return;
    // More light helps a slow camera too, so it's said once.
    const say = { relay: () => BLOCKED, upload: () => t('bandwidth'), network: () => t('loss'), camera: () => dim ? '' : t('dim'), light: () => t('su-l-' + dim), mic: () => t(micProblem()) };
    const advice = problems.map(k => say[k]()).filter(Boolean);
    show(advice.length ? { pose: 'oops', title: advice.length === 1 ? 'One thing to fix' : `${advice.length} things to fix`, advice } : { pose: 'cheer', title: 'Relay test passed' });
  } catch { if (!stopped()) show({ pose: 'oops', title: 'The test didn’t go through', advice: [t('offline')] }); }
  finally { eye.srcObject = null; eye.remove(); }
}
