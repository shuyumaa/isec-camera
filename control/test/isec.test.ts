import { describe, it, expect } from 'vitest';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { setup } from './helpers.js';
import { hashToken } from '../src/tokens.js';

const SECRET = 's'.repeat(48);
function signed(method: string, url: string, body = '', o: { ts?: number; nonce?: string; secret?: string } = {}) {
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000)), nonce = o.nonce ?? randomBytes(16).toString('base64url');
  const msg = [method, url, ts, nonce, createHash('sha256').update(body).digest('hex')].join('\n');
  const sig = createHmac('sha256', o.secret ?? SECRET).update(msg).digest('hex');
  return { method: method as any, url, payload: body || undefined, headers: { 'content-type': 'application/json', 'x-isec-timestamp': ts, 'x-isec-nonce': nonce, 'x-isec-signature': sig } };
}
const lineup = (players: { ref: string; name: string; side: 'A' | 'B'; order: number }[], revision = 0) => JSON.stringify({ revision,
  match: 'm-42', teams: { A: { slug: 'alpha', name: 'Alpha High' }, B: { slug: 'beta', name: 'Beta High' } }, players });
const five = (side: 'A' | 'B', pre: string) => [1, 2, 3, 4, 5].map(order => ({ ref: `${pre}${order}`, name: `${pre.toUpperCase()}${order}`, side, order }));

