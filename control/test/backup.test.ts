import { afterEach, expect, it, vi } from 'vitest';
import type * as Fs from 'node:fs';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { takeCopy, writeCopy } from '../src/backup.js';
import { openDb, type Db } from '../src/db.js';
import { newToken } from '../src/tokens.js';

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof Fs>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const dirs: string[] = [];
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'camera-restore-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.mocked(renameSync).mockReset();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function seed(path: string) {
  const db = openDb(path), at = Date.now(), viewer = newToken(), expires = at + 3600_000;
  const a = db.createAdmin('operator', 'fixture', 'fixture');
  db.createSession('session', a.id, 'csrf', expires);
  db.createInvite({ tokenHash: 'invitation', username: 'another', totpEnc: 'seed', invitedBy: a.username, expiresAt: expires });
  db.createViewer('PD', viewer.hash, 'M1', expires, 'sealed');
  db.saveStation({ n: 1, match: 'm1', status: 'live', endsAt: null, keep: true });
  for (let i = 0; i < 10; i++) {
    const seat = 'M1-' + (i < 5 ? 'A' : 'B') + (i % 5 + 1);
    const p = db.createSeatPlayer({ seat, name: seat, team: 'test', ref: 'who' + i, tokenHash: newToken().hash, tokenEnc: 'sealed' });
    db.saveReport('m1', p.ref!, at, JSON.stringify({ stream: p.stream, seconds: 120 }));
    db.saveConsent({ player: p.id, name: p.name, ref: p.ref, match: 'm1', who: 'self', to: 'admin', wording: '1', at }, 'device');
  }
  db.setSetting('feed', JSON.stringify({ version: 1 }));
  db.addHistory('operator', 'Saved lineup', at);
  return db;
}
const durable = (db: Db) => ({
  admins: db.listAdmins(), viewers: db.listViewers(), players: db.listPlayers(), stations: db.stations(),
  consents: db.consents(), reports: db.reports('m1'), feed: db.setting('feed'), history: db.history(Number.MAX_SAFE_INTEGER, 100),
});
async function snapshot(path: string) {
  const chunks: Buffer[] = [];
  await writeCopy(path, new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } }));
  return Buffer.concat(chunks);
}

it('exports without sessions or invitations while the live database remains usable', async () => {
  const dir = folder(), source = join(dir, 'source.db'), copy = join(dir, 'copy.db'), live = seed(source);
  writeFileSync(copy, await snapshot(source));
  expect(live.sessionByIdHash('session')).toBeDefined();
  expect(live.invite('invitation')).toBeDefined();
  const saved = openDb(copy);
  expect(durable(saved)).toEqual(durable(live));
  expect(saved.sessionByIdHash('session')).toBeUndefined();
  expect(saved.invite('invitation')).toBeUndefined();
  saved.raw.close(); live.raw.close();
});

it('restores a legacy snapshot without its stale access and preserves a usable rollback copy', async () => {
  const dir = folder(), source = join(dir, 'source.db'), target = join(dir, 'live.db');
  const db = seed(source), expected = durable(db);
  db.raw.close();
  const live = seed(target);
  live.setSetting('feed', 'newer');
  const before = durable(live);
  live.raw.close();
  await takeCopy(target, createReadStream(source));
  const restored = openDb(target);
  expect(durable(restored)).toEqual(expected);
  expect(restored.sessionByIdHash('session')).toBeUndefined();
  expect(restored.invite('invitation')).toBeUndefined();
  restored.raw.close();
  await takeCopy(target, createReadStream(target + '.before-restore'));
  const rolledBack = openDb(target);
  expect(durable(rolledBack)).toEqual(before);
  expect(rolledBack.sessionByIdHash('session')).toBeUndefined();
  rolledBack.raw.close();
});

it('rejects a damaged or incompatible database before changing either file', async () => {
  const dir = folder(), target = join(dir, 'live.db'), other = join(dir, 'other.db');
  seed(target).raw.close();
  const original = readFileSync(target);
  const wrong = new DatabaseSync(other);
  wrong.exec('CREATE TABLE admins(x); CREATE TABLE players(x)');
  wrong.close();
  for (const data of [original.subarray(0, 512), readFileSync(other)]) {
    await expect(takeCopy(target, Readable.from([data]))).rejects.toThrow();
    expect(readFileSync(target).equals(original)).toBe(true);
    expect(existsSync(target + '.before-restore')).toBe(false);
  }
});

it('leaves the current and earlier rollback copies intact when the final rename fails', async () => {
  const dir = folder(), target = join(dir, 'live.db'), source = join(dir, 'source.db');
  seed(target).raw.close(); seed(source).raw.close();
  const before = readFileSync(target);
  writeFileSync(target + '.before-restore', 'earlier');
  const real = (await vi.importActual<typeof Fs>('node:fs')).renameSync;
  let failed = false;
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (to === target && !failed) { failed = true; throw new Error('interrupted'); }
    real(from, to);
  });
  await expect(takeCopy(target, createReadStream(source))).rejects.toThrow('interrupted');
  expect(readFileSync(target).equals(before)).toBe(true);
  expect(readFileSync(target + '.before-restore', 'utf8')).toBe('earlier');
  expect(readdirSync(dir).sort()).toEqual(['live.db', 'live.db.before-restore', 'source.db']);
});

it('does not mix old journal files into a new database when the main file is missing', async () => {
  const dir = folder(), target = join(dir, 'live.db'), source = join(dir, 'source.db');
  seed(source).raw.close();
  writeFileSync(target + '-wal', 'previous');
  await expect(takeCopy(target, createReadStream(source))).rejects.toThrow('journal');
  expect(existsSync(target)).toBe(false);
  expect(readFileSync(target + '-wal', 'utf8')).toBe('previous');
});

it('does not remove a directory occupying the rollback path', async () => {
  const dir = folder(), target = join(dir, 'live.db'), source = join(dir, 'source.db');
  seed(target).raw.close(); seed(source).raw.close();
  const before = readFileSync(target), old = target + '.before-restore';
  mkdirSync(old);
  writeFileSync(join(old, 'keep'), 'contents');
  await expect(takeCopy(target, createReadStream(source))).rejects.toThrow();
  expect(readFileSync(target).equals(before)).toBe(true);
  expect(readFileSync(join(old, 'keep'), 'utf8')).toBe('contents');
});
