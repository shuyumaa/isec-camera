import type { Ctx } from './app.js';
import type { Mtx } from './mtx.js';
import type { Packager } from './packager.js';

export const MAX_KBPS = 40_000;          // 2× the 4K target; anything above is abuse or a broken encoder
export const MAX_HLS_BYTES = 256 * 1024 * 1024; // per stream on the shared tmpfs
let lastAt = 0;
const strikes = new Map<string, number>();

/**
 * One poll: MediaMTX live paths → ctx.live (with bitrate), and packager reconciliation for active players only.
 * Also the enforcement point: it kicks publishers that should not be on air — revoked players, sessions that
 * began before their token was rotated (so a failed kick at rotate time is retried every second), streams far
 * over the bitrate cap, and streams whose HLS output grows without bound.
 */
export async function pollOnce(ctx: Ctx, mtx: Pick<Mtx, 'livePaths' | 'kick'>, pk: Pick<Packager, 'reconcile' | 'running' | 'dirBytes'>, now = Date.now()) {
  const all = await mtx.livePaths();
  const dt = Math.max(1, now - lastAt); lastAt = now;
  const kick = (s: string) => { strikes.delete(s); void mtx.kick(s).catch(() => false); };
  const paths = all.filter(l => {
    const p = ctx.db.playerByStream(l.stream);
    if (!p || p.rotatedAt > l.since) { kick(l.stream); return false; }
    const prev = ctx.live.get(l.stream);
    const kbps = prev ? ((l.bytesReceived - prev.bytesReceived) * 8) / dt : 0;
    const n = kbps > MAX_KBPS ? (strikes.get(l.stream) ?? 0) + 1 : 0;
    if (n) strikes.set(l.stream, n); else strikes.delete(l.stream);
    if (n >= 2 || pk.dirBytes(l.stream) > MAX_HLS_BYTES) { kick(l.stream); return false; }
    return true;
  });
  const next = new Map<string, Ctx['live'] extends Map<string, infer V> ? V : never>();
  for (const l of paths) {
    const prev = ctx.live.get(l.stream);
    const rep = ctx.reported.get(l.stream);
    next.set(l.stream, {
      since: l.since, bytesReceived: l.bytesReceived, codec: l.codec,
      bitrateKbps: prev ? Math.max(0, Math.round(((l.bytesReceived - prev.bytesReceived) * 8) / dt)) : 0,
      packaging: false, ...(rep && now - rep.at < 10_000 ? { width: rep.width, height: rep.height, fps: rep.fps } : {}),
    });
  }
  await pk.reconcile(paths.map(l => ({ stream: l.stream, codec: l.codec })));
  for (const [s, v] of next) v.packaging = pk.running(s);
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
