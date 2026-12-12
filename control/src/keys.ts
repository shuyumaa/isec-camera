import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isStreamId } from './tokens.js';

const KEY_ID = /^[a-f0-9]{32}$/;
const KEEP = 4;
export type Keyring = ReturnType<typeof createKeyring>;

/** AES-128 HLS keys per stream. Lives only in the control container (never under the web root). */
export function createKeyring(dir: string) {
  const root = resolve(dir);
  const sdir = (s: string) => { if (!isStreamId(s)) throw new Error('bad stream'); return join(root, s); };
  return {
    keyInfoPath: (s: string) => join(sdir(s), 'keyinfo'),
    rotate(stream: string): { id: string } {
      const d = sdir(stream); mkdirSync(d, { recursive: true, mode: 0o700 });
      const id = randomBytes(16).toString('hex');
      const keyPath = join(d, `${id}.key`);
      writeFileSync(keyPath, randomBytes(16), { mode: 0o600, flag: 'wx' });
      const tmp = join(d, `keyinfo.${id}.tmp`);
      writeFileSync(tmp, `key/${id}\n${keyPath}\n`, { mode: 0o600 });
      renameSync(tmp, join(d, 'keyinfo'));   // atomic swap; ffmpeg periodic_rekey re-reads it
      const keys = readdirSync(d).filter(f => f.endsWith('.key'))
        .map(f => ({ f, t: statSync(join(d, f)).mtimeMs })).sort((a, b) => b.t - a.t || (a.f === `${id}.key` ? -1 : 1));
      for (const k of keys.slice(KEEP)) rmSync(join(d, k.f), { force: true });
      return { id };
    },
    get(stream: string, id: string): Buffer | undefined {
      if (!isStreamId(stream) || !KEY_ID.test(id)) return;
      try { const b = readFileSync(join(root, stream, `${id}.key`)); return b.length === 16 ? b : undefined; } catch { return; }
    },
    remove(stream: string) { if (isStreamId(stream)) rmSync(join(root, stream), { recursive: true, force: true }); },
  };
}
