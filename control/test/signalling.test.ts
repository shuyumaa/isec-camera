import { describe, it, expect, vi } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import http from 'node:http';
import { startSweep, sweep } from '../src/sweep.js';
import { createDirect } from '../src/direct.js';
import { makeCtx, buildApp, dropStream } from '../src/app.js';
import { openDb } from '../src/db.js';
import { hashToken, newToken } from '../src/tokens.js';
import { iceServers } from '../src/turn.js';
import { hideAddresses, isCameraSdp } from '../src/sdp.js';
import { ORIGIN, login, sdp, setup, testConfig } from './helpers.js';

const SDP = sdp(), ANSWER = sdp('a=sendonly\r\n');

/** An app with one player and one PD token scoped to them. */
async function mk(holdMs = 100) {
  const db = openDb(':memory:'), cfg = testConfig(), ctx = makeCtx(db, cfg);
  ctx.direct = createDirect({ holdMs, answerMs: 300 });
  const app = await buildApp({ db, cfg, ctx });
  const t = newToken(), p = db.createPlayer('a', t.hash);
  const pd = (stream: string | null = p.stream) => { const v = newToken(); return { ...v, viewer: db.createViewer('PD', v.hash, stream, null) }; };
  const viewer = pd();
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: { origin: ORIGIN }, payload });
  // The server answers a poll at once when it lists an unknown view, as the page's first one does.
  const poll = (over: { start?: unknown } & object = {}) => post('/api/player/direct', { token: t.token, tab: 'tab1', start: false, have: over.start ? ['start'] : [], ...over });
  const offer = (o: { token?: string; stream?: string; body?: string; type?: string } = {}) => app.inject({ method: 'POST', url: '/api/direct/' + (o.stream ?? p.stream),
    headers: { origin: ORIGIN, authorization: 'Bearer ' + (o.token ?? viewer.token), 'content-type': o.type ?? 'application/sdp' }, payload: o.body ?? SDP });
  const answer = (body: object) => post('/api/player/direct/answer', { token: t.token, ...body });
  return { db, cfg, ctx, app, t, p, pd, viewer, post, poll, offer, answer };
}

/** Start a station and complete one exchange; returns the viewer's response. */
async function connect(m: Awaited<ReturnType<typeof mk>>) {
  await m.poll({ start: true });
  const held = m.poll();
  await sleep(20);
  const viewerRes = m.offer();
  const { offers } = (await held).json();
  expect(offers[0].sdp).toBe(SDP);
  expect((await m.answer({ id: offers[0].id, sdp: ANSWER })).statusCode).toBe(204);
  return { res: await viewerRes, id: offers[0].id as string };
}

describe('player session', () => {
  it('gives the page a name, and neither a relay login nor anywhere to upload to', async () => {
    const m = await mk();
    expect((await m.post('/api/player/session', { token: m.t.token })).json()).toEqual({ name: 'a', seat: null, team: null, photo: null, match: null, endsIn: null, check: null, vpn: null });
  });
});

describe('server video', () => {
  it('has no route left', async () => {
    const { app, secret } = await setup();
    const { cookie, csrf } = await login(app, secret);
    const t = newToken().token;
    for (const url of [`/hls/${t}/abcdefghijkl/index.m3u8`, `/lineup/${t}/index.m3u`, '/static/hls.js', '/live/abcdefghijkl/whep', '/internal/mtx-auth'])
      expect((await app.inject({ url })).statusCode, url).toBe(404);
    for (const url of ['/live/abcdefghijkl/whip', '/internal/mtx-auth', '/api/delivery'])
      expect((await app.inject({ method: 'POST', url, headers: { origin: ORIGIN, cookie, 'x-csrf': csrf }, payload: {} })).statusCode, url).toBe(404);
  });
});

