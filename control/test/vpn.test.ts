import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadNetworks } from '../src/vpn.js';
import { FRAME_BYTES } from '../src/face-math.js';
import { matchday, result } from './fake-isec.js';

const real = loadNetworks();
const device = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
const VPN = '146.70.10.10', HOME = '113.88.1.1';   // M247, which sells to VPN companies, and China Telecom

describe('what an address belongs to', () => {
  it.each([
    [VPN, 'a VPN host'], ['104.28.10.10', 'Cloudflare'], ['172.224.226.10', 'iCloud Private Relay'], ['139.162.1.1', 'a rented server'], ['47.88.1.1', 'Alibaba Cloud'],
    ['::ffff:' + VPN, 'the same, written as IPv6'], ['2a02:26f7:c0::1', 'Private Relay over IPv6'],
  ])('%s is no home connection (%s)', ip => expect(real.hidden(ip)).toBe(true));
  it.each([[HOME, 'CN'], ['219.76.10.10', 'HK'], ['218.102.1.1', 'HK'], ['221.130.1.1', 'CN'], ['73.1.1.1', 'US'], ['2408:8000::1', 'CN']])('%s is, in %s', (ip, country) => {
    expect(real.hidden(ip)).toBe(false);
    expect(real.country(ip)).toBe(country);
  });
  it('says nothing about private and odd addresses', () => {
    for (const ip of ['127.0.0.1', '192.168.1.5', '10.0.0.1', '::1', '172.30.0.1', '', 'x', '999.1.1.1']) expect([real.hidden(ip), real.country(ip)], ip).toEqual([false, undefined]);
  });
  it('compares the country with the device’s clock', () => {
    const away = (ip: string, zone?: unknown) => real.away(ip, zone);
    expect(away('73.1.1.1', 'Asia/Shanghai')).toBe(true);
    expect(away('73.1.1.1', 'America/New_York')).toBe(false);
    // One region: a Hong Kong SIM works in Shenzhen.
    for (const zone of ['Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Macau', 'Asia/Taipei', 'Asia/Chongqing', 'PRC']) expect(away(HOME, zone), zone).toBe(false);
    expect(away('219.76.10.10', 'Asia/Shanghai')).toBe(false);
    // The same time under another name: it says nothing about where they are.
    expect(away(HOME, 'Asia/Singapore')).toBe(false);
    expect(away('219.76.10.10', 'Asia/Kuala_Lumpur')).toBe(false);
    expect(away(HOME, 'Asia/Tokyo')).toBe(true);
    // Britain and Portugal share a clock with nobody further east, in winter and in summer.
    for (const at of [Date.UTC(2026, 0, 5), Date.UTC(2026, 6, 5)]) expect(real.away('81.2.69.142', 'Europe/Lisbon', at)).toBe(false);
    // Nothing to go by.
    for (const zone of [undefined, '', 'UTC', 'Etc/GMT-8', 'Not/AZone', 5, 'x'.repeat(500)]) expect(away('73.1.1.1', zone), String(zone)).toBe(false);
    expect(away('127.0.0.1', 'Asia/Shanghai')).toBe(false);
  });
});

