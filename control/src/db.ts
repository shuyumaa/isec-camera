import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { newStreamId } from './tokens.js';

export interface Player { id: string; name: string; stream: string; createdAt: number; revokedAt: number | null; rotatedAt: number; seat: string | null; ref: string | null; team: string | null }
export interface Viewer { id: string; name: string; stream: string | null; expiresAt: number | null; createdAt: number }
export const DELIVERIES = ['server', 'both', 'direct'] as const;
export type Delivery = typeof DELIVERIES[number];
export interface Admin { id: string; username: string; pwHash: string; totpSecret: string }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL, stream TEXT UNIQUE NOT NULL,
  token_hash TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS viewers (id TEXT PRIMARY KEY, name TEXT NOT NULL, stream TEXT,
  token_hash TEXT UNIQUE NOT NULL, token_enc TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS seats (name TEXT PRIMARY KEY, stream TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admins (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, pw_hash TEXT NOT NULL, totp_secret TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
`;

type Row = Record<string, any>;
// Normalize the seat separator on older installations without rewriting credentials.
const playerName = (r: Row): string => r.seat ? r.name.replace(/^(M[1-9]-[AB][1-6]) · /, '$1 ') : r.name;
const toPlayer = (r: Row): Player => ({ id: r.id, name: playerName(r), stream: r.stream, createdAt: r.created_at, revokedAt: r.revoked_at, rotatedAt: r.rotated_at ?? 0, seat: r.seat ?? null, ref: r.ref ?? null, team: r.team ?? null });
const toViewer = (r: Row): Viewer => ({ id: r.id, name: r.name, stream: r.stream, expiresAt: r.expires_at, createdAt: r.created_at });

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  db.exec(SCHEMA);
  // additive migrations for databases created by earlier versions
  const cols = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as Row[]).map(c => c.name));
  if (!cols('players').has('rotated_at')) db.exec('ALTER TABLE players ADD COLUMN rotated_at INTEGER');
  for (const c of ['seat', 'ref', 'team', 'token_enc']) if (!cols('players').has(c)) db.exec(`ALTER TABLE players ADD COLUMN ${c} TEXT`);
  if (!cols('admins').has('totp_step')) db.exec('ALTER TABLE admins ADD COLUMN totp_step INTEGER');
  const q = (sql: string) => db.prepare(sql);

  // Reuse statements on the playlist, segment and key request paths.
  // Scope is NULL (all), a 12-character stream, or a station code such as M2.
  const scope = q('SELECT stream FROM viewers WHERE token_hash=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)');
  const active = q('SELECT seat FROM players WHERE stream=? AND revoked_at IS NULL');
  const lineup = q(`SELECT stream,name,seat FROM players WHERE revoked_at IS NULL
    AND (? IS NULL OR stream=? OR substr(seat,1,2)=?) ORDER BY seat IS NULL,seat,created_at`);
  const delivery = q("SELECT value FROM settings WHERE key='delivery'");
  return {
    raw: db,
    delivery(): Delivery {
      return (delivery.get() as Row | undefined)?.value ?? 'server';
    },
    setDelivery(d: Delivery) {
      q("INSERT INTO settings (key,value) VALUES ('delivery',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(d);
    },
    createPlayer(name: string, tokenHash: string, tokenEnc: string | null = null): Player {
      const p = { id: randomUUID(), name, stream: newStreamId(), created_at: Date.now() };
      q('INSERT INTO players (id,name,stream,token_hash,created_at,token_enc) VALUES (?,?,?,?,?,?)').run(p.id, name, p.stream, tokenHash, p.created_at, tokenEnc);
      return { id: p.id, name, stream: p.stream, createdAt: p.created_at, revokedAt: null, rotatedAt: 0, seat: null, ref: null, team: null };
    },
    listPlayers(): Player[] {
      return (q('SELECT id,name,stream,created_at,revoked_at,rotated_at,seat,ref,team FROM players WHERE revoked_at IS NULL ORDER BY seat IS NULL, seat, created_at').all() as Row[]).map(toPlayer);
    },
    playerById(id: string): Player | undefined {
      const r = q('SELECT * FROM players WHERE id=? AND revoked_at IS NULL').get(id) as Row | undefined;
      return r && toPlayer(r);
    },
    playerByTokenHash(hash: string): Player | undefined {
      const r = q('SELECT * FROM players WHERE token_hash=? AND revoked_at IS NULL').get(hash) as Row | undefined;
      return r && toPlayer(r);
    },
    rotatePlayerToken(id: string, tokenHash: string, tokenEnc: string | null = null): boolean {
      return Number(q('UPDATE players SET token_hash=?, token_enc=?, rotated_at=? WHERE id=? AND revoked_at IS NULL').run(tokenHash, tokenEnc, Date.now(), id).changes) === 1;
    },
    revokePlayer(id: string): Player | undefined {
      const p = this.playerById(id);
      // free the stream id so a seat's stable stream can be given to the next player
      if (p) q("UPDATE players SET revoked_at=?, stream=stream || '~' || substr(id,1,8), token_enc=NULL WHERE id=?").run(Date.now(), id);
      return p;
    },
    createViewer(name: string, tokenHash: string, stream: string | null, expiresAt: number | null, tokenEnc: string | null = null): Viewer {
      const v = { id: randomUUID(), created_at: Date.now() };
      q('INSERT INTO viewers (id,name,stream,token_hash,token_enc,expires_at,created_at) VALUES (?,?,?,?,?,?,?)').run(v.id, name, stream, tokenHash, tokenEnc, expiresAt, v.created_at);
      return { id: v.id, name, stream, expiresAt, createdAt: v.created_at };
    },
    listViewers(): Viewer[] {
      return (q('SELECT id,name,stream,expires_at,created_at FROM viewers WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at').all(Date.now()) as Row[]).map(toViewer);
    },
    viewerTokenEnc(id: string): string | undefined {
      const r = q('SELECT token_enc FROM viewers WHERE id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)').get(id, Date.now()) as Row | undefined;
      return r?.token_enc ?? undefined;
    },
    revokeViewer(id: string): boolean {
      return Number(q('UPDATE viewers SET revoked_at=?, token_enc=NULL WHERE id=? AND revoked_at IS NULL').run(Date.now(), id).changes) === 1;
    },
    viewerScope(tokenHash: string): string | null | undefined {
      return (scope.get(tokenHash, Date.now()) as Row | undefined)?.stream;
    },
    lineup(allowed: string | null) {
      return (lineup.all(allowed, allowed, allowed) as Row[]).map(r => ({ stream: String(r.stream), name: playerName(r) }));
    },
    viewerAllows(tokenHash: string, stream: string): boolean {
      const allowed = this.viewerScope(tokenHash);
      if (allowed === undefined) return false;
      const player = active.get(stream) as Row | undefined;
      return !!player && (allowed === null || allowed === stream || player.seat?.split('-')[0] === allowed);
    },
    playerStreamActive(stream: string): boolean {
      return !!q('SELECT 1 FROM players WHERE stream=? AND revoked_at IS NULL').get(stream);
    },
    seatStream(seat: string): string {
      const r = q('SELECT stream FROM seats WHERE name=?').get(seat) as Row | undefined;
      if (r) return r.stream;
      const stream = newStreamId();
      q('INSERT INTO seats (name, stream) VALUES (?,?)').run(seat, stream);
      return stream;
    },
    createSeatPlayer(o: { seat: string; name: string; ref: string; team: string; tokenHash: string; tokenEnc: string }): Player {
      const id = randomUUID(), now = Date.now(), stream = this.seatStream(o.seat);
      q('INSERT INTO players (id,name,stream,token_hash,created_at,seat,ref,team,token_enc) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, o.name, stream, o.tokenHash, now, o.seat, o.ref, o.team, o.tokenEnc);
      return { id, name: o.name, stream, createdAt: now, revokedAt: null, rotatedAt: 0, seat: o.seat, ref: o.ref, team: o.team };
    },
    updateSeatLabel(id: string, name: string, team: string) {
      q('UPDATE players SET name=?, team=? WHERE id=? AND revoked_at IS NULL').run(name, team, id);
    },
    seatPlayers(prefix: string): Player[] {
      return (q("SELECT * FROM players WHERE revoked_at IS NULL AND seat LIKE ? ESCAPE '\\' ORDER BY seat").all(prefix.replace(/[\\%_]/g, '\\$&') + '%') as Row[]).map(toPlayer);
    },
    playerTokenEnc(id: string): string | undefined {
      const r = q('SELECT token_enc FROM players WHERE id=? AND revoked_at IS NULL').get(id) as Row | undefined;
      return r?.token_enc ?? undefined;
    },
    /** Records a nonce; false if it was already used inside its lifetime (replay). */
    useNonce(nonce: string, expiresAt: number): boolean {
      q('DELETE FROM nonces WHERE expires_at<=?').run(Date.now());
      return Number(q('INSERT OR IGNORE INTO nonces (nonce, expires_at) VALUES (?,?)').run(nonce, expiresAt).changes) === 1;
    },
    playerByStream(stream: string): Player | undefined {
      const r = q('SELECT * FROM players WHERE stream=? AND revoked_at IS NULL').get(stream) as Row | undefined;
      return r && toPlayer(r);
    },
    // admins & sessions
    totpStep(adminId: string): number | undefined {
      const r = q('SELECT totp_step FROM admins WHERE id=?').get(adminId) as Row | undefined;
      return r?.totp_step ?? undefined;
    },
    setTotpStep(adminId: string, step: number) { q('UPDATE admins SET totp_step=? WHERE id=?').run(step, adminId); },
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
