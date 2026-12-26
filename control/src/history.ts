import type { FastifyRequest } from 'fastify';
import type { Ctx } from './app.js';

/** What admins did, for when somebody asks who. It names players, so it doesn't stay. */
export const KEEP_MS = 90 * 24 * 3600_000;
const AGAIN_MS = 10 * 60_000, PAGE = 50;

export function createHistory(ctx: () => Ctx) {
  let swept = 0;
  return {
    add(who: string, text: string, now = Date.now()) { ctx().db.addHistory(who, text, now); },
    /** By the admin who sent this request. */
    by(req: FastifyRequest, text: string) { this.add(ctx().db.adminById((req as any).session.adminId)?.username ?? '', text); },
    /** For looking at something, which a page may do again and again: once in a while is enough. */
    seen(req: FastifyRequest, text: string) {
      const who = ctx().db.adminById((req as any).session.adminId)?.username ?? '';
      if (!ctx().db.didLately(who, text, Date.now() - AGAIN_MS)) this.add(who, text);
    },
    page: (before?: number) => ctx().db.history(before ?? Number.MAX_SAFE_INTEGER, PAGE),
    sweep(now = Date.now()) { if (now - swept < 3600_000) return; swept = now; ctx().db.forgetHistory(now - KEEP_MS); },
  };
}
export type History = ReturnType<typeof createHistory>;
/** A few names, or how many. */
export const names = (all: { name: string }[]) => all.length > 6 ? `${all.length} players` : all.map(p => p.name).join(', ');