describe('signalling', () => {
  it('carries an offer to the player and the answer back to the viewer', async () => {
    const m = await mk(2000);
    const { res, id } = await connect(m);
    expect(res.statusCode).toBe(201);
    expect(res.headers.location).toBe(`/api/direct/${m.p.stream}/${id}`);
    expect(res.headers['content-type']).toBe('application/sdp');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toBe(ANSWER);
    const del = (token: string) => m.app.inject({ method: 'DELETE', url: res.headers.location as string, headers: { origin: ORIGIN, authorization: 'Bearer ' + token } });
    expect((await del(m.pd().token)).statusCode).toBe(404);
    expect((await del('nope')).statusCode).toBe(403);
    expect((await del(m.viewer.token)).statusCode).toBe(204);
    expect((await del(m.viewer.token)).statusCode).toBe(404);
  });

  it('refuses viewers without scope, offline players and bad bodies', async () => {
    const m = await mk();
    const other = m.db.createPlayer('b', newToken().hash);
    expect((await m.offer({ token: m.pd(other.stream).token })).statusCode).toBe(403);
    expect((await m.offer({ token: 'x' })).statusCode).toBe(403);
    expect((await m.offer({ stream: 'nope' })).statusCode).toBe(403);
    expect((await m.offer()).statusCode).toBe(404);               // nobody live
    expect((await m.offer({ body: 'hello' })).statusCode).toBe(400);
    expect((await m.offer({ body: SDP + 'a'.repeat(33 * 1024) })).statusCode).toBe(413);
    expect((await m.offer({ type: 'application/json', body: '{}' })).statusCode).toBe(415);
    expect((await m.offer({ type: 'text/plain' })).statusCode).toBe(415);
    const noOrigin = await m.app.inject({ method: 'POST', url: '/api/direct/' + m.p.stream, headers: { authorization: 'Bearer ' + m.viewer.token, 'content-type': 'application/sdp' }, payload: SDP });
    expect(noOrigin.statusCode).toBe(403);
  });

  it('answers 504 when the player does not, 503 when they refuse, and 403 if access ended meanwhile', async () => {
    const m = await mk(2000);
    await m.poll({ start: true });
    expect((await m.offer()).statusCode).toBe(504);
    const exchange = async (act: (id: string) => Promise<unknown>) => {
      await m.poll({ have: ['start'] });
      const held = m.poll();
      await sleep(20);
      const res = m.offer();
      await act((await held).json().offers[0].id);
      return (await res).statusCode;
    };
    expect(await exchange(id => m.answer({ id, refuse: true }))).toBe(503);
    expect(await exchange(async id => { m.db.revokeViewer(m.viewer.viewer.id); await m.answer({ id, sdp: ANSWER }); })).toBe(403);
    expect(m.ctx.direct.online(m.p.stream)!.views).toBe(0);
  });

  it('validates every poll and answer field', async () => {
    const m = await mk(2000);
    for (const bad of [{ tab: '' }, { tab: 'a b' }, { tab: 'x'.repeat(65) }, { tab: 7 }, { start: 'yes' }, { have: 'a' },
      { have: Array(17).fill('a') }, { have: ['x'.repeat(65)] }, { have: [{}] }, { stop: 'yes' }])
      expect((await m.poll(bad)).statusCode).toBe(400);
    for (const bad of [{ id: 'a b', sdp: ANSWER }, { id: 'a' }, { id: 'a', sdp: 'hi' }, { id: 'a', refuse: 'yes' }, { sdp: ANSWER }])
      expect((await m.answer(bad)).statusCode).toBe(400);
    expect((await m.answer({ id: 'a', sdp: ANSWER })).statusCode).toBe(404);
    expect((await m.answer({ id: 'a', sdp: sdp('a=' + 'a'.repeat(20 * 1024) + '\r\n') })).statusCode).toBe(404);   // over the global 16 KB
    expect((await m.answer({ id: 'a', sdp: sdp('a=' + 'a'.repeat(33 * 1024) + '\r\n') })).statusCode).toBe(413);
    expect((await m.post('/api/player/direct/answer', { token: newToken().token, id: 'a', sdp: ANSWER })).statusCode).toBe(404);
    expect((await m.post('/api/player/direct', [] as any)).statusCode).toBe(404);
  });

  it('answers 404 for an unknown link, 409 for a replaced tab, and lets stop end the station', async () => {
    const m = await mk();
    expect((await m.poll({ token: newToken().token })).statusCode).toBe(404);
    const first = await m.poll({ start: true });
    expect(first.json()).toEqual({ offers: [], keep: [], muted: false, ice: iceServers(m.cfg, m.p.id), endsIn: null });
    expect(first.headers['cache-control']).toBe('no-store');
    expect((await m.poll({ tab: 'tab2', start: true })).statusCode).toBe(200);
    expect((await m.poll()).statusCode).toBe(409);
    const stop = await m.post('/api/player/direct', { token: m.t.token, tab: 'tab2', stop: true });
    expect(stop.statusCode).toBe(200);
    expect(m.ctx.direct.online(m.p.stream)).toBeUndefined();
  });

  it('answers 404 to a held poll whose link was revoked or replaced meanwhile', async () => {
    for (const end of [
      (m: Awaited<ReturnType<typeof mk>>) => { m.db.revokePlayer(m.p.id); return dropStream(m.ctx, m.p.stream); },
      (m: Awaited<ReturnType<typeof mk>>) => { m.db.rotatePlayerToken(m.p.id, newToken().hash); return dropStream(m.ctx, m.p.stream); },
      (m: Awaited<ReturnType<typeof mk>>) => { m.db.revokePlayer(m.p.id); sweep(m.ctx); },
    ]) {
      const m = await mk(5000);
      await m.poll({ start: true });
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
      const body = JSON.stringify({ token: m.t.token, tab: 't', start: true, have: [] });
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

  it('answers held polls 503 and fails pending offers when the server closes, so pages keep their views', async () => {
    const m = await mk(20_000);
    const { id } = await connect(m);
    const offered = m.poll({ have: [id] });
    await sleep(20);
    const waiting = m.offer();
    const next = (await offered).json().offers[0].id;
    const held = m.poll({ have: [id, next] });
    await sleep(20);
    await m.app.close();
    expect((await held).statusCode).toBe(503);
    expect((await held).json()).not.toHaveProperty('keep');
    expect((await waiting).statusCode).toBe(503);
    // One that arrives while the server is still closing.
    expect(await m.ctx.direct.poll({ stream: m.p.stream, player: m.p.id, tab: 'tab1', start: false, have: [id] })).toBe('closed');
  });

  it('rate limits polls and answers per player, offers and deletes per PD token', async () => {
    const m = await mk();
    const answer = () => m.answer({ id: 'a', sdp: ANSWER });
    const del = (stream = m.p.stream, token = m.viewer.token) => m.app.inject({ method: 'DELETE', url: `/api/direct/${stream}/x`, headers: { origin: ORIGIN, authorization: 'Bearer ' + token } });
    for (let i = 0; i < 239; i++) { m.ctx.limit.poll.hit(m.p.id, ''); m.ctx.limit.answer.hit(m.p.id, ''); }
    expect((await m.poll()).statusCode).toBe(200);
    expect((await m.poll()).statusCode).toBe(429);
    expect((await answer()).statusCode).toBe(404);
    expect((await answer()).statusCode).toBe(429);
    m.ctx.direct.leave(m.p.stream, 'tab1');   // nobody live: offers answer at once

    const all = m.pd(null), others = [m.p, m.db.createPlayer('b', newToken().hash)];
    for (let i = 0; i < 40; i++) {
      expect((await m.offer({ token: all.token })).statusCode).not.toBe(429);
      expect((await del(m.p.stream, all.token)).statusCode).toBe(404);
    }
    expect((await m.offer({ token: all.token })).statusCode).toBe(429);
    expect((await del(m.p.stream, all.token)).statusCode).toBe(429);
    expect((await m.offer({ token: all.token, stream: others[1]!.stream })).statusCode).toBe(404);   // per stream
    expect((await del(others[1]!.stream, all.token)).statusCode).toBe(404);
    expect((await m.offer()).statusCode).not.toBe(429);                                             // and per token

    for (let i = 0; i < 240; i++) { m.ctx.limit.offer.hit(m.viewer.hash, ''); m.ctx.limit.end.hit(m.viewer.hash, ''); }
    expect((await m.offer()).statusCode).toBe(429);
    expect((await del()).statusCode).toBe(429);
  });

  it('keeps a rate limited player on air', async () => {
    const m = await mk();
    m.ctx.direct = createDirect({ holdMs: 10, ttlMs: 80 });
    await m.poll({ start: true });
    for (let i = 0; i < 240; i++) { m.ctx.limit.poll.hit(m.p.id, ''); m.ctx.limit.answer.hit(m.p.id, ''); }
    for (const limited of [() => m.poll(), () => m.answer({ id: 'a', sdp: ANSWER })]) {
      await sleep(50);
      expect((await limited()).statusCode).toBe(429);
      await sleep(50);
      expect(m.ctx.direct.online(m.p.stream)).toBeDefined();
    }
  });

  it("does not let one PD token looping offers end another viewer's view", async () => {
    const m = await mk(2000);
    const { id } = await connect(m);
    const attacker = m.pd();
    let held = m.poll({ have: [id] });
    for (let i = 0; i < 150; i++) {
      await sleep(1);
      const res = m.offer({ token: attacker.token });
      const first = await Promise.race([res.then(r => r.statusCode), held.then(() => 0)]);
      if (first === 429) continue;
      const state = await held;
      expect(state.statusCode).toBe(200);
      expect(state.json().keep).toContain(id);
      const offered = state.json().offers[0].id;
      expect((await m.answer({ id: offered, sdp: ANSWER })).statusCode).toBe(204);
      expect((await res).statusCode).toBe(201);
      held = m.poll({ have: [id, offered] });
      await sleep(1);
      await m.app.inject({ method: 'DELETE', url: `/api/direct/${m.p.stream}/${offered}`, headers: { origin: ORIGIN, authorization: 'Bearer ' + attacker.token } });
      const after = await held;
      expect(after.statusCode).toBe(200);
      expect(after.json().keep).toEqual([id]);
      held = m.poll({ have: [id] });
    }
    m.app.close();
    expect((await held).statusCode).toBe(503);
  });

  it('frees the view of a viewer who hangs up before the answer', async () => {
    const m = await mk(5000);
    await m.app.listen({ host: '127.0.0.1', port: 0 });
    try {
      await m.poll({ start: true });
      const req = http.request({ host: '127.0.0.1', port: (m.app.server.address() as any).port, method: 'POST', path: '/api/direct/' + m.p.stream,
        headers: { origin: ORIGIN, authorization: 'Bearer ' + m.viewer.token, 'content-type': 'application/sdp', 'content-length': Buffer.byteLength(SDP) } });
      req.on('error', () => {});
      req.end(SDP);
      await sleep(80);
      expect(m.ctx.direct.online(m.p.stream)!.views).toBe(1);
      req.destroy();
      await sleep(80);
      expect(m.ctx.direct.online(m.p.stream)!.views).toBe(0);
    } finally { await m.app.close(); }
  });

  it('ends a view only through its own stream', async () => {
    const m = await mk(2000);
    const { id } = await connect(m);
    const del = (stream: string) => m.app.inject({ method: 'DELETE', url: `/api/direct/${stream}/${id}`, headers: { origin: ORIGIN, authorization: 'Bearer ' + m.viewer.token } });
    expect((await del('bbbbbbbbbbbb')).statusCode).toBe(404);
    expect((await del(m.p.stream)).statusCode).toBe(204);
  });
});

describe('what a browser may send', () => {
  const X = 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', A = 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
  it.each([
    ['a bitrate floor that would override congestion control', sdp('a=fmtp:96 profile-level-id=42e01f;X-Google-Min-Bitrate=40000\r\n')],
    ['simulcast', sdp('a=rid:h recv\r\na=rid:l recv\r\na=simulcast:recv h;l\r\n')],
    ['simulcast after a bare line feed', sdp('a=mid:0\na=simulcast:recv h;l\n')],
    ['a rid alone', sdp('a=rid:h recv\r\n')],
    ['a second video', sdp(X)],
    ['a second mic', sdp(A + A)],
    ['sound without a picture', SDP.replace(/m=video.*\r\n/, A)],
    ['sound before the picture', SDP.replace(/(m=video.*\r\n)/, A + '$1')],
    ['unencrypted sound', sdp(A.replace('UDP/TLS/RTP/SAVPF', 'RTP/AVP'))],
    ['a data channel as well', sdp('m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n')],
    ['no media', SDP.replace(/m=video.*\r\n/, '')],
    ['unencrypted video', SDP.replace('UDP/TLS/RTP/SAVPF', 'RTP/AVP')],
    ['keys in the signalling', sdp('a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:abc\r\n')],
    ['no fingerprint', SDP.replace(/a=fingerprint.*\r\n/, '')],
    ['a weak fingerprint', SDP.replace('sha-256', 'sha-1')],
    ['a second, weak fingerprint', sdp('a=fingerprint:md5 AB:AB\r\n')],
    ['a line that is not SDP', sdp(' a=simulcast:recv h;l\r\n')],
    ['a stray carriage return', sdp('a=mid:0\ra=simulcast:recv h;l\r\n')],
  ])('refuses %s, from a viewer and from a player', async (_, body) => {
    const m = await mk();
    await m.poll({ start: true });
    expect((await m.offer({ body })).statusCode).toBe(400);
    expect((await m.answer({ id: 'a', sdp: body })).statusCode).toBe(400);
    expect(m.ctx.direct.online(m.p.stream)!.views).toBe(0);
  });
});

it('takes one mic with the picture', () => {
  const both = sdp('m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtcp:9 IN IP4 203.0.113.9\r\n');
  expect(isCameraSdp(both)).toBe(true);
  expect(isCameraSdp(SDP)).toBe(true);   // a page from before mics
  expect(hideAddresses(both.replace('m=audio 9', 'm=audio 50123'))).not.toMatch(/203\.0\.113\.9|50123/);
});

describe('what viewers and the admin see', () => {
  const signIn = async (m: Awaited<ReturnType<typeof mk>>) => {
    const { hashPassword, newTotpSecret } = await import('../src/auth.js');
    const secret = newTotpSecret();
    m.db.createAdmin('sean', await hashPassword('correct horse battery'), secret);
    const { cookie, csrf } = await login(m.app, secret, '10.0.0.2');
    return { cookie, 'x-csrf': csrf, origin: ORIGIN };
  };
  const grid = async (m: Awaited<ReturnType<typeof mk>>) => (await m.app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + m.viewer.token } })).json();

  it('tells the player’s page at once when an admin mutes them, and when it missed that', async () => {
    const m = await mk();
    await m.poll({ start: true, muted: false });
    const held = m.poll({ muted: false });
    await sleep(20);
    m.db.setAir(m.p.id, 'muted', true); m.ctx.direct.wake(m.p.stream);
    expect((await held).json().muted).toBe(true);
    expect((await m.poll({ muted: false })).json().muted).toBe(true);   // doesn't wait
  });
  it('ends every view of a hidden camera at once and starts none until it is shown again', async () => {
    const m = await mk(), { res, id } = await connect(m);
    expect(res.statusCode).toBe(201);
    const held = m.poll({ have: [id] });
    await sleep(20);
    m.db.setAir(m.p.id, 'hidden', true); m.ctx.direct.cut(m.p.stream);
    expect((await held).json().keep).toEqual([]);
    expect((await m.offer()).statusCode).toBe(404);
    expect(m.ctx.direct.online(m.p.stream)?.views).toBe(0);
    m.db.setAir(m.p.id, 'hidden', false);
    const waiting = m.offer(), next = (await m.poll({ have: [] })).json().offers;
    await sleep(20); expect((next.length ? next : (await m.poll()).json().offers)).toHaveLength(1);
    void waiting;
  });
  it('tells a live view which cameras are live', async () => {
    const m = await mk(), version = expect.stringMatching(/^[\w-]{16,}$/);
    const feed = (live: boolean) => ({ ice: iceServers(m.cfg, hashToken(m.viewer.token)), feeds: [{ stream: m.p.stream, name: 'a', seat: null, team: null, muted: false, hidden: false, live, version, endsIn: null, photo: null }] });
    expect(await grid(m)).toEqual(feed(false));
    await m.poll({ start: true });
    expect(await grid(m)).toEqual(feed(true));
    m.ctx.direct.leave(m.p.stream, 'tab1');
    expect(await grid(m)).toEqual(feed(false));
  });

  it('gives a feed a new version when its link or its player changes, and at no other time', async () => {
    const m = await mk(), headers = await signIn(m);
    const version = async () => (await grid(m)).feeds[0]!.version as string;
    const first = await version();
    await m.poll({ start: true });
    expect(await version()).toBe(first);
    expect(first).not.toContain(m.p.id);
    await m.app.inject({ method: 'POST', url: `/api/players/${m.p.id}/rotate`, headers });
    const second = await version();
    expect(second).not.toBe(first);

    const seat = (ref: string) => m.db.createSeatPlayer({ seat: 'M1-A1', name: 'M1-A1 ' + ref, ref, team: 'T', tokenHash: newToken().hash, tokenEnc: '' });
    const one = seat('one'), pd = m.pd(one.stream);
    const of = async () => (await m.app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + pd.token } })).json().feeds[0];
    const before = await of();
    m.db.updateSeatLabel(one.id, 'M1-A1 renamed', 'T');
    expect(await of()).toMatchObject({ name: 'renamed', seat: 'M1-A1', version: before.version });
    m.db.revokePlayer(one.id);
    seat('two');
    const after = await of();
    expect(after.stream).toBe(before.stream);
    expect(after.version).not.toBe(before.version);
  });

  it('reports sender aggregates without storing addresses or arbitrary labels', async () => {
    const m = await mk(), headers = await signIn(m);
    await m.poll({ start: true });
    const send = (loss: unknown) => m.post('/api/player/stats', { token: m.t.token, width: 854, height: 480, fps: 30, kbps: 2410, loss, relay: true, address: 'private' });
    expect((await send(1.2)).statusCode).toBe(400);
    expect((await send(.023)).statusCode).toBe(204);
    const live = (await m.app.inject({ url: '/api/status', headers })).json().players[0].live;
    expect(live).toMatchObject({ route: 'Relayed', upload: 2410, loss: .023 });
    expect(JSON.stringify(live)).not.toContain('private');
  });
  it('shows the admin a live camera, its open views and what it sends', async () => {
    const m = await mk(2000), { cookie } = await signIn(m);
    const live = async () => (await m.app.inject({ url: '/api/status', headers: { cookie } })).json().players[0].live;
    expect(await live()).toBeNull();
    await m.poll({ have: ['start'], start: true });
    const since = m.ctx.direct.online(m.p.stream)!.since;
    expect(await live()).toEqual({ since, views: 0, kbps: 0 });
    const stats = (kbps?: unknown) => m.post('/api/player/stats', { token: m.t.token, width: 1920, height: 1080, fps: 30, kbps });
    for (const bad of [-1, 100_001, 1.5, '5']) expect((await stats(bad)).statusCode).toBe(400);
    expect((await stats(4200)).statusCode).toBe(204);
    const why = (why: unknown) => m.post('/api/player/stats', { token: m.t.token, width: 1920, height: 1080, fps: 30, kbps: 4200, why });
    for (const bad of ['x', 5, null, ['camera']]) expect((await why(bad)).statusCode).toBe(400);
    expect((await why('camera')).statusCode).toBe(204);
    await connect(m);
    expect(await live()).toEqual({ since, views: 1, kbps: 4200, width: 1920, height: 1080, fps: 30, why: 'camera' });
    sweep(m.ctx, Date.now() + 11_000);
    expect(m.ctx.reported.size).toBe(0);
  });
});

