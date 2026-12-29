// Keep all ICE addresses and identifiers inside this page. Nominated pairs can be stale.
export function selectedPath(stats) {
  const routes = [];
  let rtt, available;
  stats?.forEach(t => {
    if (t.type !== 'transport' || t.dtlsState === 'closed') return;
    const pair = stats.get(t.selectedCandidatePairId);
    const types = [pair?.localCandidateId, pair?.remoteCandidateId].map(id => stats.get(id)?.candidateType);
    routes.push(types.includes('relay') ? 'Relayed' : types.every(x => ['host', 'srflx', 'prflx'].includes(x)) ? 'Direct' : 'Unknown');
    if (pair?.currentRoundTripTime != null) rtt = Math.max(rtt ?? 0, pair.currentRoundTripTime);
    if (pair?.availableOutgoingBitrate != null) available = Math.min(available ?? Infinity, pair.availableOutgoingBitrate);
  });
  return { route: routes.includes('Relayed') ? 'Relayed' : routes.length && routes.every(x => x === 'Direct') ? 'Direct' : 'Unknown', rtt, available };
}

export function packetDelta(before, after) {
  if (!before || before.ssrc !== after.ssrc || before.id !== after.id) return null;
  const received = after.packetsReceived - before.packetsReceived;
  // packetsLost can go down as late packets arrive. A new source starts a new interval.
  const missing = Math.max(0, after.packetsLost - before.packetsLost);
  if (received < 0 || !Number.isFinite(received + missing)) return null;
  return { received, missing, loss: received + missing ? missing / (received + missing) : null };
}

/** Independent counters per sender and SSRC, including audio. Reports a total only for complete intervals. */
export function trackUpload() {
  let previous = new Map();
  return samples => {
    const next = new Map(), paths = [];
    let rate = 0, complete = samples.length > 0, loss;
    for (const { sender, stats } of samples) {
      const counters = new Map();
      paths.push(selectedPath(stats).route);
      stats?.forEach(r => {
        if (r.type === 'remote-inbound-rtp' && r.kind === 'video' && r.fractionLost >= 0 && r.fractionLost <= 1)
          loss = Math.max(loss ?? 0, r.fractionLost);
        if (r.type !== 'outbound-rtp' || r.active === false) return;
        const id = r.ssrc ?? r.id, old = previous.get(sender)?.get(id);
        counters.set(id, { timestamp: r.timestamp, bytesSent: r.bytesSent });
        if (!old || !(r.timestamp > old.timestamp) || !(r.bytesSent >= old.bytesSent)) complete = false;
        else rate += 8 * (r.bytesSent - old.bytesSent) / (r.timestamp - old.timestamp);
      });
      if (!counters.size) complete = false;
      next.set(sender, counters);
    }
    previous = next;
    const relay = paths.includes('Relayed') ? true : paths.length && paths.every(x => x === 'Direct') ? false : undefined;
    return { kbps: complete ? Math.round(rate) : null, relay, loss };
  };
}

/** Keep the primary video for picture diagnostics, and include every connected sender in upload. */
export async function outgoing(sharer, from, sum) {
  const active = () => [...sharer.senders(), ...sharer.voices()].filter(s => s.track && s.transport?.state === 'connected');
  const senders = active();
  const samples = await Promise.all(senders.map(async sender => ({ sender, stats: await sender.getStats().catch(() => null) })));
  const rep = samples.find(x => x.sender === from)?.stats, current = active();
  if (!rep || current.length !== samples.length || current.some((s, i) => s !== senders[i])) return;
  let out, camera;
  rep.forEach(r => {
    if (r.type === 'outbound-rtp' && r.kind === 'video') out = r;
    if (r.type === 'media-source') camera = r.framesPerSecond;
  });
  if (out) return { out, camera, codec: rep.get(out.codecId)?.mimeType, ...sum(samples), available: selectedPath(rep).available };
}
