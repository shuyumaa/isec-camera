import type { Ctx, LiveInfo } from './app.js';
import type { Mtx } from './mtx.js';
import type { Packager } from './packager.js';

export const MAX_KBPS = 40_000;          // 2× the 4K target; anything above is abuse or a broken encoder
export const MAX_HLS_BYTES = 256 * 1024 * 1024; // per stream on the shared tmpfs
const READER_GRACE_MS = 15_000;          // a session the hook has just approved may not be listed yet

/** Whether ctx.live still says anything: it stops updating when MediaMTX stops answering. */
export const serverFresh = (ctx: Ctx, now = Date.now()) => ctx.lastPoll !== null && now - ctx.lastPoll < 5000;

/** Ends direct views and stations that are no longer permitted. Needs nothing from MediaMTX. */
export function sweepDirect(ctx: Ctx, now = Date.now()) {
  const allowed = ctx.db.delivery() !== 'server';
  ctx.direct.sweep({
    lost: allowed ? 403 : 404,
    station: (stream, player, since) => { const p = ctx.db.playerByStream(stream); return !!p && p.id === player && p.rotatedAt <= since; },
    view: (hash, stream) => allowed && ctx.db.viewerAllows(hash, stream),
  }, now);
}

/**
 * Kicks relay readers the hook never approved (e.g. after a restart) or would not approve any more. If MediaMTX
 * cannot list its sessions, the ones the hook recorded are still kicked when their permission ends.
 */
export async function sweepReaders(ctx: Ctx, mtx: Pick<Mtx, 'readers' | 'kickSession'>, now = Date.now()) {
  const list = await mtx.readers().catch(() => null);
  ctx.readersDown = !list;
  const relay = ctx.db.delivery() !== 'direct';
  const allowed = (r: { hash: string; stream: string }) => relay && ctx.db.viewerAllows(r.hash, r.stream);
  if (!list) {
    for (const [id, r] of ctx.readers) if (!allowed(r)) void mtx.kickSession(id).then(ok => { if (ok) ctx.readers.delete(id); }).catch(() => {});
    return;
  }
  for (const { id, stream } of list) {
    const r = ctx.readers.get(id);
    if (r?.stream !== stream || !allowed(r)) void mtx.kickSession(id).catch(() => false);
  }
  const open = new Set(list.map(r => r.id));
  for (const [id, r] of ctx.readers) if (!open.has(id) && now - r.at >= READER_GRACE_MS) ctx.readers.delete(id);
}

/**
 * One poll: MediaMTX live paths → ctx.live (with bitrate), and packager reconciliation for active players only.
 * Also the enforcement point: it kicks publishers that should not be on air — revoked players, sessions that
 * began before their token was rotated (so a failed kick at rotate time is retried every second), streams far
 * over the bitrate cap, streams whose HLS output grows without bound, and any publisher while delivery is direct.
 */
export async function pollOnce(ctx: Ctx, mtx: Pick<Mtx, 'livePaths' | 'kick'>, pk: Pick<Packager, 'reconcile' | 'running' | 'dirBytes' | 'playlistFresh'>, now = Date.now()) {
  const all = await mtx.livePaths();
  const upload = ctx.db.delivery() !== 'direct';
  const dt = Math.max(1, now - (ctx.lastPoll ?? now));
  const { strikes } = ctx;
  for (const [stream, report] of ctx.reported) if (now - report.at >= 10_000) ctx.reported.delete(stream);
  const kick = (s: string) => { strikes.delete(s); void mtx.kick(s).catch(() => false); };
  const next = new Map<string, LiveInfo>();
  const paths = all.filter(l => {
    const p = ctx.db.playerByStream(l.stream);
    if (!upload || !p || p.rotatedAt > l.since || (p.seat && p.createdAt > l.since)) { kick(l.stream); return false; }
    const prev = ctx.live.get(l.stream);
    if (prev?.since !== l.since) strikes.delete(l.stream);
    const kbps = prev?.since === l.since ? ((l.bytesReceived - prev.bytesReceived) * 8) / dt : 0;
    const n = kbps > MAX_KBPS ? (strikes.get(l.stream) ?? 0) + 1 : 0;
    if (n) strikes.set(l.stream, n); else strikes.delete(l.stream);
    if (n >= 2 || pk.dirBytes(l.stream) > MAX_HLS_BYTES) { kick(l.stream); return false; }
    const rep = ctx.reported.get(l.stream);
    next.set(l.stream, {
      since: l.since, bytesReceived: l.bytesReceived, codec: l.codec,
      bitrateKbps: Math.max(0, Math.round(kbps)),
      packaging: false, ...(rep && rep.at >= l.since ? { width: rep.width, height: rep.height, fps: rep.fps } : {}),
    });
    return true;
  });
  await pk.reconcile(paths.map(l => ({ stream: l.stream, codec: l.codec })));
  for (const [s, v] of next) v.packaging = pk.running(s) && pk.playlistFresh(s, v.since, now);
  for (const s of strikes.keys()) if (!next.has(s)) strikes.delete(s);
  ctx.lastPoll = now;
  ctx.live.clear();
  for (const [k, v] of next) ctx.live.set(k, v);
}

export function startPoller(ctx: Ctx, mtx: Mtx, pk: Packager, everyMs = 1000) {
  let busy = false, reading = false;
  const t = setInterval(async () => {
    try { sweepDirect(ctx); } catch (e) { console.error(`direct sweep failed: ${(e as Error).message}`); }
    // Each on its own, so a part of the MediaMTX API that fails or hangs cannot hold up the rest.
    if (!reading) {
      reading = true;
      void sweepReaders(ctx, mtx).catch(e => console.error(`reader sweep failed: ${(e as Error).message}`)).finally(() => { reading = false; });
    }
    if (busy) return; busy = true;
    try { await pollOnce(ctx, mtx, pk); } catch { /* MediaMTX restarting; keep last state */ } finally { busy = false; }
  }, everyMs);
  return () => clearInterval(t);
}