describe('hidden addresses', () => {
  const host = 'a=candidate:1 1 udp 2113937151 192.168.1.20 50000 typ host generation 0\r\n', srflx = 'a=candidate:2 1 udp 1677729535 203.0.113.9 50000 typ srflx raddr 192.168.1.20 rport 50000\r\n';
  const relay = 'a=candidate:3 1 udp 33562623 172.30.0.13 49200 typ relay raddr 203.0.113.9 rport 50000\r\n';
  const full = sdp(`c=IN IP4 203.0.113.9\r\na=rtcp:50000 IN IP4 203.0.113.9\r\n${host}${srflx}${relay}`).replace('m=video 9', 'm=video 50000').replace('IP4 127.0.0.1', 'IP4 192.168.1.20');
  const PRIVATE = /203\.0\.113\.9|192\.168\.1\.20|50000/;

  it('limits offers, swaps, restarts, and answers to direct paths on both ends', async () => {
    const m = await mk(2000), headers = { authorization: 'Bearer ' + m.viewer.token, origin: ORIGIN };
    m.db.setSetting('direct-only', 'on');
    const policy = { directOnly: true, ice: [{ urls: m.cfg.stun }] };
    const state = (await m.poll({ start: true, renews: true })).json();
    expect(state.ice).toEqual(policy.ice);
    expect(state.directOnly).toBe(true);
    const grid = (await m.app.inject({ url: '/api/grid', headers })).json();
    expect(grid.ice).toEqual(policy.ice);
    expect(grid.directOnly).toBe(true);
    const direct = sdp(host + srflx);
    for (const body of [full, sdp(relay.toUpperCase().replace('A=', 'a=')), sdp(host + 'a=remote-candidates:1 192.0.2.1 88\r\n')])
      expect((await m.offer({ body })).statusCode).toBe(422);
    const offer = (query: string) => m.app.inject({ method: 'POST', url: '/api/direct/' + m.p.stream + query, headers: { ...headers, 'content-type': 'application/sdp' }, payload: direct });
    expect((await offer('?route=tcp')).statusCode).toBe(422);
    const held = m.poll({ renews: true });
    await sleep(10);
    const waiting = offer('');
    const { id } = (await held).json().offers[0];
    expect((await m.answer({ id, sdp: full })).statusCode).toBe(422);
    expect((await m.answer({ id, sdp: direct })).statusCode).toBe(204);
    expect((await waiting).statusCode).toBe(201);
    expect((await offer('?route=relay&instead=' + id)).statusCode).toBe(422);
    expect((await m.app.inject({ method: 'PATCH', url: '/api/direct/' + m.p.stream + '/' + id, headers: { ...headers, 'content-type': 'application/sdp' }, payload: full })).statusCode).toBe(422);
  });
  it('takes every address but the relay’s out of what each side gets', async () => {
    const m = await mk(2000);
    m.db.setSetting('hide-ips', 'on');
    await m.poll({ start: true });
    const held = m.poll();
    await sleep(20);
    const viewer = m.offer({ body: full });
    const { offers, ice } = (await held).json();
    expect(ice).toHaveLength(1);
    expect(ice[0].urls[0]).toMatch(/^turn:/);
    await m.answer({ id: offers[0].id, sdp: full });
    for (const got of [offers[0].sdp, (await viewer).body]) {
      expect(got).not.toMatch(PRIVATE);
      expect(got).toContain('172.30.0.13 49200 typ relay');
      expect(got).toContain('a=fingerprint:sha-256');
    }
    const grid = await m.app.inject({ url: '/api/grid', headers: { authorization: 'Bearer ' + m.viewer.token } });
    expect(grid.json().ice).toHaveLength(1);
  });
  it('drops a candidate that only claims to be a relay’s, whatever its spelling', () => {
    for (const c of ['a=candidate:1 1 udp 1 203.0.113.9 1 typ host typ relay', 'a=CANDIDATE:1 1 udp 1 203.0.113.9 1 typ host', 'a=remote-candidates:1 203.0.113.9 1'])
      expect(hideAddresses(sdp(c + '\r\n')), c).not.toMatch(PRIVATE);
  });
  it('leaves both sides as they are when it is off', async () => {
    const m = await mk(2000);
    await m.poll({ start: true });
    const held = m.poll();
    await sleep(20);
    const viewer = m.offer({ body: full }), { offers, ice } = (await held).json();
    expect(offers[0].sdp).toBe(full);
    expect(ice).toHaveLength(2);
    await m.answer({ id: offers[0].id, sdp: full });
    expect((await viewer).body).toBe(full);
  });
});

