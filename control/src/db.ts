import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { newStreamId } from './tokens.js';
import type { Consent } from './consent.js';

export interface Player { id: string; name: string; stream: string; createdAt: number; revokedAt: number | null; rotatedAt: number; seat: string | null; ref: string | null; team: string | null; /** An admin lets them use a VPN. */ vpnOk: boolean; /** An admin turned their mic or camera off for every viewer. */ muted: boolean; hidden: boolean }
export interface Viewer { id: string; name: string; stream: string | null; expiresAt: number | null; createdAt: number }
/** A camera station and the ISEC match on it. `endsAt`: when its cameras stop. `keep`: an admin chose to leave them on. */
export interface Station { n: number; match: string; status: string; endsAt: number | null; keep: boolean; stopped?: boolean }
export type CheckState = 'trying' | 'passed' | 'review' | 'refused';
/** Whether the person at one device is the player. `device` is '' until an admin's go-ahead is first used. */
export interface Check { id: string; basis: string | null; player: string; device: string; match: string; state: CheckState; tries: number; score: number | null; note: string; at: number; /** Mark of the network it was made on; null before this was kept. */ net: string | null }
/** `totpSecret` is sealed: see totp.ts. */
export interface Admin { id: string; username: string; pwHash: string; totpSecret: string }

const STEAM_SCHEMA = `CREATE TABLE IF NOT EXISTS viewer_steam (viewer_id TEXT NOT NULL REFERENCES viewers(id) ON DELETE CASCADE,
  steamid TEXT NOT NULL, who TEXT NOT NULL, PRIMARY KEY (viewer_id, steamid));`;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL, stream TEXT UNIQUE NOT NULL,
  token_hash TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS viewers (id TEXT PRIMARY KEY, name TEXT NOT NULL, stream TEXT,
  token_hash TEXT UNIQUE NOT NULL, token_enc TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER,
  parent_id TEXT REFERENCES viewers(id) ON DELETE CASCADE, scope_key TEXT);
