import { randomUUID } from 'node:crypto';
import type { Engine } from '../src/face.js';
import type { Look, Result } from '../src/face-worker.js';
import { FRAME_BYTES, PHOTO_BYTES } from '../src/face-math.js';
import { login, ORIGIN, setup } from './helpers.js';
import { CONSENT, needed } from '../src/consent.js';
import { hashToken } from '../src/tokens.js';

export const SECRET = 's'.repeat(48);
const photo = () => `${randomUUID()}.png`;
export const world = () => ({
  version: 'v1',
  teams: ['alpha', 'beta'].map(slug => ({ slug, name: `${slug} High`, tag: slug.slice(0, 3).toUpperCase(), school: 'School', coach: '',
    players: [1, 2, 3, 4, 5, 6, 7].map(n => ({ slug: `${slug[0]}${n}`, nickname: `${slug[0]!.toUpperCase()}${n}`, name: `Person ${n}`, role: 'rifler', benched: n === 6, under14: false, photoByTeam: false, photo: n === 2 ? null : photo() })) })),
  events: [{ slug: 'cup', name: 'Winter Cup', startDate: '2026-12-01', endDate: '2026-12-31' }],
  matches: [{ id: 'm1', event: 'cup', stage: 'Final', bestOf: 3, status: 'live', start: new Date().toISOString(), teamA: 'alpha', teamB: 'beta', seriesA: 1, seriesB: 0 }],
});

/** Answers like the ISEC site: `state.down` for an outage, `state.feed` for what it knows. */
export function fakeIsec() {
  const state = { feed: world() as any, down: false, status: 200, calls: [] as { url: string; headers: Record<string, string> }[] };
  const get = (async (url: string, init: { headers: Record<string, string> }) => {
    state.calls.push({ url, headers: init.headers });
    if (state.down) throw new TypeError('fetch failed');
    if (state.status !== 200) return new Response(null, { status: state.status });
    if (url.includes('/face/')) return new Response(new Uint8Array(PHOTO_BYTES));
    if (url.includes('/photo/')) return new Response(new Uint8Array([1, 2, 3]));
    if (!url.endsWith('/feed')) return new Response(null, { status: 404 });
    const body = JSON.stringify(state.feed), etag = `"${body.length}-${state.feed.version}"`;
    return init.headers['if-none-match'] === etag ? new Response(null, { status: 304 }) : new Response(body, { headers: { etag } });
  }) as unknown as typeof fetch;
  return { state, get };
}

const face = (turn = 0): Look => ({ faces: 1, size: 150, turn });
export const result = (match: number, over: Partial<Result> = {}): Result => ({ photo: face(), front: face(), side: face(0.8), match, same: 0.8, live: 0.95, ...over });

/** The whole server with a match on station 1, an admin signed in, and a scripted face engine. */
export async function matchday(answers: (Result | Error)[] = [], busy = false, looks: (Partial<Look> | Error)[] = []) {
  const isec = fakeIsec(), asked: Parameters<Engine['compare']>[] = [];
  const engine: Engine = { busy: () => busy, close() {}, async look() { const l = looks.shift(); if (l instanceof Error) throw l; return { ...face(), ...l }; }, async compare(...p) { asked.push(p); const a = answers.shift()!; if (a instanceof Error) throw a;
    // Scripted for the player's left, which is the picture's right.
    return p[3] === 'right' ? { ...a, side: { ...a.side, turn: -a.side.turn } } : a; } };
  const m = await setup({ isecSecret: SECRET }, engine, isec.get);
  await m.ctx.isec.sync();
  const { cookie, csrf } = await login(m.app, m.secret);
  const admin = (method: 'GET' | 'POST', url: string, payload?: object) => m.app.inject({ method, url, headers: { cookie, 'x-csrf': csrf, origin: ORIGIN }, ...(payload ? { payload: url.startsWith('/api/stations/') ? { version: m.ctx.isec.feed.version, revision: m.db.stationRevision(Number(url.at(-1))), ...payload } : payload } : {}) });
  /** Where the player is: change it to move them to another network. */
  const at = { ip: '203.0.113.7' };
  const post = (url: string, payload: object) => m.app.inject({ method: 'POST', url, remoteAddress: at.ip, headers: { origin: ORIGIN }, payload });
  await admin('POST', '/api/stations/1', { action: 'seat', match: 'm1' });
  const player = (seat: string) => m.db.listPlayers().find(p => p.seat === seat)!;
  const token = async (seat: string) => (await admin('GET', `/api/players/${player(seat).id}/link`)).json().link.split('#')[1] as string;
  const poll = (token: string, device?: string, over: object = {}) => post('/api/player/direct', { token, device, tab: 't1', start: true, have: ['start'], ...over });
  const shots = Buffer.alloc(2 * FRAME_BYTES, 7);
  /** What the page sends once someone has agreed. */
  const consent = (token: string, to = 'face') => ({ who: needed(m.ctx.faces.under14(m.db.playerByTokenHash(hashToken(token))!)), to, wording: CONSENT });
  const shoot = (token: string, device: string, id: string, headers: object = {}, body = shots) => m.app.inject({ method: 'POST', url: '/api/player/check', remoteAddress: at.ip, headers: { origin: ORIGIN, 'content-type': 'application/octet-stream', authorization: `Bearer ${token}`, 'x-device': device, 'x-check': id, ...headers }, payload: body });
  const check = async (token: string, device: string, body = shots, headers: object = {}, yes: object = consent(token, 'x-ask' in headers ? 'admin' : 'face')) => {
    const { id } = (await post('/api/player/check/begin', { token, device, consent: yes })).json();
    return shoot(token, device, id, headers, body);
  };
  const ask = (token: string, device: string) => check(token, device, shots, { 'x-ask': '1' });
  const upload = (id: string, body = Buffer.alloc(PHOTO_BYTES, 9), headers: object = { cookie, 'x-csrf': csrf }) =>
    m.app.inject({ method: 'POST', url: `/api/players/${id}/photo`, headers: { origin: ORIGIN, 'content-type': 'application/octet-stream', ...headers }, payload: body });
  return { ...m, at, isec, asked, upload, admin, post, consent, player, token, poll, shoot, check, ask, cookie, csrf };
}
