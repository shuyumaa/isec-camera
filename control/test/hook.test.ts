import { describe, it, expect } from 'vitest';
import { buildInternal } from '../src/internal.js';
import { makeCtx } from '../src/app.js';
import { openDb } from '../src/db.js';
import { newToken } from '../src/tokens.js';
import { testConfig } from './helpers.js';

async function mk() {
  const db = openDb(':memory:'); const cfg = testConfig(); const ctx = makeCtx(db, cfg);
  const app = await buildInternal(ctx);
  const t = newToken(); const p = db.createPlayer('a', t.hash);
  const auth = (body: object) => app.inject({ method: 'POST', url: '/internal/mtx-auth', payload: { ip: '1.2.3.4', user: '', password: '', token: '', protocol: 'webrtc', id: 'x', query: '', ...body } });
  return { db, cfg, ctx, app, t, p, auth };
}

describe('MediaMTX auth hook', () => {
  it('allows WebRTC publish with the player token to its own stream', async () => {
    const { auth, t, p } = await mk();
    expect((await auth({ action: 'publish', path: `live/${p.stream}`, token: t.token })).statusCode).toBe(200);
  });
  it('denies a revoked player token', async () => {
    const { auth, t, p, db } = await mk();
    db.revokePlayer(p.id);
    expect((await auth({ action: 'publish', path: `live/${p.stream}`, token: t.token })).statusCode).toBe(401);
  });
  it('denies a rotated-away token', async () => {
    const { auth, t, p, db } = await mk();
    db.rotatePlayerToken(p.id, newToken().hash);
    expect((await auth({ action: 'publish', path: `live/${p.stream}`, token: t.token })).statusCode).toBe(401);
  });
  it("denies publishing to another player's stream", async () => {
    const { auth, t, db } = await mk();
    const other = db.createPlayer('b', newToken().hash);
    expect((await auth({ action: 'publish', path: `live/${other.stream}`, token: t.token })).statusCode).toBe(401);
  });
  it('denies odd paths and non-webrtc publish protocols', async () => {
    const { auth, t, p } = await mk();
    for (const path of [`live/${p.stream}/../x`, `../live/${p.stream}`, `live/${p.stream}x`, 'a'.repeat(5000), ''])
      expect((await auth({ action: 'publish', path, token: t.token })).statusCode).toBe(401);
    expect((await auth({ action: 'publish', path: `live/${p.stream}`, token: t.token, protocol: 'rtsp' })).statusCode).toBe(401);
  });
  it('allows read only with packager credentials over rtsp', async () => {
    const { auth, p, cfg } = await mk();
    expect((await auth({ action: 'read', path: `live/${p.stream}`, protocol: 'rtsp', user: cfg.readUser, password: cfg.readPass })).statusCode).toBe(200);
    expect((await auth({ action: 'read', path: `live/${p.stream}`, protocol: 'rtsp', user: cfg.readUser, password: 'nope' })).statusCode).toBe(401);
    expect((await auth({ action: 'read', path: `live/${p.stream}`, protocol: 'webrtc', user: cfg.readUser, password: cfg.readPass })).statusCode).toBe(401);
  });
  it('allows api only with the control secret; denies unknown actions', async () => {
    const { auth, cfg } = await mk();
    expect((await auth({ action: 'api', path: '', protocol: '', user: 'control', password: cfg.hookSecret })).statusCode).toBe(200);
    expect((await auth({ action: 'api', path: '', protocol: '', user: 'control', password: 'x' })).statusCode).toBe(401);
    for (const action of ['playback', 'metrics', 'pprof', 'other'])
      expect((await auth({ action, path: '', user: 'control', password: cfg.hookSecret })).statusCode).toBe(401);
  });
  it('rate-limits repeated failures from one IP', async () => {
    const { auth, t, p } = await mk();
    for (let i = 0; i < 20; i++) await auth({ action: 'publish', path: `live/${p.stream}`, token: 'bad', ip: '9.9.9.9' });
    expect((await auth({ action: 'publish', path: `live/${p.stream}`, token: t.token, ip: '9.9.9.9' })).statusCode).toBe(401);
  });
  it('rejects malformed JSON bodies', async () => {
    const { app } = await mk();
    const r = await app.inject({ method: 'POST', url: '/internal/mtx-auth', headers: { 'content-type': 'application/json' }, payload: '{bad' });
    expect(r.statusCode).toBe(400);
  });
});

describe('player session API', () => {
  it('exchanges a valid token for its stream info; invalid → 404', async () => {
    const { setup, ORIGIN } = await import('./helpers.js');
    const { app, db } = await setup();
    const t = newToken(); const p = db.createPlayer('niko', t.hash);
    const ok = await app.inject({ method: 'POST', url: '/api/player/session', headers: { origin: ORIGIN }, payload: { token: t.token } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ name: 'niko', whip: `/live/${p.stream}/whip` });
    const bad = await app.inject({ method: 'POST', url: '/api/player/session', headers: { origin: ORIGIN }, payload: { token: newToken().token } });
    expect(bad.statusCode).toBe(404);
  });
});