CREATE TABLE IF NOT EXISTS seats (name TEXT PRIMARY KEY, stream TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admins (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, pw_hash TEXT NOT NULL, totp_secret TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invites (token_hash TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, totp_enc TEXT NOT NULL, invited_by TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
${STEAM_SCHEMA}
CREATE TABLE IF NOT EXISTS stations (n INTEGER PRIMARY KEY, match_id TEXT NOT NULL, status TEXT NOT NULL, ends_at INTEGER, keep INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS checks (id TEXT PRIMARY KEY, player_id TEXT NOT NULL, device TEXT NOT NULL, match_id TEXT NOT NULL, state TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0, score REAL, note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, UNIQUE (player_id, device));
CREATE TABLE IF NOT EXISTS photos (player_id TEXT PRIMARY KEY, at INTEGER NOT NULL, sealed BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS consents (player_id TEXT NOT NULL, device TEXT NOT NULL, match_id TEXT NOT NULL, who TEXT NOT NULL, what TEXT NOT NULL, wording TEXT NOT NULL,
  name TEXT NOT NULL, ref TEXT, at INTEGER NOT NULL, PRIMARY KEY (player_id, device, match_id, who, what, wording));
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS history_at ON history (at);
CREATE TABLE IF NOT EXISTS tests (player_id TEXT PRIMARY KEY, at INTEGER NOT NULL, report TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports (match_id TEXT NOT NULL, who TEXT NOT NULL, at INTEGER NOT NULL, report TEXT NOT NULL, PRIMARY KEY (match_id, who));
CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
`;

type Row = Record<string, any>;
// Normalize the seat separator on older installations without rewriting credentials.
const playerName = (r: Row): string => r.seat ? r.name.replace(/^(M[1-9]-[AB][1-6]) · /, '$1 ') : r.name;
const toPlayer = (r: Row): Player => ({ id: r.id, name: playerName(r), stream: r.stream, createdAt: r.created_at, revokedAt: r.revoked_at, rotatedAt: r.rotated_at ?? 0, seat: r.seat ?? null, ref: r.ref ?? null, team: r.team ?? null, vpnOk: !!r.vpn_ok, muted: !!r.muted, hidden: !!r.hidden });
const toStation = (r: Row): Station => ({ n: r.n, match: r.match_id, status: r.status, endsAt: r.ends_at, keep: !!r.keep, stopped: !!r.stopped });
const toCheck = (r: Row): Check => ({ id: r.id, basis: r.basis ?? null, player: r.player_id, device: r.device, match: r.match_id, state: r.state, tries: r.tries, score: r.score, note: r.note, at: r.at, net: r.net ?? null });
const toViewer = (r: Row): Viewer => ({ id: r.id, name: r.name, stream: r.stream, expiresAt: r.expires_at, createdAt: r.created_at });

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  // The command line (cli.ts) may write beside the server: wait for it rather than fail.
  db.exec('PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  db.exec(SCHEMA);
  // additive migrations for databases created by earlier versions
  const cols = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as Row[]).map(c => c.name));
  // Leave legacy assignments out of all viewer lookups. Keep the old table
  // for rollback and include it in the existing retention policy.
  const legacySteam = cols('steam').size > 0;
  if (!cols('players').has('rotated_at')) db.exec('ALTER TABLE players ADD COLUMN rotated_at INTEGER');
  for (const c of ['seat', 'ref', 'team', 'token_enc']) if (!cols('players').has(c)) db.exec(`ALTER TABLE players ADD COLUMN ${c} TEXT`);
  if (!cols('viewers').has('parent_id')) db.exec('ALTER TABLE viewers ADD COLUMN parent_id TEXT REFERENCES viewers(id) ON DELETE CASCADE');
  if (!cols('viewers').has('scope_key')) db.exec('ALTER TABLE viewers ADD COLUMN scope_key TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS viewer_grants (viewer_id TEXT NOT NULL REFERENCES viewers(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, stream TEXT NOT NULL, seat TEXT, team TEXT, position INTEGER NOT NULL,
      PRIMARY KEY (viewer_id, player_id), UNIQUE (viewer_id, stream));
    CREATE UNIQUE INDEX IF NOT EXISTS viewers_parent_scope ON viewers(parent_id, scope_key) WHERE parent_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS viewer_grants_player ON viewer_grants(player_id);
    CREATE TRIGGER IF NOT EXISTS derived_viewer_parent_changed AFTER UPDATE OF revoked_at,stream,expires_at ON viewers
      WHEN OLD.parent_id IS NULL AND (NEW.revoked_at IS NOT OLD.revoked_at OR NEW.stream IS NOT OLD.stream OR NEW.expires_at IS NOT OLD.expires_at) BEGIN
        UPDATE viewers SET revoked_at=COALESCE(NEW.revoked_at, CAST(strftime('%s','now') AS INTEGER)*1000), token_enc=NULL
        WHERE parent_id=NEW.id AND revoked_at IS NULL;
      END;
    CREATE TRIGGER IF NOT EXISTS derived_viewer_membership_changed AFTER UPDATE OF stream,revoked_at,seat,team ON players BEGIN
      UPDATE viewers SET revoked_at=CAST(strftime('%s','now') AS INTEGER)*1000, token_enc=NULL
      WHERE revoked_at IS NULL AND id IN (SELECT viewer_id FROM viewer_grants WHERE player_id=NEW.id
        AND (NEW.revoked_at IS NOT NULL OR stream IS NOT NEW.stream OR seat IS NOT NEW.seat OR team IS NOT NEW.team));
    END;
    CREATE TRIGGER IF NOT EXISTS derived_viewer_player_deleted BEFORE DELETE ON players BEGIN
      UPDATE viewers SET revoked_at=CAST(strftime('%s','now') AS INTEGER)*1000, token_enc=NULL
      WHERE revoked_at IS NULL AND id IN (SELECT viewer_id FROM viewer_grants WHERE player_id=OLD.id);
    END;`);
  if (!cols('players').has('vpn_ok')) db.exec('ALTER TABLE players ADD COLUMN vpn_ok INTEGER');
  for (const c of ['muted', 'hidden']) if (!cols('players').has(c)) db.exec(`ALTER TABLE players ADD COLUMN ${c} INTEGER`);
  if (!cols('admins').has('totp_step')) db.exec('ALTER TABLE admins ADD COLUMN totp_step INTEGER');
  if (!cols('invites').has('admin_id')) db.exec('ALTER TABLE invites ADD COLUMN admin_id TEXT');
  if (!cols('checks').has('basis')) db.exec('ALTER TABLE checks ADD COLUMN basis TEXT');
  if (!cols('checks').has('net')) db.exec('ALTER TABLE checks ADD COLUMN net TEXT');
  if (!cols('stations').has('stopped')) db.exec(`ALTER TABLE stations ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0;
    UPDATE stations SET stopped=1 WHERE ends_at IS NOT NULL AND status!='completed'`);
  // Revisions outlive cleared stations so an old dialog cannot reclaim a free slot.
  db.exec(`CREATE TABLE IF NOT EXISTS station_revisions (n INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
    INSERT OR IGNORE INTO station_revisions SELECT n, 1 FROM stations`);
  for (const event of ['insert', 'update', 'delete']) {
    const row = event === 'delete' ? 'OLD' : 'NEW';
    db.exec(`CREATE TRIGGER IF NOT EXISTS revision_${event} AFTER ${event} ON stations BEGIN
      INSERT INTO station_revisions VALUES (${row}.n, 1) ON CONFLICT(n) DO UPDATE SET revision=revision+1;
    END`);
  }
  const q = (sql: string) => db.prepare(sql);
  let inside = false;
  /** All of it is saved, or none. Inside another one it is part of that. `fn` can't wait for anything. */
  function tx<T>(fn: () => T): T {
    if (inside) return fn();
    db.exec('BEGIN IMMEDIATE'); inside = true;
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { if (db.isTransaction) db.exec('ROLLBACK'); throw e; }
    finally { inside = false; }
  }

  // Used on every signalling request and in every sweep.
  // Scope is NULL (all), a 12-character stream, or a station code such as M2.
  const active = q('SELECT seat FROM players WHERE stream=? AND revoked_at IS NULL');
  const hidden = q('SELECT 1 FROM players WHERE stream=? AND revoked_at IS NULL AND hidden=1');
  const oneStation = q('SELECT * FROM stations WHERE n=?');
  const allStations = q('SELECT * FROM stations ORDER BY n');
  const lastTest = q('SELECT at,report FROM tests WHERE player_id=?');
  const oneCheck = q('SELECT * FROM checks WHERE player_id=? AND device=?');
  const photoAt = q('SELECT at FROM photos WHERE player_id=?');
  const lineup = q(`SELECT id,stream,name,seat,team,ref,rotated_at,muted,hidden FROM players WHERE revoked_at IS NULL
    AND (? IS NULL OR stream=? OR substr(seat,1,2)=?) ORDER BY seat IS NULL,seat,created_at`);
  const activeViewer = q(`SELECT v.* FROM viewers v LEFT JOIN viewers parent ON parent.id=v.parent_id
    WHERE v.token_hash=? AND v.revoked_at IS NULL AND (v.expires_at IS NULL OR v.expires_at>?)
      AND (v.parent_id IS NULL OR (parent.id IS NOT NULL AND parent.parent_id IS NULL AND parent.revoked_at IS NULL
        AND (parent.expires_at IS NULL OR parent.expires_at>?)
        AND EXISTS (SELECT 1 FROM viewer_grants WHERE viewer_id=v.id)
        AND NOT EXISTS (SELECT 1 FROM viewer_grants grant_ LEFT JOIN players player ON player.id=grant_.player_id
          WHERE grant_.viewer_id=v.id AND (player.id IS NULL OR player.revoked_at IS NOT NULL
            OR player.stream IS NOT grant_.stream OR player.seat IS NOT grant_.seat OR player.team IS NOT grant_.team
            OR (parent.stream IS NOT NULL AND parent.stream IS NOT grant_.stream
              AND (player.seat IS NULL OR substr(player.seat,1,2) IS NOT parent.stream))))))`);
  const grantedLineup = q(`SELECT player.id,player.stream,player.name,player.seat,player.team,player.ref,player.rotated_at,player.muted,player.hidden
    FROM viewer_grants grant_ JOIN players player ON player.id=grant_.player_id
    WHERE grant_.viewer_id=? AND player.revoked_at IS NULL AND player.stream IS grant_.stream
      AND player.seat IS grant_.seat AND player.team IS grant_.team ORDER BY grant_.position`);
  const lineupRow = (r: Row) => ({ id: String(r.id), stream: String(r.stream), name: playerName(r), seat: r.seat as string | null,
    team: r.team as string | null, ref: (r.ref ?? null) as string | null, rotatedAt: Number(r.rotated_at ?? 0), muted: !!r.muted, hidden: !!r.hidden });
  return {
    raw: db, tx,
    /** `from`: the ISEC player this is, when an admin picked one. */
    createPlayer(name: string, tokenHash: string, tokenEnc: string | null = null, from: { ref: string | null; team: string | null } = { ref: null, team: null }): Player {
      const p = { id: randomUUID(), name, stream: newStreamId(), created_at: Date.now() };
      q('INSERT INTO players (id,name,stream,token_hash,created_at,token_enc,ref,team) VALUES (?,?,?,?,?,?,?,?)').run(p.id, name, p.stream, tokenHash, p.created_at, tokenEnc, from.ref, from.team);
      return { id: p.id, name, stream: p.stream, createdAt: p.created_at, revokedAt: null, rotatedAt: 0, seat: null, ref: from.ref, team: from.team, vpnOk: false, muted: false, hidden: false };
    },
    listPlayers(): Player[] {
      return (q('SELECT id,name,stream,created_at,revoked_at,rotated_at,seat,ref,team,vpn_ok,muted,hidden FROM players WHERE revoked_at IS NULL ORDER BY seat IS NULL, seat, created_at, rowid').all() as Row[]).map(toPlayer);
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
      return tx(() => {
        q('DELETE FROM checks WHERE player_id=?').run(id);   // the new link may go to someone else
        q('DELETE FROM tests WHERE player_id=?').run(id);
        return Number(q('UPDATE players SET token_hash=?, token_enc=?, rotated_at=?, vpn_ok=NULL WHERE id=? AND revoked_at IS NULL').run(tokenHash, tokenEnc, Date.now(), id).changes) === 1;
      });
    },
    allowVpn(id: string, ok: boolean): boolean { return Number(q('UPDATE players SET vpn_ok=? WHERE id=? AND revoked_at IS NULL').run(ok ? 1 : null, id).changes) === 1; },
    /** Turns the mic or the camera off, or on again. Gives the player if that changed anything. */
    setAir(id: string, what: 'muted' | 'hidden', off: boolean): Player | undefined {
      return Number(q(`UPDATE players SET ${what}=? WHERE id=? AND revoked_at IS NULL AND COALESCE(${what},0)<>?`).run(+off, id, +off).changes) ? this.playerById(id) : undefined;
    },
    isHidden(stream: string): boolean { return !!hidden.get(stream); },
    revokePlayer(id: string): Player | undefined {
      return tx(() => {
        const p = this.playerById(id);
        // free the stream id so a seat's stable stream can be given to the next player
        if (p) q('DELETE FROM checks WHERE player_id=?').run(id);
        if (p) q('DELETE FROM photos WHERE player_id=?').run(id);
        if (p) q('DELETE FROM tests WHERE player_id=?').run(id);
        if (p) q("UPDATE players SET revoked_at=?, stream=stream || '~' || substr(id,1,8), token_enc=NULL WHERE id=?").run(Date.now(), id);
        return p;
      });
    },
    createViewer(name: string, tokenHash: string, stream: string | null, expiresAt: number | null, tokenEnc: string | null = null): Viewer {
      const v = { id: randomUUID(), created_at: Date.now() };
      q('INSERT INTO viewers (id,name,stream,token_hash,token_enc,expires_at,created_at) VALUES (?,?,?,?,?,?,?)').run(v.id, name, stream, tokenHash, tokenEnc, expiresAt, v.created_at);
      return { id: v.id, name, stream, expiresAt, createdAt: v.created_at };
    },
    /** A bearer for exactly these current players. Reuses it until its parent or membership changes. */
    createDerivedViewer(parentHash: string, tokenHash: string, tokenEnc: string, streams: string[]): { viewer: Viewer; tokenEnc: string } | undefined {
      const now = Date.now(), parent = activeViewer.get(parentHash, now, now) as Row | undefined;
      if (!parent || parent.parent_id !== null || streams.length < 1 || streams.length > 6 || new Set(streams).size !== streams.length) return undefined;
      const covered = new Map(this.lineup(parent.stream as string | null).map(p => [p.stream, p]));
      const players = streams.map(stream => covered.get(stream));
      if (players.some(p => !p)) return undefined;
      const grants = players.map((p, position) => ({ ...p!, position }));
      const scopeKey = createHash('sha256').update(JSON.stringify(grants.map(p => [p.id, p.stream, p.seat, p.team]))).digest('hex');
      return tx(() => {
        const old = q('SELECT * FROM viewers WHERE parent_id=? AND scope_key=?').get(parent.id, scopeKey) as Row | undefined;
        if (old?.token_enc && activeViewer.get(old.token_hash, now, now)) return { viewer: toViewer(old), tokenEnc: String(old.token_enc) };
        // On rollback, older readers treat NULL as all cameras. Use a value
        // outside the stream and station namespaces so they grant no access.
        const row = { id: old?.id ?? randomUUID(), name: `${parent.name} view`, stream: 'scoped', expires_at: parent.expires_at ?? null, created_at: now };
        if (old) {
          q(`UPDATE viewers SET name=?,stream=?,token_hash=?,token_enc=?,expires_at=?,created_at=?,revoked_at=NULL
            WHERE id=?`).run(row.name, row.stream, tokenHash, tokenEnc, row.expires_at, now, row.id);
          q('DELETE FROM viewer_grants WHERE viewer_id=?').run(row.id);
        } else {
          q(`INSERT INTO viewers (id,name,stream,token_hash,token_enc,expires_at,created_at,parent_id,scope_key)
            VALUES (?,?,?,?,?,?,?,?,?)`).run(row.id, row.name, row.stream, tokenHash, tokenEnc, row.expires_at, now, parent.id, scopeKey);
        }
        const add = q('INSERT INTO viewer_grants (viewer_id,player_id,stream,seat,team,position) VALUES (?,?,?,?,?,?)');
        for (const p of grants) add.run(row.id, p.id, p.stream, p.seat, p.team, p.position);
        return { viewer: toViewer(row), tokenEnc };
      });
    },
    listViewers(): Viewer[] {
      return (q('SELECT id,name,stream,expires_at,created_at FROM viewers WHERE parent_id IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at').all(Date.now()) as Row[]).map(toViewer);
    },
    viewerTokenEnc(id: string): string | undefined {
      const r = q('SELECT token_enc FROM viewers WHERE id=? AND parent_id IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)').get(id, Date.now()) as Row | undefined;
      return r?.token_enc ?? undefined;
    },
    revokeViewer(id: string): boolean {
      return Number(q('UPDATE viewers SET revoked_at=?, token_enc=NULL WHERE id=? AND revoked_at IS NULL').run(Date.now(), id).changes) === 1;
    },
    viewerScope(tokenHash: string): string | null | undefined {
      const now = Date.now(), r = activeViewer.get(tokenHash, now, now) as Row | undefined;
      return r?.parent_id === null ? r.stream ?? null : undefined;
    },
    viewerKnown(tokenHash: string): boolean {
      const now = Date.now();
      return !!activeViewer.get(tokenHash, now, now);
    },
    viewerOf(tokenHash: string): { id: string; scope: string | null } | undefined {
      const now = Date.now(), r = activeViewer.get(tokenHash, now, now) as Row | undefined;
      return r?.parent_id === null ? { id: r.id, scope: r.stream ?? null } : undefined;
    },
    viewerActive(id: string): boolean { return !!q('SELECT 1 FROM viewers WHERE id=? AND parent_id IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)').get(id, Date.now()); },
    lineup(allowed: string | null) {
      return (lineup.all(allowed, allowed, allowed) as Row[]).map(lineupRow);
    },
    viewerLineup(tokenHash: string) {
      const now = Date.now(), viewer = activeViewer.get(tokenHash, now, now) as Row | undefined;
      if (!viewer) return [];
      if (viewer.parent_id === null) return this.lineup(viewer.stream ?? null);
      const feeds = (grantedLineup.all(viewer.id) as Row[]).map(lineupRow);
      if (feeds.length <= 1) return feeds;
      // A team shows five. Its sixth grant can replace a hidden camera, but cannot be viewed alongside all five.
      const visible = feeds.filter(p => !p.hidden), hidden = feeds.filter(p => p.hidden).slice(0, Math.max(0, 5 - visible.length));
      const chosen = new Set([...visible.slice(0, 5), ...hidden]);
      return feeds.filter(p => chosen.has(p));
    },
    /** Undefined for unknown or expired access, false for a PD whose scope excludes this stream. */
    viewerAccess(tokenHash: string, stream: string): boolean | undefined {
      const now = Date.now(), viewer = activeViewer.get(tokenHash, now, now) as Row | undefined;
      if (!viewer) return;
      if (viewer.parent_id !== null) return this.viewerLineup(tokenHash).some(p => p.stream === stream);
      const player = active.get(stream) as Row | undefined, allowed = viewer.stream ?? null;
      return !!player && (allowed === null || allowed === stream || player.seat?.split('-')[0] === allowed);
    },
    viewerAllows(tokenHash: string, stream: string): boolean { return this.viewerAccess(tokenHash, stream) === true; },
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
    createSeatPlayer(o: { seat: string; name: string; ref: string | null; team: string; tokenHash: string; tokenEnc: string }): Player {
      const id = randomUUID(), now = Date.now(), stream = this.seatStream(o.seat);
      q('INSERT INTO players (id,name,stream,token_hash,created_at,seat,ref,team,token_enc) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, o.name, stream, o.tokenHash, now, o.seat, o.ref, o.team, o.tokenEnc);
      return { id, name: o.name, stream, createdAt: now, revokedAt: null, rotatedAt: 0, seat: o.seat, ref: o.ref, team: o.team, vpnOk: false, muted: false, hidden: false };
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
    /** Who a Steam account is for this viewer: a player's `ref` on ISEC, or their id here. */
    steamPlayer(viewer: string, steamid: string): string | undefined { return (q('SELECT who FROM viewer_steam WHERE viewer_id=? AND steamid=?').get(viewer, steamid) as Row | undefined)?.who; },
    setSteamPlayer(viewer: string, steamid: string, who: string) { q('INSERT INTO viewer_steam (viewer_id,steamid,who) VALUES (?,?,?) ON CONFLICT(viewer_id,steamid) DO UPDATE SET who=excluded.who').run(viewer, steamid, who); },
    setting(name: string): string | undefined { return (q('SELECT value FROM settings WHERE name=?').get(name) as Row | undefined)?.value; },
    setSetting(name: string, value: string) { q('INSERT INTO settings (name,value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value').run(name, value); },
    // stations
    station(n: number): Station | undefined { const r = oneStation.get(n) as Row | undefined; return r && toStation(r); },
    stations(): Station[] { return (allStations.all() as Row[]).map(toStation); },
    stationRevision(n: number): number { return (q('SELECT revision FROM station_revisions WHERE n=?').get(n) as Row | undefined)?.revision ?? 0; },
    saveStation(s: Station) {
      q('INSERT INTO stations (n,match_id,status,ends_at,keep,stopped) VALUES (?,?,?,?,?,?) ON CONFLICT(n) DO UPDATE SET match_id=excluded.match_id,status=excluded.status,ends_at=excluded.ends_at,keep=excluded.keep,stopped=excluded.stopped')
        .run(s.n, s.match, s.status, s.endsAt, s.keep ? 1 : 0, s.stopped ? 1 : 0);
    },
    deleteStation(n: number) { q('DELETE FROM stations WHERE n=?').run(n); },
    // An admin's own photos of players. A new one starts the checks again.
    photoAt(player: string): number | undefined { return (photoAt.get(player) as Row | undefined)?.at; },
    photo(player: string): Buffer | undefined { const r = q('SELECT sealed FROM photos WHERE player_id=?').get(player) as Row | undefined; return r && Buffer.from(r.sealed); },
    savePhoto(player: string, sealed: Uint8Array, at = Date.now()) {
      return tx(() => {
        q('INSERT INTO photos (player_id,at,sealed) VALUES (?,?,?) ON CONFLICT(player_id) DO UPDATE SET at=max(excluded.at,at+1),sealed=excluded.sealed').run(player, at, sealed);
        q('DELETE FROM checks WHERE player_id=?').run(player);
      });
    },
    deletePhoto(player: string) { tx(() => { q('DELETE FROM photos WHERE player_id=?').run(player); q('DELETE FROM checks WHERE player_id=?').run(player); }); },
    // face checks
    check(player: string, device: string): Check | undefined { const r = oneCheck.get(player, device) as Row | undefined; return r && toCheck(r); },
    checkById(id: string): Check | undefined { const r = q('SELECT * FROM checks WHERE id=?').get(id) as Row | undefined; return r && toCheck(r); },
    checks(player?: string): Check[] { return (q('SELECT * FROM checks WHERE ? IS NULL OR player_id=? ORDER BY at').all(player ?? null, player ?? null) as Row[]).map(toCheck); },
    saveCheck(c: Omit<Check, 'id'>): Check {
      q(`INSERT INTO checks (id,player_id,device,match_id,state,tries,score,note,at,net,basis) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(player_id,device) DO UPDATE SET
        id=excluded.id,basis=excluded.basis,match_id=excluded.match_id,state=excluded.state,tries=excluded.tries,score=excluded.score,note=excluded.note,at=excluded.at,net=excluded.net`)
        .run(randomUUID(), c.player, c.device, c.match, c.state, c.tries, c.score, c.note, c.at, c.net, c.basis);
      return this.check(c.player, c.device)!;
    },
    bindCheck(id: string, device: string, net: string) { q('UPDATE checks SET device=?,net=? WHERE id=?').run(device, net, id); },
    deleteChecks(player: string) { q('DELETE FROM checks WHERE player_id=?').run(player); },
    deleteCheck(id: string) { q('DELETE FROM checks WHERE id=?').run(id); },
    /** The first time someone at this device agreed to this, in these words, for this match. */
    saveConsent(c: Consent, device: string) {
      q('INSERT OR IGNORE INTO consents (player_id,device,match_id,who,what,wording,name,ref,at) VALUES (?,?,?,?,?,?,?,?,?)').run(c.player, device, c.match, c.who, c.to, c.wording, c.name, c.ref, c.at);
    },
    consents(): Consent[] {
      return (q('SELECT * FROM consents ORDER BY at, rowid').all() as Row[]).map(r => ({ player: r.player_id, name: r.name, ref: r.ref, match: r.match_id, who: r.who, to: r.what, wording: r.wording, at: r.at }));
    },
    // a player's own test of their setup
    saveTest(player: string, report: string, at = Date.now()) { q('INSERT INTO tests (player_id,at,report) VALUES (?,?,?) ON CONFLICT(player_id) DO UPDATE SET at=excluded.at,report=excluded.report').run(player, at, report); },
    test(player: string): { at: number; report: string } | undefined { return lastTest.get(player) as { at: number; report: string } | undefined; },
    // what admins did
    addHistory(who: string, text: string, at: number) { q('INSERT INTO history (at,who,text) VALUES (?,?,?)').run(at, who, text); },
    didLately(who: string, text: string, since: number): boolean { return !!q('SELECT 1 FROM history WHERE at>? AND who=? AND text=? LIMIT 1').get(since, who, text); },
    history(before: number, limit: number): { id: number; at: number; who: string; text: string }[] { return (q('SELECT id,at,who,text FROM history WHERE id<? ORDER BY id DESC LIMIT ?').all(before, limit) as Row[]).map(r => ({ id: r.id, at: r.at, who: r.who, text: r.text })); },
    forgetHistory(until: number) { q('DELETE FROM history WHERE at<?').run(until); },
    // how cameras did in a match: see report.ts. `who`: the player's id on ISEC, or here
    saveReport(match: string, who: string, at: number, report: string) { q('INSERT INTO reports (match_id,who,at,report) VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET at=excluded.at, report=excluded.report').run(match, who, at, report); },
    reports: (match: string) => q('SELECT who, at, report FROM reports WHERE match_id=?').all(match) as { who: string; at: number; report: string }[],
    /** Their earlier matches, the last ones first. */
    reportsOf: (who: string, before: number, most: number) => q('SELECT report FROM reports WHERE who=? AND at<? ORDER BY at DESC LIMIT ?').all(who, before, most) as { report: string }[],
    reportedMatches: () => new Set((q('SELECT DISTINCT match_id FROM reports').all() as Row[]).map(r => r.match_id as string)),
    forgetReports(until: number) { q('DELETE FROM reports WHERE at<?').run(until); },
    /** Players removed before this, and all that names them: what they agreed to, and their Steam account. PDs whose access ended by then too. */
    forgetRemoved(until: number) {
      tx(() => {
        q('DELETE FROM players WHERE revoked_at<?').run(until);
        q('DELETE FROM consents WHERE at<? AND player_id NOT IN (SELECT id FROM players)').run(until);
        q('DELETE FROM viewer_steam WHERE who NOT IN (SELECT id FROM players UNION SELECT ref FROM players WHERE ref IS NOT NULL)').run();
        if (legacySteam) q('DELETE FROM steam WHERE who NOT IN (SELECT id FROM players UNION SELECT ref FROM players WHERE ref IS NOT NULL)').run();
        q('DELETE FROM viewers WHERE revoked_at<? OR expires_at<?').run(until, until);
      });
    },
    // admins & sessions
    listAdmins(): { id: string; username: string }[] { return (q('SELECT id,username FROM admins ORDER BY username').all() as Row[]).map(r => ({ id: r.id, username: r.username })); },
    /** Signs the person out everywhere and cancels the invites they made. The last admin stays. */
    deleteAdmin(id: string): boolean {
      return tx(() => {
        const name = this.adminById(id)?.username;
        if (!name || Number(q('DELETE FROM admins WHERE id=? AND (SELECT COUNT(*) FROM admins)>1').run(id).changes) !== 1) return false;
        q('DELETE FROM invites WHERE invited_by=? OR admin_id=?').run(name, id);   // or they could let themselves back in
        q('DELETE FROM sessions WHERE admin_id=?').run(id);
        return true;
      });
    },
    /** `admin`: the account it sets up again. Without one it makes a new account. */
    createInvite(i: { tokenHash: string; username: string; totpEnc: string; invitedBy: string; expiresAt: number; admin?: string }) {
      q('DELETE FROM invites WHERE expires_at<=? OR username=? COLLATE NOCASE').run(Date.now(), i.username);
      q('INSERT INTO invites (token_hash,username,totp_enc,invited_by,expires_at,admin_id) VALUES (?,?,?,?,?,?)').run(i.tokenHash, i.username, i.totpEnc, i.invitedBy, i.expiresAt, i.admin ?? null);
    },
    invite(tokenHash: string): { username: string; totpEnc: string; invitedBy: string; admin: string | null } | undefined {
      const r = q('SELECT * FROM invites WHERE token_hash=? AND expires_at>?').get(tokenHash, Date.now()) as Row | undefined;
      return r && { username: r.username, totpEnc: r.totp_enc, invitedBy: r.invited_by, admin: r.admin_id ?? null };
    },
    listInvites(): { username: string; expiresAt: number; again: boolean }[] {
      return (q('SELECT username,expires_at,admin_id FROM invites WHERE expires_at>? ORDER BY username').all(Date.now()) as Row[]).map(r => ({ username: r.username, expiresAt: r.expires_at, again: !!r.admin_id }));
    },
    /** True once: whoever takes the invite gets the account. */
    takeInvite(tokenHash: string): boolean { return Number(q('DELETE FROM invites WHERE token_hash=? AND expires_at>?').run(tokenHash, Date.now()).changes) === 1; },
    cancelInvite(username: string): boolean { return Number(q('DELETE FROM invites WHERE username=?').run(username).changes) === 1; },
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
    /** Signs them out everywhere, except in the session `but`. */
    setPassword(id: string, pwHash: string, but = '') {
      tx(() => { q('UPDATE admins SET pw_hash=? WHERE id=?').run(pwHash, id); q('DELETE FROM sessions WHERE admin_id=? AND id_hash<>?').run(id, but); });
    },
    /** A new password and authenticator. `step`: of the code that proved it, which can't be used again. */
    setSignIn(id: string, pwHash: string, totpSecret: string, step: number): boolean {
      return tx(() => { this.setPassword(id, pwHash); return Number(q('UPDATE admins SET totp_secret=?,totp_step=? WHERE id=?').run(totpSecret, step, id).changes) === 1; });
    },
    adminSecrets(): Pick<Admin, 'id' | 'totpSecret'>[] { return (q('SELECT id,totp_secret FROM admins').all() as Row[]).map(r => ({ id: r.id, totpSecret: r.totp_secret })); },
    /** Overwrites the old ones, in the files too. */
    replaceTotpSecrets(admins: Pick<Admin, 'id' | 'totpSecret'>[]) {
      db.exec('PRAGMA secure_delete=ON');
      try { tx(() => { for (const a of admins) q('UPDATE admins SET totp_secret=? WHERE id=?').run(a.totpSecret, a.id); }); }
      finally { db.exec('PRAGMA secure_delete=OFF'); }
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },
    adminByUsername(username: string): Admin | undefined {
      // Any capitals will do. Of two that differ only in those, each is still found by its own.
      const r = q('SELECT * FROM admins WHERE username=? COLLATE NOCASE ORDER BY username=? DESC LIMIT 1').get(username, username) as Row | undefined;
      return r && { id: r.id, username: r.username, pwHash: r.pw_hash, totpSecret: r.totp_secret };
    },
    adminById(id: string): Admin | undefined {
      const r = q('SELECT * FROM admins WHERE id=?').get(id) as Row | undefined;
      return r && { id: r.id, username: r.username, pwHash: r.pw_hash, totpSecret: r.totp_secret };
    },
    /** False if the admin was removed in the meantime. */
    createSession(idHash: string, adminId: string, csrf: string, expiresAt: number): boolean {
      q('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());
      return Number(q('INSERT INTO sessions (id_hash,admin_id,csrf,expires_at) SELECT ?,id,?,? FROM admins WHERE id=?').run(idHash, csrf, expiresAt, adminId).changes) === 1;
    },
    sessionByIdHash(idHash: string): { adminId: string; csrf: string } | undefined {
      const r = q('SELECT * FROM sessions WHERE id_hash=? AND expires_at>? AND admin_id IN (SELECT id FROM admins)').get(idHash, Date.now()) as Row | undefined;
      return r && { adminId: r.admin_id, csrf: r.csrf };
    },
    deleteSession(idHash: string) { q('DELETE FROM sessions WHERE id_hash=?').run(idHash); },
  };
}
