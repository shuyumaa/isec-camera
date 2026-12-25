import { describe, it, expect } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import http from 'node:http';
import { buildInternal } from '../src/internal.js';
import { pollOnce, startPoller, sweepDirect } from '../src/live.js';
import { createDirect } from '../src/direct.js';
import { makeCtx, buildApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { hashToken, newToken } from '../src/tokens.js';
import { ORIGIN, login, setup, testConfig } from './helpers.js';

const SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n';

/** An app with one player and one PD token scoped to them. */
async function mk(holdMs = 100) {
  const db = openDb(':memory:'), cfg = testConfig(), ctx = makeCtx(db, cfg);
  ctx.direct = createDirect({ holdMs, answerMs: 300 });
  const app = await buildApp({ db, cfg, ctx });
  const internal = await buildInternal(ctx);
  const t = newToken(), p = db.createPlayer('a', t.hash);
  const pd = (stream: string | null = p.stream) => { const v = newToken(); return { ...v, viewer: db.createViewer('PD', v.hash, stream, null) }; };
  const viewer = pd();
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload });
  const poll = (over: object = {}) => post('/api/player/direct', { token: t.token, tab: 'tab1', start: false, delivery: db.delivery(), have: [], ...over });
  const offer = (o: { token?: string; stream?: string; body?: string; type?: string } = {}) => app.inject({ method: 'POST', url: '/api/direct/' + (o.stream ?? p.stream),
    headers: { origin: ORIGIN, authorization: 'Bearer ' + (o.token ?? viewer.token), 'content-type': o.type ?? 'application/sdp' }, payload: o.body ?? SDP });
  const answer = (body: object) => post('/api/player/direct/answer', { token: t.token, ...body });
  const hook = (body: object) => internal.inject({ method: 'POST', url: '/internal/mtx-auth',
    payload: { ip: '1.2.3.4', user: '', password: '', token: viewer.token, protocol: 'webrtc', id: 'r1', action: 'read', path: 'live/' + p.stream, query: '', ...body } });
  return { db, cfg, ctx, app, internal, t, p, pd, viewer, post, poll, offer, answer, hook };
}

/** Start a station and complete one exchange; returns the viewer's response. */
async function connect(m: Awaited<ReturnType<typeof mk>>) {
  await m.poll({ start: true, delivery: 'server' });
  const held = m.poll();
  await sleep(20);
  const viewerRes = m.offer();
  const { offers } = (await held).json();
  expect(offers[0].sdp).toBe(SDP);
  expect((await m.answer({ id: offers[0].id, sdp: 'v=0 answer' })).statusCode).toBe(204);
  return { res: await viewerRes, id: offers[0].id as string };
}

const fakeMtx = (over: { publishing?: string[]; readers?: { id: string; stream: string }[]; down?: boolean } = {}) => {
  const kicked: string[] = [], sessions: string[] = [];
  return {
    kicked, sessions,
    livePaths: async () => { if (over.down) throw new Error('down'); return (over.publishing ?? []).map(stream => ({ stream, since: Date.now(), bytesReceived: 0, codec: 'H264' })); },
    readers: async () => over.readers ?? [],
    kick: async (s: string) => { kicked.push(s); return true; },
    kickSession: async (id: string) => { sessions.push(id); return true; },
  };
};
const pk = () => { const reconciled: string[][] = []; return { reconciled, reconcile: async (l: { stream: string }[]) => { reconciled.push(l.map(x => x.stream)); }, running: () => true, playlistFresh: () => true, dirBytes: () => 0 }; };

