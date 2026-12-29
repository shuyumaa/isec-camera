import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Ctx } from './app.js';
import { cleanName } from './routes/admin.js';
import { followMatches, followPlayers } from './stations.js';
import { createGate } from './ratelimit.js';

/*
 * Reads teams, rosters, events, matches and player photos from isec.net.cn (GET /api/camera/v1/…), signed with the same
 * HMAC as ISEC's own requests to us. The last good copy is kept in the database, so an outage of ISEC changes nothing here.
 */
export interface FeedPlayer { slug: string; nickname: string; name: string; role: string; benched: boolean; under14: boolean | null; photo: string | null; photoByTeam: boolean }
export interface FeedTeam { slug: string; name: string; tag: string; school: string; coach: string; players: FeedPlayer[] }
export interface FeedEvent { slug: string; name: string; startDate: string; endDate: string }
export type MatchStatus = 'live' | 'upcoming' | 'completed';
export interface FeedMatch { id: string; event: string; stage: string; bestOf: number; status: MatchStatus; start: string; teamA: string; teamB: string; seriesA: number; seriesB: number }
export interface Feed { version: string; teams: FeedTeam[]; events: FeedEvent[]; matches: FeedMatch[] }

const MAX_FEED = 8 * 1024 * 1024, MAX_IMAGE = 4 * 1024 * 1024, MAX_IMAGES = 32 * 1024 * 1024, RETRY_MS = 10 * 60_000, STALE_MS = 2 * 60_000;
/** An id on ISEC. It is made from the name and keeps the letters of any script, Chinese ones too. */
export const ISEC_ID = /^[\p{L}\p{N}._-]{1,96}$/u;
export const PHOTO = /^[0-9a-f-]{36}(-a)?\.(png|jpg|webp)$/;
const slug = (v: unknown) => typeof v === 'string' && ISEC_ID.test(v) ? v : '';
const text = (v: unknown, max = 80) => typeof v === 'string' ? cleanName(v.slice(0, 400), 400)?.slice(0, max) ?? '' : '';
const whole = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 100 ? v as number : 0;
const list = (v: unknown): any[] => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];

/** Takes only the fields we use, cleaned. A record without an id is left out. */
export function parseFeed(raw: string): Feed {
  const b = JSON.parse(raw);
  if (!b || !Array.isArray(b.teams) || !Array.isArray(b.matches)) throw new Error('unexpected feed');
  return {
    version: text(b.version),
    teams: list(b.teams).slice(0, 2000).map(t => ({
      slug: slug(t.slug), name: text(t.name), tag: text(t.tag, 8), school: text(t.school), coach: text(t.coach),
      players: list(t.players).slice(0, 50).map(p => ({
        slug: slug(p.slug), nickname: text(p.nickname, 40), name: text(p.name), role: text(p.role, 16), benched: p.benched === true, under14: typeof p.under14 === 'boolean' ? p.under14 : null,
        photo: typeof p.photo === 'string' && PHOTO.test(p.photo) ? p.photo : null, photoByTeam: p.photoByTeam !== false,
      })).filter(p => p.slug && p.nickname),
    })).filter(t => t.slug && t.name),
    events: list(b.events).slice(0, 2000).map(e => ({ slug: slug(e.slug), name: text(e.name), startDate: text(e.startDate, 10), endDate: text(e.endDate, 10) })).filter(e => e.slug),
    matches: list(b.matches).slice(0, 20_000).map(m => ({
      id: slug(m.id), event: slug(m.event), stage: text(m.stage), bestOf: whole(m.bestOf), status: m.status as MatchStatus,
      start: typeof m.start === 'string' && !Number.isNaN(Date.parse(m.start)) ? new Date(m.start).toISOString() : '',
      teamA: slug(m.teamA), teamB: slug(m.teamB), seriesA: whole(m.seriesA), seriesB: whole(m.seriesB),
    })).filter(m => m.id && m.start && ['live', 'upcoming', 'completed'].includes(m.status)),
  };
}

const EMPTY: Feed = { version: '', teams: [], events: [], matches: [] };
export interface SyncState { at: number | null; error: string | null }

