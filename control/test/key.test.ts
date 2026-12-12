import { describe, it, expect } from 'vitest';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createKeyring } from '../src/keys.js';
import { buildInternal } from '../src/internal.js';
import { makeCtx } from '../src/app.js';
import { openDb } from '../src/db.js';
import { newToken } from '../src/tokens.js';
import { testConfig } from './helpers.js';

describe('keyring', () => {
  it('rotate() writes a 16-byte 0600 key and an ffmpeg key-info file pointing at it', () => {
    const cfg = testConfig(); const kr = createKeyring(cfg.keysDir);
    const { id } = kr.rotate('aaaaaaaaaaaa');
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    const info = readFileSync(kr.keyInfoPath('aaaaaaaaaaaa'), 'utf8').split('\n');
    expect(info[0]).toBe(`key/${id}`);
    expect(readFileSync(info[1]!).length).toBe(16);
    expect(statSync(info[1]!).mode & 0o777).toBe(0o600);
    expect(kr.get('aaaaaaaaaaaa', id)?.length).toBe(16);
  });
  it('keeps the newest 4 keys, prunes older ones, and refuses bad ids', () => {
    const cfg = testConfig(); const kr = createKeyring(cfg.keysDir);
    const ids = Array.from({ length: 6 }, () => kr.rotate('aaaaaaaaaaaa').id);
    expect(kr.get('aaaaaaaaaaaa', ids[0]!)).toBeUndefined();
    expect(kr.get('aaaaaaaaaaaa', ids[5]!)).toBeDefined();
    expect(kr.get('aaaaaaaaaaaa', '../../etc/passwd')).toBeUndefined();
    expect(kr.get('../aaaaaaaaa', ids[5]!)).toBeUndefined();
  });
  it('remove() deletes all key material for a stream', () => {
    const cfg = testConfig(); const kr = createKeyring(cfg.keysDir);
    kr.rotate('aaaaaaaaaaaa'); kr.remove('aaaaaaaaaaaa');
    expect(existsSync(join(cfg.keysDir, 'aaaaaaaaaaaa'))).toBe(false);
  });
});

async function mk() {
  const db = openDb(':memory:'); const cfg = testConfig(); const ctx = makeCtx(db, cfg);
  const app = await buildInternal(ctx);
  const a = db.createPlayer('a', newToken().hash); const b = db.createPlayer('b', newToken().hash);
  const { id } = ctx.keyring.rotate(a.stream);
  const vAll = newToken(); db.createViewer('PD', vAll.hash, null, null);
  const vA = newToken(); db.createViewer('PD-a', vA.hash, a.stream, null);
  return { db, app, ctx, a, b, id, vAll, vA };
}

describe('viewer auth + key endpoint', () => {
  it('serves the key to a viewer scoped to that stream or to all streams', async () => {
    const { app, a, id, vAll, vA } = await mk();
    for (const v of [vAll, vA]) {
      const r = await app.inject({ url: `/internal/hlskey/${v.token}/${a.stream}/${id}` });
      expect(r.statusCode).toBe(200);
      expect(r.rawPayload.length).toBe(16);
      expect(r.headers['cache-control']).toBe('private, no-store');
    }
  });
  it("403s a viewer scoped to another stream, and unknown/expired/revoked viewers", async () => {
    const { app, db, a, b, vA } = await mk();
    const { id: idB } = (await mk()).ctx.keyring.rotate(b.stream);
    expect((await app.inject({ url: `/internal/hls-auth/${vA.token}/${b.stream}` })).statusCode).toBe(403);
    expect((await app.inject({ url: `/internal/hlskey/${vA.token}/${b.stream}/${idB}` })).statusCode).toBe(403);
    expect((await app.inject({ url: `/internal/hls-auth/${newToken().token}/${a.stream}` })).statusCode).toBe(403);
    const exp = newToken(); db.createViewer('old', exp.hash, null, Date.now() - 1);
    expect((await app.inject({ url: `/internal/hls-auth/${exp.token}/${a.stream}` })).statusCode).toBe(403);
    const rv = newToken(); const v = db.createViewer('rv', rv.hash, null, null); db.revokeViewer(v.id);
    expect((await app.inject({ url: `/internal/hls-auth/${rv.token}/${a.stream}` })).statusCode).toBe(403);
  });
  it('hls-auth allows valid viewers; revoking the player blocks its stream', async () => {
    const { app, db, a, vAll } = await mk();
    expect((await app.inject({ url: `/internal/hls-auth/${vAll.token}/${a.stream}` })).statusCode).toBe(200);
    db.revokePlayer(a.id);
    expect((await app.inject({ url: `/internal/hls-auth/${vAll.token}/${a.stream}` })).statusCode).toBe(403);
  });
  it('404s malformed path parts and unknown key ids', async () => {
    const { app, a, vAll } = await mk();
    expect((await app.inject({ url: `/internal/hlskey/${vAll.token}/${a.stream}/${'0'.repeat(32)}` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/internal/hlskey/${vAll.token}/..%2F..%2Fetc/x` })).statusCode).toBe(403);
    expect((await app.inject({ url: `/internal/hls-auth/short/${a.stream}` })).statusCode).toBe(403);
  });
});