describe('delivery setting', () => {
  it('defaults to server; only an admin with CSRF can change it, to a known value', async () => {
    const { app, db, secret } = await setup();
    expect(db.delivery()).toBe('server');
    const { cookie, csrf } = await login(app, secret);
    const set = (headers: object, delivery: unknown) => app.inject({ method: 'POST', url: '/api/delivery', headers: { origin: ORIGIN, ...headers }, payload: { delivery } });
    expect((await set({}, 'both')).statusCode).toBe(401);
    expect((await set({ cookie }, 'both')).statusCode).toBe(403);
    for (const bad of ['p2p', '', null, 1, ['both']]) expect((await set({ cookie, 'x-csrf': csrf }, bad)).statusCode).toBe(400);
    for (const d of ['both', 'direct', 'server']) {
      const res = await set({ cookie, 'x-csrf': csrf }, d);
      expect(res.json()).toEqual({ delivery: d });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(db.delivery()).toBe(d);
    }
  });

  it('tells the player page the delivery mode and STUN servers', async () => {
    const m = await mk();
    m.db.setDelivery('both');
    expect((await m.post('/api/player/session', { token: m.t.token })).json())
      .toEqual({ name: 'a', whip: `/live/${m.p.stream}/whip`, delivery: 'both', stun: ['stun:cam.example.test:3478'] });
  });

  it('is what releases a held poll', async () => {
    const m = await mk(5000);
    await m.poll({ start: true, delivery: 'both' });
    const held = m.poll();
    await sleep(20);
    m.db.setDelivery('both');
    m.ctx.direct.wake();
    expect((await held).json()).toEqual({ delivery: 'both', offers: [], keep: [] });
  });
});