describe('a player with a VPN', () => {
  const seat = 'M1-A1';
  const start = async (answers = [result(0.7)]) => { const m = await matchday(answers), token = await m.token(seat), d = device(); return { ...m, token, d, linkNow: () => m.token(seat) }; };
  const session = async (m: Awaited<ReturnType<typeof start>>, zone?: string) => (await m.post('/api/player/session', { token: m.token, device: m.d, zone })).json();

  it('is told at once, and gets nowhere until it is off', async () => {
    const m = await start();
    m.at.ip = VPN;
    expect((await session(m)).vpn).toEqual({ country: 'RO' });
    for (const r of [await m.post('/api/player/check/begin', { token: m.token, device: m.d }), await m.poll(m.token, m.d)]) {
      expect(r.statusCode).toBe(403);
      expect(r.json()).toMatchObject({ vpn: { country: 'RO' } });
    }
    m.at.ip = HOME;
    expect((await session(m)).vpn).toBeNull();
    expect((await m.check(m.token, m.d)).json().state).toBe('passed');
    expect((await m.poll(m.token, m.d)).statusCode).toBe(200);
  });
  it('is made to come back on a new connection, and nobody else is', async () => {
    const m = await start(), body = { token: m.token, device: m.d };
    m.at.ip = VPN;
    for (const path of ['/api/player/session', '/api/player/check/begin']) expect((await m.post(path, body)).headers['x-reconnect'], path).toBe('1');
    expect((await m.poll(m.token, m.d)).headers['x-reconnect']).toBe('1');
    m.at.ip = HOME;
    expect((await m.post('/api/player/session', body)).headers['x-reconnect']).toBeUndefined();
  });
  it('can’t send the pictures through one either', async () => {
    const m = await start();
    m.at.ip = HOME;
    const { id } = (await m.post('/api/player/check/begin', { token: m.token, device: m.d, consent: m.consent(m.token) })).json();
    m.at.ip = VPN;
    const r = await m.app.inject({ method: 'POST', url: '/api/player/check', remoteAddress: VPN, headers: { origin: 'https://cam.example.test', 'content-type': 'application/octet-stream', authorization: `Bearer ${m.token}`, 'x-device': m.d, 'x-check': id }, payload: Buffer.alloc(2 * FRAME_BYTES, 7) });
    expect(r.statusCode).toBe(403);
    expect(m.asked).toHaveLength(0);
  });
  it('goes off air when one is turned on', async () => {
    const m = await start();
    m.at.ip = HOME;
    await m.check(m.token, m.d);
    expect((await m.poll(m.token, m.d)).statusCode).toBe(200);
    expect(m.ctx.direct.online(m.player(seat).stream)).toBeTruthy();
    m.at.ip = VPN;
    expect((await m.poll(m.token, m.d, { start: false })).json()).toMatchObject({ vpn: { country: 'RO' } });
    expect(m.ctx.direct.online(m.player(seat).stream)).toBeUndefined();
  });
  it('is found out by the clock too, and stays on the board while it’s on', async () => {
    const m = await start();
    m.at.ip = '73.1.1.1';
    expect((await session(m, 'Asia/Shanghai')).vpn).toEqual({ country: 'US' });
    const shown = async () => (await m.admin('GET', '/api/status')).json().players.find((p: any) => p.seat === seat).vpn;
    expect(await shown()).toEqual({ state: 'on', country: 'US' });
    expect((await session(m, 'America/New_York')).vpn).toBeNull();
    expect(await shown()).toBeNull();
  });
  it('may keep it when an admin says so, until the link is replaced', async () => {
    const m = await start(), id = m.player(seat).id;
    m.at.ip = VPN;
    expect((await m.app.inject({ method: 'POST', url: `/api/players/${id}/vpn`, headers: { origin: 'https://cam.example.test' }, payload: { allow: true } })).statusCode).toBe(401);
    expect((await m.admin('POST', `/api/players/${id}/vpn`, { allow: 'yes' })).statusCode).toBe(400);
    expect((await m.admin('POST', `/api/players/${id}/vpn`, { allow: true })).statusCode).toBe(200);
    expect((await session(m)).vpn).toBeNull();
    expect((await m.admin('GET', '/api/status')).json().players.find((p: any) => p.seat === seat).vpn).toMatchObject({ state: 'allowed' });
    await m.admin('POST', `/api/players/${id}/rotate`);
    m.token = await m.linkNow();
    expect((await session(m)).vpn).toBeTruthy();
  });
  it('shows an admin what the server makes of their own connection', async () => {
    const m = await start();
    const own = async (ip: string, zone = '') => (await m.app.inject({ url: `/api/settings?zone=${encodeURIComponent(zone)}`, remoteAddress: ip, headers: { cookie: m.cookie } })).json().own;
    expect(await own(HOME, 'Asia/Shanghai')).toEqual({ on: false, country: 'CN' });
    expect(await own(HOME, 'Europe/Paris')).toEqual({ on: true, country: 'CN' });
    expect(await own(VPN)).toEqual({ on: true, country: 'RO' });
  });
  it('is nobody’s business when the setting is off', async () => {
    const m = await start();
    m.at.ip = VPN;
    expect((await m.admin('GET', '/api/settings')).json().vpn).toBe(true);
    expect((await m.admin('POST', '/api/settings/vpn', { block: false })).statusCode).toBe(200);
    expect((await session(m)).vpn).toBeNull();
    expect((await m.admin('GET', '/api/settings')).json().vpn).toBe(false);
  });
});

it('Caddy closes the connection of anyone who has to come back on a new one, and offers no HTTP/3', () => {
  const caddy = readFileSync(new URL('../../deploy/Caddyfile', import.meta.url), 'utf8'), at = caddy.slice(caddy.indexOf('@reconnect header X-Reconnect 1'));
  expect(at).toMatch(/handle_response @reconnect \{\s+header Connection close\s+copy_response/);
  expect(caddy).toMatch(/protocols h1 h2\n/);
  expect(readFileSync(new URL('../../docker-compose.yml', import.meta.url), 'utf8')).not.toMatch(/443\/udp/);
});
