// Board logic without DOM. Unit-tested in Node.
// What the player's page says is holding the picture back.
const SLOW = { camera: 'Slow camera', upload: 'Slow upload', device: 'Slow device', network: 'Unstable network' };
// What a player's own test found, worst first.
const FOUND = { relay: 'Video blocked', upload: SLOW.upload, network: SLOW.network, camera: SLOW.camera, light: 'Poor light', mic: 'No mic' };
export const foundIn = test => (test?.problems ?? []).map(k => FOUND[k]);
/** A program that acts as a camera can show anything. */
export const virtual = name => !name || /virtual/i.test(name) ? name : `Virtual camera: ${name}`;
/** What needs an admin besides the status. That already says the first problem. */
export const warningsOf = ({ live, test }) => [...(live ? [] : foundIn(test).slice(1)), virtual((live ?? test)?.camera)].filter(Boolean);
/** What to say about a player's place in their team on ISEC. */
export const rosterText = r => ({ benched: 'Benched', gone: 'Not on a team' })[r] ?? '';
/** What ISEC still lacks for a match, and whom it's about. */
export const missingIn = m => m.status === 'completed' ? [] : [[`${m.noPhoto.length} without a photo`, m.noPhoto], [`${m.unconfirmed.length} photo${m.unconfirmed.length > 1 ? 's' : ''} to confirm on ISEC`, m.unconfirmed]].filter(([, who]) => who.length);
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

const span = ms => { const s = Math.round(ms / 1000), m = Math.round(s / 60); return s < 60 ? `${s} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
const times = n => n === 1 ? 'Once' : `${n} times`;
/** A camera's line in the report on a match, see src/report.ts. `found`: what to look into, and nothing the other cells say. */
export function reportLine(r) {
  const why = r.trouble.filter(k => SLOW[k]).map(k => SLOW[k]);
  const found = [r.trouble.includes('gone') ? `Disconnected ${span(r.early)} before the others` : '', r.trouble.includes('breaks') ? `Connection broke ${r.repairs} times` : '',
    ...why, r.trouble.includes('slow') && !why.length ? 'Low frame rate' : ''].filter(Boolean);
  return { found: found.length || !r.trouble.length ? found : ['Disconnected'], again: !r.again ? '' : r.again === 1 ? 'Also in an earlier match' : `Also in ${r.again} earlier matches`,
    live: span(r.live), off: r.offs ? `${times(r.offs)}, ${span(r.off)}` : '–', picture: r.fps === null ? '–' : `${r.width} × ${r.height}, ${r.fps} fps`,
    speed: r.kbps === null ? '–' : rate(r.kbps),
    path: r.relay === null ? r.kbps == null ? 'Not watched' : 'Unknown' : r.relay === 0 ? 'Direct' : r.relay === 1 ? 'Through the server' : 'Both' };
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
/**
 * The board: a section for each match with its players, team by team, then everyone who is on no station. `visible` is what the filter
 * lets through, and `filtered` says that there is one. Cameras that are about to stop always show, because an admin can keep them on.
 */
export function sections(players, visible, stations, filtered) {
  const teams = teamsOf(players), of = (station, mine) => {
    const left = visible.filter(v => mine(v.p)), groups = [];
    for (const team of teams) { const rows = left.filter(v => team.players.includes(v.p)); if (rows.length) groups.push({ team, rows }); }
    const alone = left.filter(v => !teams.some(t => t.players.includes(v.p)));
    if (alone.length) groups.push({ team: null, rows: alone });
    return { key: station ? String(station.n) : 'others', station, teams: groups };
  };
  const known = new Set(stations.map(s => `M${s.n}`));
  return [...stations.map(s => of(s, p => stationOf(p) === `M${s.n}`)).filter(s => s.teams.length || !filtered || s.station.endsIn > 0), of(null, p => !known.has(stationOf(p)))].filter(s => s.station || s.teams.length);
}
const rate = k => k >= 1000 ? `${(k / 1000).toFixed(1)} Mbps` : `${k} kbps`;
export const pictureOf = l => [l.width && `${Math.min(l.width, l.height)}p`, l.fps && `${l.fps} fps`, l.kbps && rate(l.kbps)].filter(Boolean).join(', ');
/** What an admin can do next with a match on Matches. */
export const stepOf = m => m.station ? 'menu' : m.status === 'completed' ? m.report ? 'report' : '' : m.ready ? 'seat' : '';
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
