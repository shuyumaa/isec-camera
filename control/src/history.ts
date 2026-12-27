import type { FastifyRequest } from 'fastify';
import type { Ctx } from './app.js';

/** What admins did, and what they should know a player did, for when somebody asks who. It names players, so it doesn't stay. */
export const KEEP_MS = 90 * 24 * 3600_000;
const DAY = 24 * 3600_000;
/** After how many days removed players are deleted. 0: never. */
export const FORGET = [0, 90, 180, 365];
const AGAIN_MS = 10 * 60_000, PAGE = 50;

export function createHistory(ctx: () => Ctx) {
  let swept = 0;
  return {
    add(who: string, text: string, now = Date.now()) { ctx().db.addHistory(who, text, now); },
    /** By the admin who sent this request. */
    by(req: FastifyRequest, text: string) { this.add(ctx().db.adminById((req as any).session.adminId)?.username ?? '', text); },
    /** For looking at something, which a page may do again and again: once in a while is enough. */
    seen(req: FastifyRequest, text: string) {
      this.once(ctx().db.adminById((req as any).session.adminId)?.username ?? '', text);
    },
    once(who: string, text: string) { if (!ctx().db.didLately(who, text, Date.now() - AGAIN_MS)) this.add(who, text); },
    /** An admin's choice for removed players: their names stay until somebody sets a time. */
    forget: () => Number(ctx().db.setting('forget') ?? 0),
    setForget(days: number) { ctx().db.setSetting('forget', String(days)); swept = 0; },
    page: (before?: number) => ctx().db.history(before ?? Number.MAX_SAFE_INTEGER, PAGE),
    sweep(now = Date.now()) {
      if (now - swept < 3600_000) return;
      swept = now; ctx().db.forgetHistory(now - KEEP_MS); ctx().db.forgetReports(now - KEEP_MS);
      const days = this.forget();
      if (days) ctx().db.forgetRemoved(now - days * DAY);
    },
  };
}
export type History = ReturnType<typeof createHistory>;
/** A few names, or how many. */
export const names = (all: { name: string }[]) => all.length > 6 ? `${all.length} players` : all.map(p => p.name).join(', ');
