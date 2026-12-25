import { isStreamId } from './tokens.js';

export interface LivePath { stream: string; since: number; bytesReceived: number; codec: string }
export type Mtx = ReturnType<typeof createMtx>;

export function createMtx(base: string, secret: string) {
  const auth = 'Basic ' + Buffer.from(`control:${secret}`).toString('base64');
  const call = async (method: string, path: string) => {
    const r = await fetch(base + path, { method, headers: { authorization: auth }, signal: AbortSignal.timeout(3000) });
    const body = r.headers.get('content-type')?.includes('json') ? await r.json().catch(() => null) : null;
    return { ok: r.ok, body: body as any };
  };
  const kickSession = async (id: string): Promise<boolean> =>
    /^[\w-]{1,64}$/.test(id) && ((await call('POST', `/v3/webrtcsessions/kick/${id}`).catch(() => null))?.ok ?? false);
  return {
    kickSession,
    /** WebRTC sessions reading a live path (the relay). */
    async readers(): Promise<{ id: string; stream: string }[]> {
      const r = await call('GET', '/v3/webrtcsessions/list?itemsPerPage=1000');
      if (!r.ok || !Array.isArray(r.body?.items)) throw new Error('mediamtx api error');
      return r.body.items.flatMap((it: any) => {
        const m = /^live\/([a-z0-9]{12})$/.exec(String(it?.path));
        return m && it.state === 'read' && typeof it.id === 'string' && /^[\w-]{1,64}$/.test(it.id) ? [{ id: it.id, stream: m[1]! }] : [];
      });
    },
    async kick(stream: string): Promise<boolean> {
      if (!isStreamId(stream)) return false;
      const r = await call('GET', `/v3/paths/get/live/${stream}`).catch(() => null);
      const src = r?.ok ? r.body?.source : null;
      if (!src || src.type !== 'webRTCSession' || typeof src.id !== 'string') return false;
      return kickSession(src.id);
    },
    async livePaths(): Promise<LivePath[]> {
      const r = await call('GET', '/v3/paths/list?itemsPerPage=1000');
      if (!r.ok || !Array.isArray(r.body?.items)) throw new Error('mediamtx api error');
      const out: LivePath[] = [];
      for (const it of r.body.items) {
        const m = /^live\/([a-z0-9]{12})$/.exec(String(it?.name));
        if (!m || !it.ready) continue;
        const tracks: unknown[] = Array.isArray(it.tracks) ? it.tracks : [];
        out.push({ stream: m[1]!, since: Date.parse(it.readyTime) || Date.now(), bytesReceived: Number(it.bytesReceived) || 0, codec: String(tracks.find(t => t !== 'Opus') ?? tracks[0] ?? '') });
      }
      return out;
    },
  };
}
