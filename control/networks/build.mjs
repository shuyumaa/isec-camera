// Makes networks.bin.gz: which addresses belong to VPNs, relays and server hosts, and the country of all others.
// Usage: node build.mjs <folder with the five npm packages named in README.md, unpacked under their own names> [--anyway]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join } from 'node:path';

const from = process.argv[2], tab = '/usr/share/zoneinfo/zone.tab';
if (!from) throw new Error('usage: node build.mjs <folder>');
const read = (...path) => readFileSync(join(from, ...path), 'utf8');

// Networks known for VPN exits that call themselves something else, or nothing at all.
const VPN = [9009, 212238, 60068, 136787, 147049, 207137, 199218, 209103, 62371, 39351, 49981, 51852, 20473, 46562, 8100, 35916, 36183, 63199, 138915, 9312, 64050, 133199, 30083, 141995, 399077];
// Internet providers for homes, phones and schools that a list of hosts names by mistake, or that a word in their name does.
const HOME = [1257, 8434, 1680, 11664, 21826, 56300, 10122, 714, 2818, 7162, 12365, 41012, 36081, 104, 12145, 396425];
const HOST = /\bvpn|hosting|\bvps\b|cloud|server|datacamp|\bcolo(cation)?\b|proxy|data ?cent(er|re)/i;
const NOT = /telecomunic|telekom|telmex|movil|colombia|colorado|universi|school|college|broadband|cable|fib(er|re)|mobile|forcepoint|zscaler|radware/i;
const CHINA = new Set(['CN', 'HK', 'MO', 'TW']);   // one place, as in vpn.ts
const RELAYS = new Set(['cloud', 'hosting', 'cdn', 'tor', 'anonymizer', 'privacy', 'relay', 'privacy-relay', 'vpn']);

const V6 = 1n << 80n;   // an IPv6 address counts by its first 48 bits, which fit in a number
const rows = text => text.split('\n').filter(Boolean).map(l => l.split(','));
const asns = new Set([...read('asn-blocklist', 'dist', 'hosting.txt').matchAll(/AS(\d+)/g)].map(m => Number(m[1])));
for (const n of VPN) asns.add(n);
for (const n of HOME) asns.delete(n);

function parse(cidr) {
  const [ip, bits] = cidr.split('/');
  if (!ip.includes(':')) {
    const start = ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
    return [4, start, start + 2 ** (32 - Number(bits ?? 32)) - 1];
  }
  const [head, tail = ''] = ip.split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t].slice(0, 3).reduce((n, x) => n * 65536 + parseInt(x, 16), 0);
  return [6, full, full + 2 ** Math.max(0, 48 - Number(bits ?? 128)) - 1];
}
/** Sorted, with neighbours and overlaps joined. */
function join1(list) {
  const out = [];
  for (const [a, b] of list.sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
const vpn = { 4: [], 6: [] }, places = { 4: [], 6: [] };
const find = (pkg, end) => join(pkg, readdirSync(join(from, pkg)).find(f => f.endsWith(end)));
for (const [v, end] of [[4, 'ipv4-num.csv'], [6, 'ipv6-num.csv']]) {
  const cut = x => v === 4 ? Number(x) : Number(BigInt(x) / V6);
  for (const [a, b, n, ...name] of rows(read(find('iptoasn-asn', end)))) {
    const who = name.join(','), asn = Number(n);
    if (asns.has(asn) || (HOST.test(who) && !NOT.test(who) && !HOME.includes(asn))) vpn[v].push([cut(a), cut(b)]);
  }
  // A country counts only where both sources name it. One goes by who registered an address and one by who announces it, and each
  // alone puts some home providers abroad, whose customers would be told to turn off a VPN they don't have.
  const [one, two] = ['geo-whois-asn-country', 'iptoasn-country'].map(pkg => rows(read(find(pkg, end))).map(([a, b, c]) => [cut(a), cut(b), c.trim()]));
  for (let i = 0, j = 0; i < one.length && j < two.length;) {
    const start = Math.max(one[i][0], two[j][0]), stop = Math.min(one[i][1], two[j][1]), c = one[i][2], last = places[v].at(-1);
    if (start <= stop && (c === two[j][2] || (CHINA.has(c) && CHINA.has(two[j][2])))) {
      if (last && last[2] === c && start <= last[1] + 1) last[1] = Math.max(last[1], stop); else if (!last || start > last[1]) places[v].push([start, stop, c]);
    }
    if (one[i][1] < two[j][1]) i++; else j++;
  }
}
const seen = new Set();
for (const [, kind, cidr] of rows(read('datacenter-ip-ranges', 'data', 'ranges.csv')).slice(1)) {
  seen.add(kind);
  if (!RELAYS.has(kind)) continue;
  const [v, a, b] = parse(cidr);
  vpn[v].push([a, b]);
}
console.log('kinds of range:', [...seen].map(k => (RELAYS.has(k) ? '+' : '-') + k).join(' '));

// Four tables: [count, starts…, ends…] as 64-bit floats. Then two letters for each country range, and each country's time zones as JSON.
const parts = [];
for (const list of [join1(vpn[4]), join1(vpn[6]), places[4], places[6]]) {
  parts.push(Buffer.from(new Float64Array([list.length, ...list.map(r => r[0]), ...list.map(r => r[1])]).buffer));
  console.log(list.length, 'ranges');
}
for (const v of [4, 6]) parts.push(Buffer.from(places[v].map(r => r[2]).join(''), 'latin1'));
const zones = {};
for (const l of readFileSync(tab, 'utf8').split('\n')) if (l && l[0] !== '#') { const [c, , zone] = l.split('\t'); (zones[c] ??= []).push(zone); }
parts.push(Buffer.from(JSON.stringify(zones), 'latin1'));
const file = new URL('networks.bin.gz', import.meta.url), bin = gzipSync(Buffer.concat(parts), { level: 9 });
// A source that is broken or half empty shows as a table that is suddenly much smaller or larger. Then somebody has to look.
const before = gunzipSync(readFileSync(file)), now = Buffer.concat(parts);
for (let i = 0, a = 0, b = 0; i < 4; i++) {
  const [was, is] = [before.readDoubleLE(a), now.readDoubleLE(b)];
  if (Math.abs(is / was - 1) > 0.25 && !process.argv.includes('--anyway')) { console.error(`Table ${i + 1} went from ${was} to ${is} ranges. Look why, then add --anyway.`); process.exit(1); }
  a += 8 + was * 16; b += 8 + is * 16;
}
writeFileSync(file, bin);
console.log('networks.bin.gz', bin.length, 'bytes');
