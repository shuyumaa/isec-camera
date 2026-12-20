import type { Ctx, LiveInfo } from './app.js';
import type { Mtx } from './mtx.js';
import type { Packager } from './packager.js';

export const MAX_KBPS = 40_000;          // 2× the 4K target; anything above is abuse or a broken encoder
export const MAX_HLS_BYTES = 256 * 1024 * 1024; // per stream on the shared tmpfs

/**
 * One poll: MediaMTX live paths → ctx.live (with bitrate), and packager reconciliation for active players only.
 * Also the enforcement point: it kicks publishers that should not be on air — revoked players, sessions that
 * began before their token was rotated (so a failed kick at rotate time is retried every second), streams far
 * over the bitrate cap, and streams whose HLS output grows without bound.
 */
export async function pollOnce(ctx: Ctx, mtx: Pick<Mtx, 'livePaths' | 'kick'>, pk: Pick<Packager, 'reconcile' | 'running' | 'dirBytes' | 'playlistFresh'>, now = Date.now()) {
  const all = await mtx.livePaths();
  const dt = Math.max(1, now - (ctx.lastPoll ?? now));
  const { strikes } = ctx;
  for (const [stream, report] of ctx.reported) if (now - report.at >= 10_000) ctx.reported.delete(stream);
  const kick = (s: string) => { strikes.delete(s); void mtx.kick(s).catch(() => false); };
  const next = new Map<string, LiveInfo>();
  const paths = all.filter(l => {
    const p = ctx.db.playerByStream(l.stream);
    if (!p || p.rotatedAt > l.since || (p.seat && p.createdAt > l.since)) { kick(l.stream); return false; }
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
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return; busy = true;
    try { await pollOnce(ctx, mtx, pk); } catch { /* MediaMTX restarting; keep last state */ } finally { busy = false; }
  }, everyMs);
  return () => clearInterval(t);
}
