import { describe, it, expect } from 'vitest';
import { pollOnce } from '../src/live.js';
import { makeCtx } from '../src/app.js';
import { openDb } from '../src/db.js';
import { newToken } from '../src/tokens.js';
import { testConfig } from './helpers.js';

describe('live poller', () => {
  it('tracks live streams of active players, computes bitrate, and reconciles the packager', async () => {
    const db = openDb(':memory:'); const ctx = makeCtx(db, testConfig());
    const p = db.createPlayer('a', newToken().hash);
    let bytes = 0; const reconciled: string[][] = [];
    const mtx = { livePaths: async () => [{ stream: p.stream, since: 1000, bytesReceived: bytes, codec: 'H264' }, { stream: 'zzzzzzzzzzzz', since: 1, bytesReceived: 1, codec: 'H264' }], kick: async () => true, readers: async () => [], kickSession: async () => true };
    const pk = { reconcile: async (l: { stream: string }[]) => { reconciled.push(l.map(x => x.stream)); }, running: () => true, playlistFresh: () => true, dirBytes: () => 0 };
    await pollOnce(ctx, mtx as any, pk as any, 0);
    bytes = 1_250_000; // 10 Mbit in 1s
    await pollOnce(ctx, mtx as any, pk as any, 1000);
    expect(ctx.live.get(p.stream)?.bitrateKbps).toBe(10_000);
    expect(ctx.live.get(p.stream)?.packaging).toBe(true);
    expect(reconciled.at(-1)).toEqual([p.stream]); // unknown stream not packaged
  });
  it('clears live state when MediaMTX reports nothing', async () => {
    const db = openDb(':memory:'); const ctx = makeCtx(db, testConfig());
    const p = db.createPlayer('a', newToken().hash);
    ctx.live.set(p.stream, { since: 1, bytesReceived: 1, bitrateKbps: 1, codec: 'H264', packaging: true });
    await pollOnce(ctx, { livePaths: async () => [], readers: async () => [] } as any, { reconcile: async () => {}, running: () => false, dirBytes: () => 0 } as any, 0);
    expect(ctx.live.size).toBe(0);
  });
});
