// A camera can be connected to MediaMTX before the PD has a playable feed.
export function feedStatus(live, now) {
  if (!live) return { label: 'Offline', kind: 'offline', attention: true };
  const starting = now - live.since < 15_000;
  const issue = label => ({ label, kind: 'issue', attention: true });
  // The server never converts video, so HLS exists for H.264 only. The live view still works.
  if (live.codec && live.codec !== 'H264') return issue(`No HLS (${live.codec})`);
  if (!live.packaging && !live.direct) return starting ? { label: 'Preparing HLS', kind: 'pending' } : issue('HLS stalled');
  if (live.width && Math.min(live.width, live.height) < 720) return issue('Low resolution');
  if (live.fps > 0 && live.fps < 20) return issue('Low frame rate');
  if (!starting && !live.width) return issue('Missing stats');
  return { label: 'Live', kind: 'live' };
}

export const stationOf = p => p.seat ? p.seat.split('-')[0] : 'manual';
// The live view reads this hash: a PD token, then the camera to show on its own.
export const liveUrl = (origin, token, stream = '') => `${origin}/grid/#${token}${stream && '/' + stream}`;
export const covers = (v, p) => !!v && (v.stream === null || v.stream === p.stream || (!!p.seat && v.stream === stationOf(p)));

export function filterPlayers(players, now, station, search, filter) {
  const query = search.trim().toLowerCase();
  const counts = { all: 0, live: 0, offline: 0, attention: 0 };
  const visible = [];
  for (const p of players) {
    if (station && station !== stationOf(p)) continue;
    if (query && ![p.name, p.team, p.seat].some(s => s?.toLowerCase().includes(query))) continue;
    const status = feedStatus(p.live, now);
    const matches = { all: true, live: !!(p.live?.packaging || p.live?.direct || (p.live?.codec && p.live.codec !== 'H264')), offline: !p.live, attention: status.attention };
    for (const key in matches) if (matches[key]) counts[key]++;
    if (matches[filter]) visible.push({ p, status });
  }
  return { counts, visible };
}
