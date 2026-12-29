import { DatabaseSync } from 'node:sqlite';
import { createReadStream, createWriteStream, linkSync, lstatSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Consent } from './consent.js';

/* The database's part in deploy/backup.sh, which encrypts what comes out of here and decrypts what goes in. */

// Only run this on private staging files. Older backups include sign-ins and unclaimed invite/reset links.
function prepareCopy(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE');
    const { integrity_check } = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (integrity_check !== 'ok') throw new Error(integrity_check);
    // Check core columns without joining every player to every admin.
    db.prepare('SELECT id, name, stream, token_hash FROM players LIMIT 0').get();
    db.prepare('SELECT id, username, pw_hash, totp_secret FROM admins LIMIT 0').get();
    db.prepare('SELECT id, stream, token_hash FROM viewers LIMIT 0').get();
    db.exec('BEGIN IMMEDIATE; DELETE FROM sessions');
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='invites'").get()) db.exec('DELETE FROM invites');
    db.exec('COMMIT');
  } finally { db.close(); }
}

/** Writes a copy as of one moment, while the server goes on. */
export async function writeCopy(path: string, out: NodeJS.WritableStream) {
  const dir = mkdtempSync(join(tmpdir(), 'isec-backup-')), copy = join(dir, 'copy.db');
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=5000');
      db.prepare('VACUUM INTO ?').run(copy);
    } finally { db.close(); }
    prepareCopy(copy);
    await pipeline(createReadStream(copy), out, { end: false });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Replace a stopped database. Keep the main file in place until the final atomic rename. */
export async function takeCopy(path: string, from: NodeJS.ReadableStream) {
  const dir = mkdtempSync(path + '.restore-'), fresh = join(dir, 'new.db'), old = path + '.before-restore';
  const moves: [string, string][] = [];
  const present = (file: string) => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error(`Expected a regular database file at ${file}`);
    return !!stat;
  };
  const move = (source: string, target: string) => {
    if (!present(source)) return;
    renameSync(source, target);
    moves.push([source, target]);
  };
  let linked = false, keep = false;
  try {
    await pipeline(from, createWriteStream(fresh, { mode: 0o600, flush: true }));
    prepareCopy(fresh);
    const sidecars = ['-wal', '-shm', '-journal'];
    if (present(path)) {
      for (const suffix of ['', ...sidecars]) move(old + suffix, join(dir, 'prior' + suffix));
      linkSync(path, old);
      linked = true;
      for (const suffix of sidecars) move(path + suffix, old + suffix);
    } else if (sidecars.some(suffix => present(path + suffix))) {
      throw new Error('Database missing but journal files remain. Check the volume before restoring.');
    }
    renameSync(fresh, path);
  } catch (error) {
    try {
      if (linked) rmSync(old, { force: true });
      for (const [source, target] of moves.reverse()) renameSync(target, source);
    } catch (rollback) {
      keep = true;
      throw new AggregateError([error, rollback], `Restore and rollback failed. Recovery files remain in ${dir}`);
    }
    throw error;
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }
}

/** For a spreadsheet, which would run a name that looks like a formula. */
export function consentTable(rows: Consent[]): string {
  const cell = (v: string | null) => `"${(v ?? '').replace(/^[=+\-@\t\r]/, '\'$&').replaceAll('"', '""')}"`;
  return [['at', 'name', 'isec', 'match', 'who', 'to', 'wording'], ...rows.map(c => [new Date(c.at).toISOString(), c.name, c.ref, c.match, c.who, c.to, c.wording])]
    .map(r => r.map(cell).join() + '\n').join('');
}
