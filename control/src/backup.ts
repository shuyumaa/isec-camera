import { DatabaseSync } from 'node:sqlite';
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Consent } from './consent.js';

/* The database's part in deploy/backup.sh, which encrypts what comes out of here and decrypts what goes in. */

/** Throws unless this is a whole database of ours. */
function sound(path: string) {
  const db = new DatabaseSync(path);
  try {
    const { integrity_check } = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity_check !== 'ok') throw new Error(integrity_check);
    db.prepare('SELECT count(*) FROM players, admins').get();
  } finally { db.close(); }
}

/** Writes a copy as of one moment, while the server goes on. */
export async function writeCopy(path: string, out: NodeJS.WritableStream) {
  const copy = join(tmpdir(), `${randomUUID()}.db`), db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('VACUUM INTO ?').run(copy);
    sound(copy);
    await pipeline(createReadStream(copy), out, { end: false });
  } finally { db.close(); rmSync(copy, { force: true }); }
}

/** Puts a copy in place of the database, which is kept beside it. Only while the server is stopped. */
export async function takeCopy(path: string, from: NodeJS.ReadableStream) {
  const fresh = `${path}.restore`, old = `${path}.before-restore`;
  try {
    await pipeline(from, createWriteStream(fresh, { mode: 0o600 }));
    sound(fresh);
    for (const end of ['', '-wal', '-shm']) { rmSync(old + end, { force: true }); if (existsSync(path + end)) renameSync(path + end, old + end); }
    renameSync(fresh, path);
  } finally { for (const end of ['', '-wal', '-shm']) rmSync(fresh + end, { force: true }); }
}

/** For a spreadsheet, which would run a name that looks like a formula. */
export function consentTable(rows: Consent[]): string {
  const cell = (v: string | null) => `"${(v ?? '').replace(/^[=+\-@\t\r]/, '\'$&').replaceAll('"', '""')}"`;
  return [['at', 'name', 'isec', 'match', 'who', 'to', 'wording'], ...rows.map(c => [new Date(c.at).toISOString(), c.name, c.ref, c.match, c.who, c.to, c.wording])]
    .map(r => r.map(cell).join() + '\n').join('');
}