describe('signalling', () => {
  it('carries an offer to the player and the answer back to the viewer', async () => {
    const m = await mk(2000);
    m.db.setDelivery('both');
    const { res, id } = await connect(m);
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBe(`/api/direct/${m.p.stream}/${id}`);
    expect(res.headers['content-type']).toBe('application/sdp');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toBe('v=0 answer');
    const del = (token: string) => m.app.inject({ method: 'DELETE', url: res.headers.location as string, headers: { origin: ORIGIN, authorization: 'Bearer ' + token } });
    expect((await del(m.pd().token)).statusCode).toBe(404);
    expect((await del('nope')).statusCode).toBe(403);
    expect((await del(m.viewer.token)).statusCode).toBe(204);
    expect((await del(m.viewer.token)).statusCode).toBe(404);
  });

  it('refuses viewers without scope, the server mode, offline players and bad bodies', async () => {
    const m = await mk();
    const other = m.db.createPlayer('b', newToken().hash);
    expect((await m.offer({ token: m.pd(other.stream).token })).statusCode).toBe(403);
    expect((await m.offer({ token: 'x' })).statusCode).toBe(403);
    expect((await m.offer({ stream: 'nope' })).statusCode).toBe(403);
    expect((await m.offer()).statusCode).toBe(404);               // delivery is server
    m.db.setDelivery('both');
    expect((await m.offer()).statusCode).toBe(404);               // nobody live
    expect((await m.offer({ body: 'hello' })).statusCode).toBe(400);
    expect((await m.offer({ body: 'v=0' + 'a'.repeat(33 * 1024) })).statusCode).toBe(413);
    expect((await m.offer({ type: 'application/json', body: '{}' })).statusCode).toBe(415);
    expect((await m.offer({ type: 'text/plain' })).statusCode).toBe(415);
    const noOrigin = await m.app.inject({ method: 'POST', url: '/api/direct/' + m.p.stream, headers: { authorization: 'Bearer ' + m.viewer.token, 'content-type': 'application/sdp' }, payload: SDP });
    expect(noOrigin.statusCode).toBe(403);
  });

  it('answers 504 when the player does not, 503 when they refuse, and 403 if access ended meanwhile', async () => {
    const m = await mk(2000);
    m.db.setDelivery('both');
    await m.poll({ start: true, delivery: 'server' });
    expect((await m.offer()).statusCode).toBe(504);
    const exchange = async (act: (id: string) => Promise<unknown>) => {
      await m.poll({ delivery: 'server' });
      const held = m.poll();
      await sleep(20);
      const res = m.offer();
      await act((await held).json().offers[0].id);
      return (await res).statusCode;
    };
    expect(await exchange(id => m.answer({ id, refuse: true }))).toBe(503);
    expect(await exchange(async id => { m.db.revokeViewer(m.viewer.viewer.id); await m.answer({ id, sdp: 'v=0' }); })).toBe(403);
    expect(m.ctx.direct.online(m.p.stream)!.views).toBe(0);
  });

  it('validates every poll and answer field', async () => {
    const m = await mk(2000);
    m.db.setDelivery('both');
    for (const bad of [{ tab: '' }, { tab: 'a b' }, { tab: 'x'.repeat(65) }, { tab: 7 }, { start: 'yes' }, { delivery: 'p2p' }, { have: 'a' },
      { have: Array(17).fill('a') }, { have: ['x'.repeat(65)] }, { have: [{}] }, { stop: 'yes' }])
      expect((await m.poll(bad)).statusCode).toBe(400);
    for (const bad of [{ id: 'a b', sdp: 'v=0' }, { id: 'a' }, { id: 'a', sdp: 'hi' }, { id: 'a', refuse: 'yes' }, { sdp: 'v=0' }])
      expect((await m.answer(bad)).statusCode).toBe(400);
    expect((await m.answer({ id: 'a', sdp: 'v=0' })).statusCode).toBe(404);
    expect((await m.answer({ id: 'a', sdp: 'v=0' + 'a'.repeat(20 * 1024) })).statusCode).toBe(404);   // over the global 16 KB
    expect((await m.answer({ id: 'a', sdp: 'v=0' + 'a'.repeat(33 * 1024) })).statusCode).toBe(413);
    expect((await m.post('/api/player/direct/answer', { token: newToken().token, id: 'a', sdp: 'v=0' })).statusCode).toBe(404);
    expect((await m.post('/api/player/direct', [] as any)).statusCode).toBe(404);
  });

  it('answers 404 for an unknown link, 409 for a replaced tab, and lets stop end the station', async () => {
    const m = await mk();
    expect((await m.poll({ token: newToken().token })).statusCode).toBe(404);
    const first = await m.poll({ start: true });
    expect(first.json()).toEqual({ delivery: 'server', offers: [], keep: [] });
    expect(first.headers['cache-control']).toBe('no-store');
    expect((await m.poll({ tab: 'tab2', start: true })).statusCode).toBe(200);
    expect((await m.poll()).statusCode).toBe(409);
    const stop = await m.post('/api/player/direct', { token: m.t.token, tab: 'tab2', stop: true });
    expect(stop.statusCode).toBe(200);
    expect(m.ctx.direct.online(m.p.stream)).toBeUndefined();
  });

  it('answers 404 to a held poll whose link was revoked or replaced meanwhile', async () => {
    for (const end of [
      (m: Awaited<ReturnType<typeof mk>>) => { m.db.revokePlayer(m.p.id); return m.ctx.onRevoke(m.p.stream); },
      (m: Awaited<ReturnType<typeof mk>>) => { m.db.rotatePlayerToken(m.p.id, newToken().hash); return m.ctx.onRevoke(m.p.stream); },
      (m: Awaited<ReturnType<typeof mk>>) => { m.db.revokePlayer(m.p.id); m.ctx.direct.wake(); },
    ]) {
      const m = await mk(5000);
      await m.poll({ start: true, delivery: 'both' });
      const held = m.poll();
      await sleep(20);
      await end(m);
      expect((await held).statusCode).toBe(404);
    }
  });

  it('ends the held poll when the client disconnects, over a real socket', async () => {
    const m = await mk(20_000);
    await m.app.listen({ host: '127.0.0.1', port: 0 });
    try {
      let ended = false;
      const real = m.ctx.direct.poll;
      m.ctx.direct.poll = p => real(p).finally(() => { ended = true; });
      const body = JSON.stringify({ token: m.t.token, tab: 't', start: true, delivery: 'server', have: [] });
      const req = http.request({ host: '127.0.0.1', port: (m.app.server.address() as any).port, method: 'POST', path: '/api/player/direct',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
      req.on('error', () => {});
      req.end(body);
      await sleep(100);
      expect(ended).toBe(false);
      req.destroy();
      await sleep(100);
      expect(ended).toBe(true);
    } finally { await m.app.close(); }
  });

  it('releases held polls when the server closes', async () => {
    const m = await mk(20_000);
    await m.poll({ start: true, delivery: 'both' });
    const held = m.poll();
    await sleep(20);
    await m.app.close();
    expect((await held).statusCode).toBeDefined();
  });

  it('rate limits polls per player and offers per PD token', async () => {
    const m = await mk();
    for (let i = 0; i < 120; i++) m.ctx.limit.poll.hit(m.p.id);
    expect((await m.poll()).statusCode).toBe(429);
    for (let i = 0; i < 240; i++) m.ctx.limit.offer.hit(hashToken(m.viewer.token));
    expect((await m.offer()).statusCode).toBe(429);
  });
});

describe('what viewers and the admin see', () => {
  it('lists the paths each mode allows', async () => {
    const m = await mk();
    const grid = async () => (await m.app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + m.viewer.token } })).json();
    const feed = (paths: string[]) => [{ stream: m.p.stream, name: 'a', paths }];
    await m.poll({ start: true });
    expect(await grid()).toEqual({ delivery: 'server', stun: ['stun:cam.example.test:3478'], feeds: feed([]) });
    const live = { since: Date.now(), bytesReceived: 1, bitrateKbps: 1, codec: 'H264', packaging: false };
    m.ctx.live.set(m.p.stream, live);
    expect((await grid()).feeds).toEqual(feed(['relay']));
    live.packaging = true;
    expect((await grid()).feeds).toEqual(feed(['relay', 'hls']));
    m.db.setDelivery('both');
    expect((await grid()).feeds).toEqual(feed(['direct', 'relay', 'hls']));
    m.db.setDelivery('direct');
    expect((await grid()).feeds).toEqual(feed(['direct']));
    m.ctx.direct.leave(m.p.stream, 'tab1');
    expect((await grid()).feeds).toEqual(feed([]));
  });

  it('shows a camera that is only sending directly as live', async () => {
    const m = await mk();
    const { hashPassword, newTotpSecret } = await import('../src/auth.js');
    const secret = newTotpSecret();
    m.db.createAdmin('sean', await hashPassword('correct horse battery'), secret);
    const { cookie } = await login(m.app, secret, '10.0.0.2');
    const status = async () => (await m.app.inject({ url: '/api/status', headers: { cookie } })).json();
    await m.poll({ start: true });
    expect(await status()).toMatchObject({ delivery: 'server', players: [{ live: null }] });
    m.db.setDelivery('direct');
    const since = m.ctx.direct.online(m.p.stream)!.since;
    expect((await status()).players[0].live).toEqual({ since, bytesReceived: 0, bitrateKbps: 0, codec: '', packaging: false, direct: true });
    const stats = (kbps?: unknown) => m.post('/api/player/stats', { token: m.t.token, width: 1920, height: 1080, fps: 30, kbps });
    for (const bad of [-1, 100_001, 1.5, '5']) expect((await stats(bad)).statusCode).toBe(400);
    expect((await stats(4200)).statusCode).toBe(204);
    expect(await status()).toMatchObject({ delivery: 'direct', players: [{ live: { direct: true, bitrateKbps: 4200, width: 1920, height: 1080, fps: 30 } }] });
  });
});

