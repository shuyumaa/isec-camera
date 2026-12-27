// Board logic without DOM. Unit-tested in Node.
// What the player's page says is holding the picture back.
const SLOW = { camera: 'Slow camera', upload: 'Slow upload', device: 'Slow device', network: 'Unstable network' };
// What a player's own test found, worst first.
const FOUND = { relay: 'Video blocked', upload: SLOW.upload, network: SLOW.network, camera: SLOW.camera, light: 'Poor light', mic: 'No mic' };
export const foundIn = test => (test?.problems ?? []).map(k => FOUND[k]);
/** How many of a station's players are live or have tested their setup without a problem. */
export function testedOf(players, station) {
  const here = players.filter(p => p.seat?.startsWith(`M${station}-`));
  return { ok: here.filter(p => p.live || p.test && !p.test.problems.length).length, of: here.length };
}
export function feedStatus(live, now, check, vpn, test) {
  if (!live && vpn?.state === 'on') return { label: 'VPN on', kind: 'offline', attention: true, warn: true };
  if (!live && check === 'review') return { label: 'Needs a check', kind: 'offline', attention: true, warn: true };
  if (!live && check === 'refused') return { label: 'Refused', kind: 'offline', attention: true, warn: true };
  if (!live && test) { const [worst] = foundIn(test); return worst ? { label: worst, kind: 'offline', attention: true, warn: true } : { label: 'Tested', kind: 'offline', attention: false, done: true }; }
  if (!live) return { label: 'Offline', kind: 'offline', attention: false };
  const issue = label => ({ label, kind: 'issue', attention: true });
  if (live.tools) return issue('Developer tools open');
  if (live.width && Math.min(live.width, live.height) < 240) return issue(SLOW[live.why] ?? 'Low resolution');
  if (live.fps > 0 && live.fps < 20) return issue(SLOW[live.why] ?? 'Low frame rate');
  if (live.why === 'network') return issue(SLOW.network);
  if (!live.width && now - live.since >= 15_000) return issue('No picture data');
  return { label: 'Live', kind: 'live' };
}

export const stationOf = p => p.seat ? p.seat.split('-')[0] : 'manual';
// The live view reads this hash: a PD token, then the camera to show on its own.
export const liveUrl = (origin, token, stream = '') => `${origin}/grid/#${token}${stream && '/' + stream}`;
/** Players of one side of a match, or who share a team on ISEC, in the order given. One alone is no team. */
export function teamsOf(players) {
  const teams = new Map();
  for (const p of players) {
    const key = p.seat ? p.seat.slice(0, 4) : p.team && 'team ' + p.team;
    if (!key) continue;
    if (!teams.has(key)) teams.set(key, { key, name: p.team || key, players: [] });
    teams.get(key).players.push(p);
  }
  return [...teams.values()].filter(t => t.players.length > 1);
}
/** A team's row shows five. A sixth takes the place of someone hidden. */
export const ROW = 5, TEAM_MAX = 6;
export function fiveOf(feeds) {
  const on = feeds.filter(f => !f.hidden), more = feeds.filter(f => f.hidden).slice(0, Math.max(0, ROW - on.length));
  const chosen = new Set([...on.slice(0, ROW), ...more]);
  return feeds.filter(f => chosen.has(f));
}
export const teamStreams = team => team.players.slice(0, TEAM_MAX).map(p => p.stream).join(',');
export const pdUrl = (origin, token) => `${origin}/pd/#${token}`;
export const covers = (v, p) => !!v && (v.stream === null || v.stream === p.stream || (!!p.seat && v.stream === stationOf(p)));

export function filterPlayers(players, now, station, search, filter) {
  const query = search.trim().toLowerCase();
  const counts = { all: 0, live: 0, offline: 0, attention: 0 };
  const visible = [];
  for (const p of players) {
    if (station && station !== stationOf(p)) continue;
    if (query && ![p.name, p.team, p.seat].some(s => s?.toLowerCase().includes(query))) continue;
    const status = feedStatus(p.live, now, p.check, p.vpn, p.test);
    const matches = { all: true, live: !!p.live, offline: !p.live, attention: status.attention };
    for (const key in matches) if (matches[key]) counts[key]++;
    if (matches[filter]) visible.push({ p, status });
  }
  return { counts, visible };
}