describe('enforcement', () => {
  it('ends views and stations within one sweep of losing permission', async () => {
    const m = await mk(5000);
    const { id } = await connect(m);
    const held = m.poll({ have: [id] });
    await sleep(20);
    const stop = startSweep(m.ctx, 10);
    try {
      m.db.revokeViewer(m.viewer.viewer.id);
      expect((await held).json().keep).toEqual([]);
      m.db.rotatePlayerToken(m.p.id, newToken().hash);
      await sleep(40);
      expect(m.ctx.direct.online(m.p.stream)).toBeUndefined();
    } finally { stop(); }
  });

  it('refuses a waiting offer when access ends', async () => {
    const m = await mk();
    await m.poll({ start: true });
    const revoked = m.ctx.direct.offer(m.p.stream, m.viewer.hash, SDP).then(() => 0, e => e.code);
    m.db.revokeViewer(m.viewer.viewer.id);
    sweep(m.ctx);
    expect(await revoked).toBe(403);
  });

  it('agrees again on a view, for its own viewer, with the same checks as a new one', async () => {
    const m = await mk(), { id } = await connect(m);
    const renew = (o: { token?: string; id?: string; body?: string; q?: string; origin?: string; stream?: string } = {}) => m.app.inject({ method: 'PATCH', url: `/api/direct/${o.stream ?? m.p.stream}/${o.id ?? id}${o.q ?? ''}`,
      headers: { origin: o.origin ?? ORIGIN, authorization: 'Bearer ' + (o.token ?? m.viewer.token), 'content-type': 'application/sdp' }, payload: o.body ?? SDP });
    const broke: string[] = []; m.ctx.reports.repaired = stream => { broke.push(stream); };
    expect((await renew()).statusCode).toBe(409);                      // this page hasn't said that it understands
    await m.poll({ have: [id, 'x'], renews: true });
    const held = m.poll({ have: [id], renews: true }), res = renew({ q: '?route=relay&small=1&x=<b>' });
    const { offers } = (await held).json();
    expect(offers).toEqual([{ id, sdp: SDP, route: 'relay', small: true, rev: 1 }]);
    expect((await m.answer({ id, sdp: ANSWER, rev: '1' })).statusCode).toBe(400);
    expect((await m.answer({ id, sdp: ANSWER })).statusCode).toBe(404);
    expect((await m.answer({ id, sdp: ANSWER, rev: 1 })).statusCode).toBe(204);
    const done = await res;
    expect([done.statusCode, done.body, done.headers['content-type']]).toEqual([200, ANSWER, 'application/sdp']);
    expect(broke).toEqual([]);                                         // another size is no repair
    const again = m.poll({ have: [id + ':1'], renews: true }), fixed = renew({ q: '?small=1' });
    expect((await again).json().offers[0]).toMatchObject({ rev: 2 });
    await m.answer({ id, sdp: ANSWER, rev: 2 }); expect((await fixed).statusCode).toBe(200);
    expect(broke).toEqual([m.p.stream]);
    const other = newToken(); m.db.createViewer('PD 2', other.hash, m.p.stream, null);
    expect((await renew({ token: other.token })).statusCode).toBe(404);
    expect((await renew({ token: newToken().token })).statusCode).toBe(403);
    expect((await renew({ stream: 'bbbbbbbbbbbb' })).statusCode).toBe(403);
    expect((await renew({ body: 'v=0' })).statusCode).toBe(400);
    expect((await renew({ origin: 'https://evil.test' })).statusCode).toBe(403);
    expect((await m.poll({ have: [id + ':1:2'], renews: true })).statusCode).toBe(400);
  });
});

