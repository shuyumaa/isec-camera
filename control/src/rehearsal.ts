import { directOnly } from './turn.js';
import type { Ctx } from './app.js';
import type { Player } from './db.js';
import { cleanName } from './routes/admin.js';

/*
 * A player's own test of their setup, which their page runs at the end of the guided setup (public/rehearse.js). The page says how it
 * went, so it is a hint for admins and never decides who may go live.
 */
export const PROBLEMS = ['relay', 'upload', 'network', 'camera', 'light', 'mic'] as const;
const VALID_MS = 48 * 3600_000;   // made the evening before, it still counts on the day
export interface Report { problems: (typeof PROBLEMS)[number][]; width: number; height: number; fps?: number; kbps?: number; /** A program that acts as a camera. */ camera?: string }

const whole = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
/** The name of a camera, as the browser gives it. Undefined: none was sent. Null: it makes no sense. */
export const cameraName = (v: unknown) => v === undefined ? undefined : cleanName(v, 80);

export function parseReport(v: unknown): Report | null {
  if (!v || typeof v !== 'object') return null;
  const { problems, width, height, fps, kbps, camera } = v as Record<string, unknown>, name = cameraName(camera);
  if (!Array.isArray(problems) || new Set(problems).size !== problems.length || !problems.every(p => PROBLEMS.includes(p)) || name === null) return null;
  if (!whole(width, 1, 8192) || !whole(height, 1, 8192) || (fps !== undefined && !whole(fps, 0, 240)) || (kbps !== undefined && !whole(kbps, 0, 10_000_000))) return null;
  return { problems, width, height, ...(fps === undefined ? {} : { fps }), ...(kbps === undefined ? {} : { kbps }), ...(name ? { camera: name } : {}) };
}
/** The last test, for the board. */
export function lastTest(ctx: Ctx, p: Player, now = Date.now()): (Report & { at: number }) | null {
  if (directOnly(ctx)) return null;
  const t = ctx.db.test(p.id);
  return t && now - t.at < VALID_MS ? { ...JSON.parse(t.report) as Report, at: t.at } : null;
}
