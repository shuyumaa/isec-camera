// Board logic without DOM. Unit-tested in Node.
// What the player's page says is holding the picture back.
const SLOW = { camera: 'Slow camera', upload: 'Slow upload', device: 'Slow device', network: 'Unstable network' };
export function feedStatus(live, now, check, vpn) {
  if (!live && vpn?.state === 'on') return { label: 'VPN on', kind: 'offline', attention: true, warn: true };
  if (!live && check === 'review') return { label: 'Needs a check', kind: 'offline', attention: true, warn: true };
  if (!live && check === 'refused') return { label: 'Refused', kind: 'offline', attention: true, warn: true };
  if (!live) return { label: 'Offline', kind: 'offline', attention: false };
  const issue = label => ({ label, kind: 'issue', attention: true });
  if (live.width && Math.min(live.width, live.height) < 240) return issue(SLOW[live.why] ?? 'Low resolution');
  if (live.fps > 0 && live.fps < 20) return issue(SLOW[live.why] ?? 'Low frame rate');
  if (live.why === 'network') return issue(SLOW.network);
  if (!live.width && now - live.since >= 15_000) return issue('No picture data');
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
    const status = feedStatus(p.live, now, p.check, p.vpn);
    const matches = { all: true, live: !!p.live, offline: !p.live, attention: status.attention };
    for (const key in matches) if (matches[key]) counts[key]++;
    if (matches[filter]) visible.push({ p, status });
  }
  return { counts, visible };
}