it('releases a renewal when access ends and counts no repair for it', async () => {
  const m = await mk(2000), { id } = await connect(m);
  const repaired: string[] = [];
  m.ctx.reports.repaired = stream => { repaired.push(stream); };
  await m.poll({ have: [id, 'x'], renews: true });
  const held = m.poll({ have: [id], renews: true });
  const res = m.app.inject({ method: 'PATCH', url: `/api/direct/${m.p.stream}/${id}`,
    headers: { origin: ORIGIN, authorization: 'Bearer ' + m.viewer.token, 'content-type': 'application/sdp' }, payload: SDP });
  const { rev } = (await held).json().offers[0];
  m.db.revokeViewer(m.viewer.viewer.id);
  await m.answer({ id, sdp: ANSWER, rev });
  expect((await res).statusCode).toBe(403);
  expect(m.ctx.direct.online(m.p.stream)?.views).toBe(0);
  expect(repaired).toEqual([]);
});

it('returns a retry delay when the viewer slots are full, keeping the existing calls', async () => {
  const m = await mk();
  await m.poll({ start: true });
  const pending = Array.from({ length: 4 }, () => m.ctx.direct.offer(m.p.stream, m.viewer.hash, SDP).catch(e => e.code));
  try {
    const res = await m.offer();
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('2');
    expect(m.ctx.direct.online(m.p.stream)?.views).toBe(4);
  } finally { m.ctx.direct.close(); await Promise.all(pending); }
});

