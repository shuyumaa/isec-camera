/*
 * What is worth a clip, from the reports CS2 sends the observer's PC (Game State Integration): an ace, and a clutch, which is a round
 * won after somebody was the last of their team against two or more.
 */
export type Moment = { kind: 'ace' | 'clutch'; steamid: string; name: string; versus?: number };
type Someone = { steamid: string; name: string; team: string; alive: boolean; kills: number };
const ACE = 5;
const obj = (v: unknown): Record<string, any> => v !== null && typeof v === 'object' ? v as Record<string, any> : {};

export function createMoments() {
  let phase = '';
  const aces = new Set<string>(), last = new Map<string, Moment>();   // last: of each team, who stood alone
  return {
    /** What has just happened, going by one report. */
    feed(body: unknown): Moment[] {
      const b = obj(body), now = String(obj(b.round).phase ?? ''), found: Moment[] = [];
      if (obj(b.map).phase !== 'live') { phase = ''; return []; }
      if (now === 'freezetime' || (now === 'live' && phase !== 'live')) { aces.clear(); last.clear(); }
      const ended = now === 'over' && phase === 'live';
      phase = now;
      if (now !== 'live' && !ended) return [];
      const all: Someone[] = Object.entries(obj(b.allplayers)).filter(([id]) => /^\d{17}$/.test(id)).map(([steamid, x]) => {
        const p = obj(x), s = obj(p.state);
        return { steamid, name: String(p.name ?? '').slice(0, 64), team: String(p.team ?? ''), alive: Number(s.health) > 0, kills: Number(s.round_kills) || 0 };
      });
      for (const p of all) if (p.kills >= ACE && !aces.has(p.steamid)) { aces.add(p.steamid); found.push({ kind: 'ace', steamid: p.steamid, name: p.name }); }
      if (ended) { const won = last.get(String(obj(b.round).win_team)); if (won) found.push(won); return found; }
      for (const [team, other] of [['T', 'CT'], ['CT', 'T']] as const) {
        const ours = all.filter(p => p.team === team), standing = ours.filter(p => p.alive), versus = all.filter(p => p.team === other && p.alive).length;
        if (ours.length > 1 && standing.length === 1 && versus > 1 && !last.has(team)) last.set(team, { kind: 'clutch', steamid: standing[0]!.steamid, name: standing[0]!.name, versus });
      }
      return found;
    },
  };
}
