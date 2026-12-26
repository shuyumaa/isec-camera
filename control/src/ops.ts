import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The server panel's two folders, shared with deploy/updater.sh on the host. We may only leave one of a few fixed words
 * in request/. The host, which runs the update, writes status/, mounted read-only here. No Docker access in this container.
 */
export const ACTIONS = ['update', 'restart', 'logs', 'auto-on', 'auto-off'] as const;
export type Action = (typeof ACTIONS)[number];

export function createOps(dir: string) {
  const read = (f: string, max: number) => { try { return readFileSync(join(dir, 'status', f), 'utf8').slice(-max); } catch { return ''; } };
  return {
    status(now = Date.now()) {
      const raw = read('state', 4096);
      const s = Object.fromEntries(raw.split('\n').flatMap(l => { const i = l.indexOf('='); return i > 0 ? [[l.slice(0, i), l.slice(i + 1)]] : []; })) as Record<string, string>;
      const seen = Number(s.seen) * 1000 || 0;
      return {
        installed: !!raw, alive: now - seen < 6 * 60_000, seen, auto: s.auto === 'on', phase: s.phase ?? '', message: s.message ?? '',
        version: s.version ?? '', updated: Number(s.updated) * 1000 || null, backup: Number(s.backup) * 1000 || null, disk: s.disk ?? '',
        changes: read('changes', 8192).split('\n').filter(Boolean).slice(0, 30),
      };
    },
    logs() {
      try { return { at: statSync(join(dir, 'status', 'logs')).mtimeMs, text: read('logs', 64 * 1024) }; } catch { return { at: 0, text: '' }; }
    },
    ask(action: Action): boolean {
      const tmp = join(dir, 'request', `.${randomUUID()}`);
      try { writeFileSync(tmp, action + '\n', { mode: 0o600 }); renameSync(tmp, join(dir, 'request', 'action')); return true; } catch { return false; }
    },
  };
}
export type Ops = ReturnType<typeof createOps>;