export function createIsec(o: { origin: string; secret: string | undefined; saved: string | undefined; save(raw: string): void; fetch?: typeof fetch }) {
  const get = o.fetch ?? fetch;
  let feed = EMPTY, etag = '';
  try { if (o.saved) feed = parseFeed(o.saved); } catch { /* fetched again below */ }
  let pending: Promise<boolean> | undefined;
  const requesters = new Set<() => boolean>();
  const state: SyncState = { at: null, error: null };
  const images = new Map<string, { at: number; body: Buffer }>(), loading = new Map<string, Promise<Buffer | undefined>>();
  const failed = new Map<string, number>();
  const isPhoto = (path: string) => path.startsWith('photo/');
  const sizeOf = (photos: boolean) => { let n = 0; for (const [k, i] of images) if (isPhoto(k) === photos) n += i.body.length; return n; };
  const gate = createGate(6, 500);   // the player picker asks for every face at once

  /** A connection ISEC had already closed fails at once, and works the second time. */
  const read = (...a: Parameters<typeof readOnce>) => readOnce(...a).catch(e => { if (e instanceof TypeError) return readOnce(...a); throw e; });
  async function readOnce(path: string, max: number, headers: Record<string, string> = {}) {
    if (!o.secret) throw new Error('ISEC isn’t connected');
    const full = '/api/camera/v1/' + path, ts = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(18).toString('base64url');
    const sig = createHmac('sha256', o.secret).update(['GET', full, ts, nonce, createHash('sha256').update('').digest('hex')].join('\n')).digest('hex');
    const r = await get(o.origin + full, { redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { ...headers, 'x-isec-timestamp': ts, 'x-isec-nonce': nonce, 'x-isec-signature': sig } });
    const chunks: Uint8Array[] = []; let size = 0;
    if (r.status === 200) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
      if ((size += c.byteLength) > max) throw new Error('ISEC sent too much');
      chunks.push(c);
    } else await r.body?.cancel();
    return { status: r.status, etag: r.headers.get('etag') ?? '', body: Buffer.concat(chunks) };
  }
  const why = (status: number) => status === 401 ? 'ISEC refused the shared key. CAMERA_SECRET there must equal ISEC_SECRET here.'
    : status === 404 ? 'ISEC doesn’t have the camera feed yet. Update the ISEC site.' : `ISEC answered with ${status}.`;

  return {
    state,
    get feed() { return feed; },
    get configured() { return !!o.secret; },
    /** What an admin should know: one missed sync isn't worth a warning, the next one is seconds away. */
    problem: (now = Date.now()) => state.error && (state.at === null || now - state.at > STALE_MS) ? state.error : null,
    /** True when something changed. */
    sync(authorized: () => boolean = () => true): Promise<boolean> {
      requesters.add(authorized);
      if (pending) return pending;
      pending = (async () => {
        try {
          const r = await read('feed', MAX_FEED, etag ? { 'if-none-match': etag } : {});
          // The background timer may share this request with a signed-out admin.
          if (![...requesters].some(active => active())) return false;
          if (r.status !== 200 && !(r.status === 304 && etag)) throw new Error(why(r.status));
          if (r.status === 200) {
            const raw = r.body.toString('utf8');
            const next = parseFeed(raw);
            o.save(raw);
            feed = next; etag = r.etag;
          }
          state.at = Date.now(); state.error = null;
          return r.status === 200;
        } catch (e) {
          if (!state.error) console.error(`ISEC sync: ${(e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message}`);
          state.error = e instanceof TypeError || (e as Error).name === 'TimeoutError' ? 'Couldn’t reach isec.net.cn.' : (e as Error).message;
          return false;
        }
      })().finally(() => { pending = undefined; requesters.clear(); });
      return pending;
    },
    /** Fetches the photos that aren't here yet, a few at a time, so that nobody waits for them. Forgets the ones ISEC no longer shows. */
    async warm(now = Date.now()): Promise<void> {
      const want = new Set(feed.teams.flatMap(t => t.players).flatMap(p => p.photo ? ['photo/' + p.photo] : []));
      for (const k of [...images.keys(), ...failed.keys()]) if (isPhoto(k) && !want.has(k)) { images.delete(k); failed.delete(k); }
      const todo = [...want].filter(k => !images.has(k) && now - (failed.get(k) ?? 0) > RETRY_MS);
      const next = async (): Promise<void> => {
        const path = sizeOf(true) < MAX_IMAGES - MAX_IMAGE ? todo.shift() : undefined;   // one more must not push another out
        if (!path) return;
        if (!await this.image(path)) failed.set(path, now);
        return next();
      };
      await Promise.all([next(), next()]);
    },
    /** A picture from ISEC, kept in memory. A photo's file never changes, a new one gets a new name; the rest are kept for an hour. */
    async image(path: string): Promise<Buffer | undefined> {
      const hit = images.get(path);
      if (hit && (isPhoto(path) || Date.now() - hit.at < 3600_000)) return hit.body;
      const busy = loading.get(path);
      if (busy) return busy;
      const load = (async () => {
        const r = await gate.run(() => read(path, MAX_IMAGE)).catch(() => undefined);
        if (r?.status !== 200) return undefined;
        images.delete(path);
        images.set(path, { at: Date.now(), body: r.body });
        let size = sizeOf(isPhoto(path));   // large face pictures don't push out photos
        for (const [k, i] of images) { if (size <= MAX_IMAGES) break; if (isPhoto(k) === isPhoto(path)) { images.delete(k); size -= i.body.length; } }
        return r.body;
      })().finally(() => loading.delete(path));
      loading.set(path, load);
      return load;
    },
    match: (id: string) => feed.matches.find(m => m.id === id),
    teamOf: (ref: string) => feed.teams.find(t => t.players.some(p => p.slug === ref)),
    team: (id: string) => feed.teams.find(t => t.slug === id),
    event: (id: string) => feed.events.find(e => e.slug === id),
    player(ref: string): FeedPlayer | undefined { for (const t of feed.teams) { const p = t.players.find(x => x.slug === ref); if (p) return p; } return undefined; },
  };
}
export type Isec = ReturnType<typeof createIsec>;

// Retry station reconciliation even when the feed itself returned 304.
export async function syncStations(ctx: Ctx, authorized: () => boolean = () => true) {
  await ctx.isec.sync(authorized);
  if (!authorized() || ctx.isec.state.error) return;
  try { followMatches(ctx); followPlayers(ctx); }
  catch { ctx.isec.state.error = 'Station sync failed. Retry.'; }
}

/** Keeps the copy fresh: every 10 s, and every 20 s while ISEC can't be reached. */
export function startSync(ctx: Ctx) {
  if (!ctx.isec.configured) return () => {};
  let timer: NodeJS.Timeout, stopped = false, warming = false;
  const warm = async () => { if (warming) return; warming = true; try { await ctx.isec.warm(); } finally { warming = false; } };
  const run = async () => {
    try { await syncStations(ctx); if (!ctx.isec.state.error) void warm(); } catch (e) { console.error(`sync failed: ${(e as Error).message}`); }
    if (!stopped) timer = setTimeout(run, ctx.isec.state.error ? 20_000 : 10_000);
  };
  void run();
  return () => { stopped = true; clearTimeout(timer); };
}