it('keeps ten cameras connected to two station PDs across simultaneous signalling retries', async () => {
  const m = await mk(2000), viewers = [m.pd('M1'), m.pd('M1')];
  const cameras = Array.from({ length: 10 }, (_, i) => {
    const seat = 'M1-' + (i < 5 ? 'A' : 'B') + (i % 5 + 1), token = newToken();
    const p = m.db.createSeatPlayer({ seat, name: seat, team: 'team', ref: seat, tokenHash: token.hash, tokenEnc: 'x' });
    return { ...p, token: token.token, have: [] as string[] };
  });
  m.ctx.faces.setMode('off');
  const poll = (camera: typeof cameras[number], start = false) => m.post('/api/player/direct', {
    token: camera.token, tab: 'tab', start, renews: true, have: start ? ['start'] : camera.have,
  });
  const calls = cameras.flatMap(camera => viewers.map(pd => ({
    url: '/api/direct/' + camera.stream,
    headers: { origin: ORIGIN, authorization: 'Bearer ' + pd.token, 'content-type': 'application/sdp' },
  })));
  try {
    await Promise.all(cameras.map(camera => poll(camera, true)));
    const offered = vi.spyOn(m.ctx.direct, 'offer'), renewed = vi.spyOn(m.ctx.direct, 'renew');
    for (let wave = 0; wave < 10; wave++) {
      const replies = Promise.all(calls.map(({ url, headers }) => m.app.inject({
        method: wave ? 'PATCH' : 'POST', url, headers, payload: SDP,
      })));
      await vi.waitFor(() => expect(wave ? renewed : offered).toHaveBeenCalledTimes((wave || 1) * calls.length), { interval: 2 });
      await Promise.all(cameras.map(async camera => {
        const { offers, keep } = (await poll(camera)).json();
        expect(keep).toHaveLength(2);
        expect(offers).toHaveLength(2);
        camera.have = keep;
        for (const { id, rev } of offers) {
          const res = await m.post('/api/player/direct/answer', { token: camera.token, id, rev, sdp: ANSWER });
          expect(res.statusCode).toBe(204);
        }
      }));
      (await replies).forEach((r, i) => {
        expect(r.statusCode).toBe(wave ? 200 : 201);
        if (!wave) calls[i]!.url = String(r.headers.location);
      });
    }
    m.db.revokeViewer(viewers[0]!.viewer.id);
    sweep(m.ctx);
    for (const camera of cameras) expect(m.ctx.direct.online(camera.stream)?.views).toBe(1);
  } finally { await m.app.close(); }
});
