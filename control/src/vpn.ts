import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { FastifyReply } from 'fastify';
import type { Ctx } from './app.js';
import type { Player } from './db.js';

/** One place for time zones: a Hong Kong SIM works in Shenzhen. */
const CHINA = ['CN', 'HK', 'MO', 'TW'];
const SEEN_MS = 20_000;   // a page that waits for the VPN to go asks every few seconds

/** Not on the internet: this machine, a home or office network, a provider's inner one. */
const LOCAL = /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./;

/** The address as a number: all of an IPv4 one, or the first 48 bits of an IPv6 one. */
function parse(ip: string): [table: 0 | 1, n: number] | undefined {
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(ip)?.slice(1).map(Number);
  if (v4) return v4.every(x => x < 256) && !LOCAL.test(v4.join('.') + '.') ? [0, v4.reduce((n, x) => n * 256 + x, 0)] : undefined;
  if (!/^[0-9a-f:]{2,39}$/i.test(ip) || !ip.includes(':')) return;
  const [head = '', tail = ''] = ip.split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return groups.length === 8 ? [1, groups.slice(0, 3).reduce((n, x) => n * 65536 + parseInt(x || '0', 16), 0)] : undefined;
}

/** Address data that ships with the server (networks/README.md), so that no player's address is sent anywhere to be looked up. */
export function loadNetworks(file = new URL('../networks/networks.bin.gz', import.meta.url)) {
  const raw = gunzipSync(readFileSync(file)), numbers = new Float64Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~7)));
  let at = 0;
  const table = () => { const n = numbers[at]!, t = { from: numbers.subarray(at + 1, at + 1 + n), to: numbers.subarray(at + 1 + n, at + 1 + 2 * n) }; at += 1 + 2 * n; return t; };
  const vpn = [table(), table()], places = [table(), table()], split = at * 8 + 2 * (places[0]!.from.length + places[1]!.from.length),
    letters = raw.toString('latin1', at * 8, split), listed = JSON.parse(raw.toString('latin1', split)) as Record<string, string[]>;
  const find = (t: ReturnType<typeof table>, n: number) => {
    let lo = 0, hi = t.from.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (t.from[mid]! <= n) lo = mid + 1; else hi = mid; }
    return lo && t.to[lo - 1]! >= n ? lo - 1 : -1;
  };
  // By clock, not by name: a phone in Shanghai set to Singapore, or a laptop to Taipei, shows the same time and says nothing about a VPN.
  const HOUR = 3600_000, clocks = new Map<string, string | undefined>();
  let hour = 0;
  /** What a clock in this zone is off by at the moment, as text. Summer time moves it. */
  function clock(zone: string, now: number) {
    if (hour !== Math.floor(now / HOUR) || clocks.size > 1000) { hour = Math.floor(now / HOUR); clocks.clear(); }
    if (!clocks.has(zone)) {
      let off: string | undefined;
      try { off = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(now).find(x => x.type === 'timeZoneName')?.value; } catch { /* no such zone */ }
      clocks.set(zone, off);
    }
    return clocks.get(zone);
  }
  const country = (ip: string) => {
    const a = parse(ip), i = a ? find(places[a[0]]!, a[1]) : -1, start = (a?.[0] ? places[0]!.from.length : 0) + i;
    return i < 0 ? undefined : letters.slice(start * 2, start * 2 + 2);
  };
  return {
    country,
    /** Belongs to a VPN, a privacy relay, Tor or a company that rents out servers: not to somebody's home, school or phone. */
    hidden(ip: string) { const a = parse(ip); return !!a && find(vpn[a[0]]!, a[1]) >= 0; },
    /** In a country whose clocks all differ from the device's. False when either is unknown. */
    away(ip: string, zone: unknown, now = Date.now()) {
      if (typeof zone !== 'string' || zone.length > 64 || !zone.includes('/') || zone.startsWith('Etc/')) return false;
      const own = clock(zone, now), there = country(ip);
      const known = there ? (CHINA.includes(there) ? CHINA : [there]).flatMap(c => listed[c] ?? []) : [];
      return !!own && known.length > 0 && known.every(z => clock(z, now) !== own);
    },
  };
}
let networks: ReturnType<typeof loadNetworks> | undefined;

const SETTING = 'vpn';
/** What a player who must turn one off is told. `country`: where they seem to be, when that is known. */
export interface Vpn { country: string | null }
/** Keeps players from connecting through a VPN. What it learns stays in memory, and no address is kept. */
export function createVpn(ctx: () => Ctx) {
  const zones = new Map<string, string>(), seen = new Map<string, { at: number; country: string | null }>();
  const blocks = () => ctx().db.setting(SETTING) !== 'off';
  /** What this connection looks like, whoever it is. */
  function look(ip: string, zone?: unknown) {
    networks ??= loadNetworks();
    return { on: networks.hidden(ip) || networks.away(ip, zone), country: networks.country(ip) ?? null };
  }
  return {
    blocks, look,
    setBlock(on: boolean) { ctx().db.setSetting(SETTING, on ? 'on' : 'off'); },
    /** Whether this player must turn one off first. `zone`: the device's time zone, when the page sends it. */
    on(p: Player, ip: string, zone?: unknown): Vpn | null {
      if (typeof zone === 'string' && zone.length <= 64) zones.set(p.id, zone);
      if (!blocks() || p.vpnOk) return null;
      const { on, country } = look(ip, zones.get(p.id));
      if (!on) { seen.delete(p.id); return null; }
      seen.set(p.id, { at: Date.now(), country });
      return { country };
    },
    summary(p: Player): { state: 'on' | 'allowed'; country: string | null } | null {
      if (!blocks()) return null;
      const s = seen.get(p.id);
      return p.vpnOk ? { state: 'allowed', country: null } : s && Date.now() - s.at < SEEN_MS ? { state: 'on', country: s.country } : null;
    },
    forget(id: string) { zones.delete(id); seen.delete(id); },
  };
}
/**
 * The answer to a player who is on one. A browser keeps using the connection it has, and one that was opened through a VPN goes on
 * through it after the VPN is off, so the player would never get past. `X-Reconnect` makes Caddy close it (deploy/Caddyfile).
 */
export function vpnOn(reply: FastifyReply, vpn: Vpn) { return reply.code(403).header(RECONNECT, '1').send({ error: 'Turn off your VPN.', vpn }); }
export const RECONNECT = 'x-reconnect';