describe('ISEC provisioning API', () => {
  it('is off (404) unless ISEC_SECRET is configured', async () => {
    const { app } = await setup();
    expect((await app.inject(signed('GET', '/api/isec/v1/stations/1'))).statusCode).toBe(404);
  });

  it('a signed lineup creates one player per seat with a link, QR code and stable stream', async () => {
    const { app, db } = await setup({ isecSecret: SECRET });
    const r = await app.inject(signed('PUT', '/api/isec/v1/stations/1', lineup([...five('A', 'a'), ...five('B', 'b')])));
    expect(r.statusCode).toBe(200);
    const seats = r.json().seats;
    expect(seats.map((s: any) => s.seat)).toEqual(['M1-A1', 'M1-A2', 'M1-A3', 'M1-A4', 'M1-A5', 'M1-B1', 'M1-B2', 'M1-B3', 'M1-B4', 'M1-B5']);
    expect(seats[0]).toMatchObject({ ref: 'a1', name: 'A1', team: 'Alpha High' });
    expect(seats[0].link).toMatch(/^https:\/\/cam\.example\.test\/p\/#[A-Za-z0-9_-]{43}$/);
    expect(seats[0].qr).toMatch(/^<svg[^>]*>/);
    expect(seats[0].stream).toMatch(/^[a-z0-9]{12}$/);
    expect(seats[0]).not.toHaveProperty('hls');
    expect(r.json().viewBase).toBe('https://cam.example.test/grid/#<viewer-token>/');
    const token = seats[0].link.split('#')[1];
    expect(db.playerByTokenHash(hashToken(token))?.name).toBe('M1-A1 A1');
  });

  it('re-sending the same lineup changes nothing; a substitute takes over the seat and its feed URL', async () => {
    const { app, db } = await setup({ isecSecret: SECRET });
    const first = (await app.inject(signed('PUT', '/api/isec/v1/stations/2', lineup(five('A', 'a'))))).json().seats;
    const again = (await app.inject(signed('PUT', '/api/isec/v1/stations/2', lineup(five('A', 'a'), 1)))).json().seats;
    expect(again[0].link).toBe(first[0].link);
    const sub = five('A', 'a'); sub[0] = { ref: 'sub', name: 'SUB', side: 'A', order: 1 };
    const swapped = (await app.inject(signed('PUT', '/api/isec/v1/stations/2', lineup(sub, 2)))).json().seats;
    expect(swapped[0].ref).toBe('sub');
    expect(swapped[0].stream).toBe(first[0].stream);                  // PD input stays the same
    expect(swapped[0].link).not.toBe(first[0].link);
    expect(db.playerByTokenHash(hashToken(first[0].link.split('#')[1]))).toBeUndefined(); // old player's link is dead
  });

  it('rejects duplicate and stale signed assignments', async () => {
    const { app } = await setup({ isecSecret: SECRET });
    const put = (n: number) => app.inject(signed('PUT', '/api/isec/v1/stations/' + n, lineup(five('A', 'a'))));
    expect((await put(1)).json()).toMatchObject({ match: 'm-42', revision: 1 });
    expect((await put(1)).statusCode).toBe(409);
    expect((await put(2)).statusCode).toBe(409);
  });

  it('refreshes labels without changing the camera credential or feed', async () => {
    const { app } = await setup({ isecSecret: SECRET });
    const url = '/api/isec/v1/stations/3';
    const body = lineup(five('A', 'a'));
    const first = (await app.inject(signed('PUT', url, body))).json().seats;
    const update = body.replace('"revision":0', '"revision":1').replace('Alpha High', 'New Team').replace('A1', 'River');
    const next = (await app.inject(signed('PUT', url, update))).json().seats;
    expect(next[0]).toMatchObject({ name: 'River', team: 'New Team', stream: first[0].stream, link: first[0].link });
  });

  it('a lineup without a seat vacates it; GET returns the current lineup', async () => {
    const { app } = await setup({ isecSecret: SECRET });
    await app.inject(signed('PUT', '/api/isec/v1/stations/3', lineup(five('A', 'a'))));
    await app.inject(signed('PUT', '/api/isec/v1/stations/3', lineup(five('A', 'a').slice(0, 4), 1)));
    const cur = (await app.inject(signed('GET', '/api/isec/v1/stations/3'))).json().seats;
    expect(cur.map((s: any) => s.seat)).toEqual(['M3-A1', 'M3-A2', 'M3-A3', 'M3-A4']);
  });

  it('rejects bad signatures, stale timestamps and replayed nonces', async () => {
    const { app } = await setup({ isecSecret: SECRET });
    const body = lineup(five('A', 'a'));
    expect((await app.inject(signed('PUT', '/api/isec/v1/stations/1', body, { secret: 'x'.repeat(48) }))).statusCode).toBe(401);
    expect((await app.inject(signed('PUT', '/api/isec/v1/stations/1', body, { ts: Math.floor(Date.now() / 1000) - 600 }))).statusCode).toBe(401);
    const req = signed('PUT', '/api/isec/v1/stations/1', body);
    expect((await app.inject(req)).statusCode).toBe(200);
    expect((await app.inject(req)).statusCode).toBe(401);
    const tampered = signed('PUT', '/api/isec/v1/stations/1', body); tampered.payload = body.replace('a1', 'zz');
    expect((await app.inject(tampered)).statusCode).toBe(401);
  });

  it('validates the lineup: station 1–9, side A/B, order 1–6, unique seats, sane names', async () => {
    const { app } = await setup({ isecSecret: SECRET });
    const bad = [
      ['/api/isec/v1/stations/0', lineup(five('A', 'a'))],
      ['/api/isec/v1/stations/10', lineup(five('A', 'a'))],
      ['/api/isec/v1/stations/1', lineup([{ ref: 'a', name: 'A', side: 'C' as any, order: 1 }])],
      ['/api/isec/v1/stations/1', lineup([{ ref: 'a', name: 'A', side: 'A', order: 7 }])],
      ['/api/isec/v1/stations/1', lineup([{ ref: 'a', name: 'A', side: 'A', order: 1 }, { ref: 'b', name: 'B', side: 'A', order: 1 }])],
      ['/api/isec/v1/stations/1', lineup([{ ref: 'a', name: '', side: 'A', order: 1 }])],
      ['/api/isec/v1/stations/1', '{nope'],
    ];
    for (const [url, body] of bad) expect((await app.inject(signed('PUT', url!, body!))).statusCode, url + body).toBe(400);
  });
});

import { login, ORIGIN } from './helpers.js';
describe('admin link + QR on demand', () => {
  it('returns the current link and a QR SVG for any player; rotating changes it', async () => {
    const { app, secret } = await setup();
    const { cookie, csrf } = await login(app, secret);
    const h = { cookie, origin: ORIGIN, 'x-csrf': csrf };
    const made = (await app.inject({ method: 'POST', url: '/api/players', headers: h, payload: { name: 'Solo' } })).json();
    const got = await app.inject({ url: `/api/players/${made.player.id}/link`, headers: h });
    expect(got.statusCode).toBe(200);
    expect(got.headers['cache-control']).toBe('no-store');
    expect(got.json().link).toBe(made.link);
    expect(got.json().qr).toMatch(/^<svg/);
    const rot = (await app.inject({ method: 'POST', url: `/api/players/${made.player.id}/rotate`, headers: h })).json();
    expect((await app.inject({ url: `/api/players/${made.player.id}/link`, headers: h })).json().link).toBe(rot.link);
    expect((await app.inject({ url: `/api/players/${made.player.id}/link` })).statusCode).toBe(401);
  });
});
