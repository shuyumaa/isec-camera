import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { createMtx } from '../src/mtx.js';

function fakeApi(routes: Record<string, (body: string) => [number, unknown]>) {
  const calls: { method: string; url: string; auth?: string }[] = [];
  const srv = http.createServer((q, s) => { let b = ''; q.on('data', d => b += d); q.on('end', () => {
    calls.push({ method: q.method!, url: q.url!, auth: q.headers.authorization });
    const r = routes[`${q.method} ${q.url}`]; const [code, body] = r ? r(b) : [404, {}];
    s.statusCode = code; s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(body)); }); });
  return new Promise<{ url: string; calls: typeof calls; close: () => void }>(res => srv.listen(0, '127.0.0.1', () => {
    res({ url: `http://127.0.0.1:${(srv.address() as any).port}`, calls, close: () => srv.close() }); }));
}

describe('MediaMTX API client', () => {
  it('kick() finds the WebRTC publisher of live/<stream> and kicks it with basic auth', async () => {
    const api = await fakeApi({
      'GET /v3/paths/get/live/aaaaaaaaaaaa': () => [200, { name: 'live/aaaaaaaaaaaa', source: { type: 'webRTCSession', id: 'sess-1' } }],
      'POST /v3/webrtcsessions/kick/sess-1': () => [200, {}],
    });
    const mtx = createMtx(api.url, 'secret');
    expect(await mtx.kick('aaaaaaaaaaaa')).toBe(true);
    expect(api.calls.map(c => `${c.method} ${c.url}`)).toEqual(['GET /v3/paths/get/live/aaaaaaaaaaaa', 'POST /v3/webrtcsessions/kick/sess-1']);
    expect(api.calls[0]!.auth).toBe('Basic ' + Buffer.from('control:secret').toString('base64'));
    api.close();
  });
  it('kick() is a no-op when the path is offline and refuses bad stream ids', async () => {
    const api = await fakeApi({});
    const mtx = createMtx(api.url, 'secret');
    expect(await mtx.kick('aaaaaaaaaaaa')).toBe(false);
    expect(await mtx.kick('../v3/x')).toBe(false);
    expect(api.calls.length).toBe(1);
    api.close();
  });
  it('livePaths() returns ready live/<stream> paths with byte counters and codec', async () => {
    const api = await fakeApi({
      'GET /v3/paths/list?itemsPerPage=1000': () => [200, { items: [
        { name: 'live/aaaaaaaaaaaa', ready: true, readyTime: '2026-12-12T10:00:00Z', bytesReceived: 1000, tracks: ['H264'] },
        { name: 'live/bbbbbbbbbbbb', ready: false, bytesReceived: 0, tracks: [] },
        { name: 'weird', ready: true, bytesReceived: 5, tracks: ['H264'] }] }],
    });
    const mtx = createMtx(api.url, 'secret');
    expect(await mtx.livePaths()).toEqual([{ stream: 'aaaaaaaaaaaa', since: Date.parse('2026-12-12T10:00:00Z'), bytesReceived: 1000, codec: 'H264' }]);
    api.close();
  });
  it('readers() lists WebRTC read sessions on live paths, and kickSession() kicks one', async () => {
    const api = await fakeApi({
      'GET /v3/webrtcsessions/list?itemsPerPage=1000': () => [200, { items: [
        { id: '11111111-2222-3333-4444-555555555555', state: 'read', path: 'live/aaaaaaaaaaaa' },
        { id: 'pub', state: 'publish', path: 'live/aaaaaaaaaaaa' },
        { id: '../x', state: 'read', path: 'live/aaaaaaaaaaaa' },
        { id: 'odd', state: 'read', path: 'weird' }] }],
      'POST /v3/webrtcsessions/kick/sess-1': () => [200, {}],
    });
    const mtx = createMtx(api.url, 'secret');
    expect(await mtx.readers()).toEqual([{ id: '11111111-2222-3333-4444-555555555555', stream: 'aaaaaaaaaaaa' }]);
    expect(await mtx.kickSession('sess-1')).toBe(true);
    expect(await mtx.kickSession('gone')).toBe(false);
    expect(await mtx.kickSession('../x')).toBe(false);
    expect(api.calls.length).toBe(3);
    api.close();
  });
  it('readers() throws when the API does', async () => {
    const api = await fakeApi({});
    await expect(createMtx(api.url, 'secret').readers()).rejects.toThrow();
    api.close();
  });
});
