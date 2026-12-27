import type { Ctx } from './app.js';
import { endPractice } from './practice.js';
import { stopEnded } from './stations.js';

/** Ends stations and views that are no longer permitted. Changes also end them at once; this is what guarantees it. */
export function sweep(ctx: Ctx, now = Date.now()) {
  for (const [stream, report] of ctx.reported) if (now - report.at >= 10_000) ctx.reported.delete(stream);
  stopEnded(ctx, now);
  endPractice(ctx, now);
  ctx.reports.tick(now);
  ctx.faces.sweep(now);
  ctx.observer.sweep();
  ctx.history.sweep(now);
  ctx.direct.sweep({
    station: (stream, player, since) => { const p = ctx.db.playerByStream(stream); return !!p && p.id === player && p.rotatedAt <= since; },
    view: (hash, stream) => ctx.db.viewerAllows(hash, stream),
  }, now);
}

export function startSweep(ctx: Ctx, everyMs = 1000) {
  const t = setInterval(() => { try { sweep(ctx); } catch (e) { console.error(`sweep failed: ${(e as Error).message}`); } }, everyMs);
  return () => clearInterval(t);
}
