import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { newStreamId } from './tokens.js';

export interface Player { id: string; name: string; stream: string; createdAt: number; revokedAt: number | null }
export interface Viewer { id: string; name: string; stream: string | null; expiresAt: number | null; createdAt: number }
export interface Admin { id: string; username: string; pwHash: string; totpSecret: string }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL, stream TEXT UNIQUE NOT NULL,
  token_hash TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS viewers (id TEXT PRIMARY KEY, name TEXT NOT NULL, stream TEXT,
  token_hash TEXT UNIQUE NOT NULL, token_enc TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS admins (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, pw_hash TEXT NOT NULL, totp_secret TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
`;

type Row = Record<string, any>;
const toPlayer = (r: Row): Player => ({ id: r.id, name: r.name, stream: r.stream, createdAt: r.created_at, revokedAt: r.revoked_at });
const toViewer = (r: Row): Viewer => ({ id: r.id, name: r.name, stream: r.stream, expiresAt: r.expires_at, createdAt: r.created_at });

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  db.exec(SCHEMA);
  const q = (sql: string) => db.prepare(sql);

  return {
    raw: db,
    createPlayer(name: string, tokenHash: string): Player {
      const p = { id: randomUUID(), name, stream: newStreamId(), created_at: Date.now() };
      q('INSERT INTO players (id,name,stream,token_hash,created_at) VALUES (?,?,?,?,?)').run(p.id, name, p.stream, tokenHash, p.created_at);
      return { id: p.id, name, stream: p.stream, createdAt: p.created_at, revokedAt: null };
    },
    listPlayers(): Player[] {
      return (q('SELECT * FROM players WHERE revoked_at IS NULL ORDER BY created_at').all() as Row[]).map(toPlayer);
    },
    playerById(id: string): Player | undefined {
      const r = q('SELECT * FROM players WHERE id=? AND revoked_at IS NULL').get(id) as Row | undefined;
      return r && toPlayer(r);
    },
    playerByTokenHash(hash: string): Player | undefined {
      const r = q('SELECT * FROM players WHERE token_hash=? AND revoked_at IS NULL').get(hash) as Row | undefined;
      return r && toPlayer(r);
    },
    rotatePlayerToken(id: string, tokenHash: string): boolean {
      return Number(q('UPDATE players SET token_hash=? WHERE id=? AND revoked_at IS NULL').run(tokenHash, id).changes) === 1;
    },
    revokePlayer(id: string): Player | undefined {
      const p = this.playerById(id);
      if (p) q('UPDATE players SET revoked_at=? WHERE id=?').run(Date.now(), id);
      return p;
    },
    createViewer(name: string, tokenHash: string, stream: string | null, expiresAt: number | null, tokenEnc: string | null = null): Viewer {
      const v = { id: randomUUID(), created_at: Date.now() };
      q('INSERT INTO viewers (id,name,stream,token_hash,token_enc,expires_at,created_at) VALUES (?,?,?,?,?,?,?)').run(v.id, name, stream, tokenHash, tokenEnc, expiresAt, v.created_at);
      return { id: v.id, name, stream, expiresAt, createdAt: v.created_at };
    },
    listViewers(): Viewer[] {
      return (q('SELECT * FROM viewers WHERE revoked_at IS NULL ORDER BY created_at').all() as Row[]).map(toViewer);
    },
    viewerTokenEnc(id: string): string | undefined {
      const r = q('SELECT token_enc FROM viewers WHERE id=? AND revoked_at IS NULL').get(id) as Row | undefined;
      return r?.token_enc ?? undefined;
    },
    revokeViewer(id: string): boolean {
      return Number(q('UPDATE viewers SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(Date.now(), id).changes) === 1;
    },
    viewerAllows(tokenHash: string, stream: string): boolean {
      const r = q('SELECT stream, expires_at FROM viewers WHERE token_hash=? AND revoked_at IS NULL').get(tokenHash) as Row | undefined;
      if (!r) return false;
      if (r.expires_at !== null && r.expires_at <= Date.now()) return false;
      if (r.stream !== null && r.stream !== stream) return false;
      return this.playerStreamActive(stream);
    },
    playerStreamActive(stream: string): boolean {
      return !!q('SELECT 1 FROM players WHERE stream=? AND revoked_at IS NULL').get(stream);
    },
    // admins & sessions
    createAdmin(username: string, pwHash: string, totpSecret: string): Admin {
      const id = randomUUID();
      q('INSERT INTO admins (id,username,pw_hash,totp_secret) VALUES (?,?,?,?)').run(id, username, pwHash, totpSecret);
      return { id, username, pwHash, totpSecret };
    },
    adminByUsername(username: string): Admin | undefined {
      const r = q('SELECT * FROM admins WHERE username=?').get(username) as Row | undefined;
      return r && { id: r.id, username: r.username, pwHash: r.pw_hash, totpSecret: r.totp_secret };
    },
    adminById(id: string): Admin | undefined {
      const r = q('SELECT * FROM admins WHERE id=?').get(id) as Row | undefined;
      return r && { id: r.id, username: r.username, pwHash: r.pw_hash, totpSecret: r.totp_secret };
    },
    createSession(idHash: string, adminId: string, csrf: string, expiresAt: number) {
      q('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());
      q('INSERT INTO sessions (id_hash,admin_id,csrf,expires_at) VALUES (?,?,?,?)').run(idHash, adminId, csrf, expiresAt);
    },
    sessionByIdHash(idHash: string): { adminId: string; csrf: string } | undefined {
      const r = q('SELECT * FROM sessions WHERE id_hash=? AND expires_at>?').get(idHash, Date.now()) as Row | undefined;
      return r && { adminId: r.admin_id, csrf: r.csrf };
    },
    deleteSession(idHash: string) { q('DELETE FROM sessions WHERE id_hash=?').run(idHash); },
  };
}