describe('MediaMTX hook for the relay', () => {
  it('lets an in-scope PD token read over WebRTC and remembers the session', async () => {
    const m = await mk();
    expect((await m.hook({})).statusCode).toBe(200);
    expect(m.ctx.readers.get('r1')).toMatchObject({ hash: m.viewer.hash, stream: m.p.stream });
    const other = m.db.createPlayer('b', newToken().hash);
    for (const bad of [{ token: m.pd(other.stream).token }, { token: m.t.token }, { token: '' }, { protocol: 'rtsp' }, { id: '' }, { id: 'x'.repeat(65) }, { path: 'live/nope' }])
      expect((await m.hook({ id: 'r2', ...bad })).statusCode).toBe(401);
    m.db.setDelivery('direct');
    expect((await m.hook({ id: 'r3' })).statusCode).toBe(401);
    expect([...m.ctx.readers.keys()]).toEqual(['r1']);
  });

  it('allows six readers per token and stream', async () => {
    const m = await mk();
    for (let i = 0; i < 6; i++) expect((await m.hook({ id: 's' + i })).statusCode).toBe(200);
    expect((await m.hook({ id: 's6' })).statusCode).toBe(401);
    expect((await m.hook({ id: 's0' })).statusCode).toBe(200);     // the same session asking again
    expect((await m.hook({ id: 's7', token: m.pd().token })).statusCode).toBe(200);
  });

  it('refuses publishing in direct mode and leaves the packager read alone', async () => {
    const m = await mk();
    const publish = () => m.hook({ action: 'publish', token: m.t.token });
    const packager = () => m.hook({ protocol: 'rtsp', token: '', user: m.cfg.readUser, password: m.cfg.readPass });
    m.db.setDelivery('both');
    expect((await publish()).statusCode).toBe(200);
    m.db.setDelivery('direct');
    expect((await publish()).statusCode).toBe(401);
    expect((await packager()).statusCode).toBe(200);
  });
});

