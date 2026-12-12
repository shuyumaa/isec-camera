import type { Ctx } from './app.js';
import type { Mtx } from './mtx.js';
import type { Packager } from './packager.js';

let lastAt = 0;
/** One poll: MediaMTX live paths → ctx.live (with bitrate), and packager reconciliation for active players only. */
export async function pollOnce(ctx: Ctx, mtx: Pick<Mtx, 'livePaths'>, pk: Pick<Packager, 'reconcile' | 'running'>, now = Date.now()) {
  const paths = (await mtx.livePaths()).filter(l => ctx.db.playerStreamActive(l.stream));
  const dt = Math.max(1, now - lastAt); lastAt = now;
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