describe('enforcement', () => {
  it('kicks publishers in direct mode', async () => {
    const m = await mk();
    const mtx = fakeMtx({ publishing: [m.p.stream] }), packager = pk();
    m.db.setDelivery('both');
    await pollOnce(m.ctx, mtx, packager);
    expect(mtx.kicked).toEqual([]);
    m.db.setDelivery('direct');
    await pollOnce(m.ctx, mtx, packager);
    expect(mtx.kicked).toEqual([m.p.stream]);
    expect(packager.reconciled.at(-1)).toEqual([]);
    expect(m.ctx.live.size).toBe(0);
  });

  it('kicks relay readers that are unknown, revoked or no longer allowed, and forgets closed ones', async () => {
    const m = await mk();
    const second = m.pd();
    await m.hook({ id: 'ok' });
    await m.hook({ id: 'bad', token: second.token });
    await m.hook({ id: 'closed' });
    m.db.revokeViewer(second.viewer.id);
    const readers = ['ok', 'bad', 'mystery'].map(id => ({ id, stream: m.p.stream }));
    const mtx = fakeMtx({ readers });
    await pollOnce(m.ctx, mtx, pk());
    expect(mtx.sessions).toEqual(['bad', 'mystery']);
    expect(m.ctx.readers.has('closed')).toBe(true);
    await pollOnce(m.ctx, mtx, pk(), Date.now() + 16_000);
    expect(m.ctx.readers.has('closed')).toBe(false);
    expect(m.ctx.readers.has('ok')).toBe(true);
    m.db.setDelivery('direct');
    mtx.sessions.length = 0;
    await pollOnce(m.ctx, mtx, pk());
    expect(mtx.sessions).toEqual(['ok', 'bad', 'mystery']);
  });

  it('sweeps direct views even when the MediaMTX API is down', async () => {
    const m = await mk(5000);
    m.db.setDelivery('both');
    const { id } = await connect(m);
    const held = m.poll({ have: [id] });
    await sleep(20);
    const stop = startPoller(m.ctx, fakeMtx({ down: true }) as any, pk() as any, 10);
    try {
      m.db.revokeViewer(m.viewer.viewer.id);
      expect((await held).json().keep).toEqual([]);
      m.db.rotatePlayerToken(m.p.id, newToken().hash);
      await sleep(40);
      expect(m.ctx.direct.online(m.p.stream)).toBeUndefined();
    } finally { stop(); }
  });

  it('drops direct views when delivery returns to server', async () => {
    const m = await mk(2000);
    m.db.setDelivery('both');
    await connect(m);
    m.db.setDelivery('server');
    sweepDirect(m.ctx);
    expect(m.ctx.direct.online(m.p.stream)!.views).toBe(0);
  });
});
