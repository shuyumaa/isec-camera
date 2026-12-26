import { Worker } from 'node:worker_threads';
import { randomBytes, randomInt } from 'node:crypto';
import { dropStream, type Ctx } from './app.js';
import type { Check, Player } from './db.js';
import type { Look, Result } from './face-worker.js';
import { FRAME_BYTES, PHOTO_BYTES } from './face-math.js';
import { stationOf } from './stations.js';

/*
 * Makes sure the person at a camera is the player we expect, before that device may go live.
 * auto:   the server compares two pictures with the photo an admin added, or else the ISEC photo. After three misses, or whenever it can't decide
 *         (no photo, too many waiting, engine trouble), an admin looks instead.
 * manual: an admin always looks.
 * Pictures from the camera live in memory only, until an admin decides or two hours pass. No face template is kept anywhere.
 * An admin's own photo of a player is stored sealed, and deleted with the player.
 */
export type Mode = 'auto' | 'manual' | 'off';
export const TRIES = 3;
const SAME = 0.363;              // OpenCV's published cosine threshold for this SFace model
const SAME_TURNED = 0.3;         // front against side view of one person, who has just turned
const MIN_FACE = 70, STRAIGHT = 0.4, TURNED = 0.4;
const VALID_MS = 24 * 3600_000, PICTURE_MS = 2 * 3600_000, SIDE_MS = 3 * 60_000, IDLE_MS = 5 * 60_000, JOB_MS = 30_000;
const WAITING = 6;               // about ten seconds of work on one core; beyond that an admin is faster
const MAX_PENDING = 3;           // devices waiting per player

export interface Engine { compare(photo: Uint8Array, front: Uint8Array, side: Uint8Array): Promise<Result>; /** Whether a photo has a face to compare with. */ look(photo: Uint8Array): Promise<Look>; busy(): boolean; close(): void }

/** One worker, one job at a time, started when needed and stopped when idle, so it uses no memory during the show. */
export function createEngine(): Engine {
  type Job = { photo: Uint8Array; front?: Uint8Array; side?: Uint8Array; done: (r: any) => void; fail: (e: Error) => void };
  const queue: Job[] = [];
  let worker: Worker | undefined, ready = false, current: Job | undefined, idle: NodeJS.Timeout | undefined, limit: NodeJS.Timeout | undefined;
  const settle = (e: Error | null, r?: Result | Look) => {
    clearTimeout(limit);
    const job = current; current = undefined;
    if (e) job?.fail(e); else job?.done(r);
    next();
  };
  function stop() { clearTimeout(idle); clearTimeout(limit); const w = worker; worker = undefined; ready = false; void w?.terminate(); }
  function broken(e: Error) { stop(); if (current) settle(e); else for (const j of queue.splice(0)) j.fail(e); }
  function start() {
    const w = worker = new Worker(new URL('./face-worker.js', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 256 } });
    w.unref();
    w.on('message', (m: { ready?: true; result?: Result; look?: Look; error?: string }) => {
      if (worker !== w) return;
      if (m.ready) { ready = true; next(); } else settle(m.error ? new Error(m.error) : null, m.result ?? m.look);
    });
    w.on('error', e => { if (worker === w) broken(e as Error); });
    w.on('exit', () => { if (worker === w) broken(new Error('face worker stopped')); });
  }
  function next() {
    clearTimeout(idle);
    if (current) return;
    if (!queue.length) { idle = setTimeout(stop, IDLE_MS); idle.unref(); return; }
    if (!worker) start();
    if (!ready) return;
    current = queue.shift()!;
    limit = setTimeout(() => broken(new Error('face check took too long')), JOB_MS);
    worker!.postMessage({ photo: current.photo, front: current.front, side: current.side });
  }
  return {
    compare: (photo, front, side) => new Promise((done, fail) => { queue.push({ photo, front, side, done, fail }); next(); }),
    look: photo => new Promise((done, fail) => { queue.push({ photo, done, fail }); next(); }),
    busy: () => queue.length + (current ? 1 : 0) >= WAITING,
    close() { for (const j of queue.splice(0)) j.fail(new Error('closing')); stop(); },
  };
}

/** A square RGB picture as a BMP, which needs no encoder. */
function bmp(rgb: Uint8Array): Buffer {
  const n = rgb.length, size = Math.sqrt(n / 3), b = Buffer.alloc(54 + n);   // sizes are multiples of four, so rows need no padding
  b.write('BM'); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(size, 18); b.writeInt32LE(-size, 22);
  b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(n, 34);
  for (let i = 0; i < n; i += 3) { b[54 + i] = rgb[i + 2]!; b[55 + i] = rgb[i + 1]!; b[56 + i] = rgb[i]!; }
  return b;
}

export type Status = 'off' | 'needed' | Check['state'];
type Retake = 'noface' | 'many' | 'small' | 'front' | 'turn';
export type Reply = { state: Status; left?: number; retake?: Retake };

export function createFaces(ctx: () => Ctx, engine: Engine = createEngine()) {
  const pictures = new Map<string, { at: number; rgb: Buffer }>();
  const sides = new Map<string, { side: 'left' | 'right'; id: string; at: number }>();
  const working = new Set<string>();
  const mode = (): Mode => { const v = ctx().db.setting('face'); return v === 'manual' || v === 'off' ? v : 'auto'; };
  const match = (p: Player) => stationOf(ctx(), p)?.match ?? '';
  /** Someone who isn't on ISEC is checked once an admin has added a photo: before that there is nothing to compare with. */
  const applies = (p: Player) => mode() !== 'off' && (p.ref !== null || ctx().db.photoAt(p.id) !== undefined);
  /** A request whose picture is gone, after a restart or two hours, is no use to an admin: the page takes a new one. */
  const settled = (c: Check) => c.state !== 'trying' && (c.state !== 'review' || pictures.has(c.id));
  const fresh = (c: Check, p: Player, now: number) => c.match === match(p) && now - c.at < VALID_MS;

  function current(p: Player, device: string, now = Date.now()): Check | undefined {
    const db = ctx().db, own = db.check(p.id, device);
    if (own && fresh(own, p, now)) return own;
    // An admin let this player in before any device had asked: the first device to use the link gets it.
    const open = db.check(p.id, '');
    if (!open || open.state !== 'passed' || !fresh(open, p, now)) return;
    if (own) db.deleteCheck(own.id);
    db.bindCheck(open.id, device);
    return db.check(p.id, device);
  }
  const tried = (p: Player) => ctx().db.checks(p.id).filter(c => c.state !== 'passed' && fresh(c, p, Date.now())).reduce((n, c) => n + c.tries, 0);
  const ownPhoto = (id: string) => { const sealed = ctx().db.photo(id); return sealed && ctx().box.openBytes(sealed) || undefined; };
  /** What was decided so far no longer counts, on air or not. */
  function startOver(p: Player, change: () => void) {
    for (const c of ctx().db.checks(p.id)) pictures.delete(c.id);
    change();
    if (applies(p)) dropStream(ctx(), p.stream);
  }
  const save = (p: Player, device: string, c: Partial<Check> & Pick<Check, 'state'>) =>
    ctx().db.saveCheck({ tries: 0, score: null, note: '', ...c, player: p.id, device, match: match(p), at: Date.now() });

  function review(p: Player, device: string, note: string, front: Uint8Array, score: number | null = null, tries = ctx().db.check(p.id, device)?.tries ?? 0): Reply {
    const db = ctx().db, waiting = db.checks(p.id).filter(c => c.state === 'review' && c.device !== device);
    for (const c of waiting.slice(0, Math.max(0, waiting.length - MAX_PENDING + 1))) {
      if (fresh(c, p, Date.now())) tries += c.tries;   // a dropped request takes its place, not its tries: they still count
      pictures.delete(c.id); db.deleteCheck(c.id);
    }
    const c = save(p, device, { state: 'review', note, score, tries });
    pictures.delete(c.id);
    pictures.set(c.id, { at: Date.now(), rgb: Buffer.from(front) });
    if (pictures.size > 100) pictures.delete(pictures.keys().next().value!);
    return { state: 'review' };
  }

  return {
    mode, engine,
    setMode(m: Mode) { ctx().db.setSetting('face', m); },
    status(p: Player, device: string): Reply {
      if (!applies(p)) return { state: 'off' };
      const c = current(p, device);
      if (c && settled(c)) return { state: c.state };
      const left = Math.max(0, TRIES - tried(p));
      return { state: 'needed', left };
    },
    allowed(p: Player, device: string | undefined) { return !applies(p) || (device !== undefined && current(p, device)?.state === 'passed'); },

    /** Which way to turn is decided here and used once, so a picture taken beforehand is of little use. */
    begin(p: Player, device: string) {
      const now = Date.now(), key = p.id + device;
      for (const [k, s] of sides) if (now - s.at > SIDE_MS) sides.delete(k);
      const s = { side: randomInt(2) ? 'left' as const : 'right' as const, id: randomBytes(12).toString('base64url'), at: now };
      sides.set(key, s);
      return { side: s.side, id: s.id };
    },

    /** `shots`: looking straight ahead, then turned to the side that begin() asked for. The first alone goes straight to an admin. */
    async submit(p: Player, device: string, id: string, shots: Buffer): Promise<Reply | null> {
      const key = p.id + device, asked = sides.get(key), known = this.status(p, device);
      if (known.state !== 'needed') return known;
      if (![FRAME_BYTES, 2 * FRAME_BYTES].includes(shots.length) || !asked || asked.id !== id || Date.now() - asked.at > SIDE_MS || working.has(p.id)) return null;
      sides.delete(key);
      const front = shots.subarray(0, FRAME_BYTES), side = shots.subarray(FRAME_BYTES);
      if (mode() === 'manual') return review(p, device, 'manual', front);
      if (!side.length) return review(p, device, 'asked', front);
      if (!known.left) return review(p, device, 'tries', front);
      const own = ctx().db.photoAt(p.id), { photo, photoByTeam } = (own === undefined && p.ref && ctx().isec.player(p.ref)) || {};
      if (own === undefined && !photo) return review(p, device, 'nophoto', front);
      // A team can change its players' photos, so on its own that photo proves nothing.
      if (photoByTeam) return review(p, device, 'teamphoto', front);
      if (engine.busy()) return review(p, device, 'busy', front);
      working.add(p.id);
      let r: Result;
      try {
        const reference = photo ? await ctx().isec.image('face/' + photo) : ownPhoto(p.id);
        if (reference?.length !== PHOTO_BYTES) return review(p, device, 'nophoto', front);
        r = await engine.compare(reference, front, side);
      } catch (e) {
        console.error(`face check failed: ${(e as Error).message}`);
        return review(p, device, 'engine', front);
      } finally { working.delete(p.id); }
      // The link, photo, match or setting may have changed meanwhile.
      const still = ctx().db.playerById(p.id);
      if (!still || still.rotatedAt !== p.rotatedAt || ctx().db.photoAt(p.id) !== own) return null;
      const then = this.status(still, device);
      if (then.state !== 'needed') return then;

      if (r.photo.faces !== 1) return review(p, device, 'nophoto', front);
      // A poor picture says nothing about who it is, so it doesn't cost a try.
      const retake: Retake | undefined = !r.front.faces || !r.side.faces ? 'noface' : r.front.faces > 1 || r.side.faces > 1 ? 'many'
        : r.front.size < MIN_FACE ? 'small' : Math.abs(r.front.turn) > STRAIGHT ? 'front'
        : (asked.side === 'left' ? r.side.turn : -r.side.turn) < TURNED ? 'turn' : undefined;
      if (retake) return { state: 'needed', left: then.left!, retake };
      if (r.match >= SAME && r.same >= SAME_TURNED) { save(p, device, { state: 'passed', score: r.match }); return { state: 'passed' }; }
      const tries = (ctx().db.check(p.id, device)?.tries ?? 0) + 1;
      if (then.left! <= 1) return review(p, device, 'tries', front, r.match, tries);
      save(p, device, { state: 'trying', tries, score: r.match });
      return { state: 'needed', left: then.left! - 1 };
    },

    // ---- admin ----
    pending() {
      const now = Date.now();
      return ctx().db.checks().flatMap(c => {
        const p = c.state === 'review' ? ctx().db.playerById(c.player) : undefined;
        return p && applies(p) && fresh(c, p, now) && pictures.has(c.id) ? [{ id: c.id, player: c.player, note: c.note, score: c.score, at: c.at, picture: true }] : [];
      });
    },
    /** The player's best standing, for the board. */
    summary(p: Player): Status {
      if (!applies(p)) return 'off';
      const now = Date.now(), all = ctx().db.checks(p.id).filter(c => fresh(c, p, now) && settled(c)).map(c => c.state);
      return (['passed', 'review', 'refused'] as const).find(s => all.includes(s)) ?? 'needed';
    },
    decide(id: string, action: 'approve' | 'refuse' | 'retry'): boolean {
      const db = ctx().db, c = db.checkById(id), p = c && db.playerById(c.player);
      if (!c || !p) return false;
      pictures.delete(id);
      if (action === 'retry') { for (const x of db.checks(p.id)) if (x.state !== 'passed') { pictures.delete(x.id); db.deleteCheck(x.id); } return true; }
      save(p, c.device, { state: action === 'approve' ? 'passed' : 'refused', note: 'admin', tries: action === 'refuse' ? TRIES : 0 });   // refused: another browser starts with no tries left
      if (action === 'refuse' && db.checks(p.id).every(x => x.state !== 'passed')) dropStream(ctx(), p.stream);
      return true;
    },
    /** Where the photo comes from, and whether face recognition may use it. */
    photo(p: Player): 'own' | 'isec' | 'team' | null {
      if (ctx().db.photoAt(p.id) !== undefined) return 'own';
      const x = p.ref ? ctx().isec.player(p.ref) : undefined;
      return !x?.photo ? null : x.photoByTeam ? 'team' : 'isec';
    },
    /** Changes with the photo, so a browser can keep each one. */
    photoVersion: (p: Player) => { const own = ctx().db.photoAt(p.id); return own !== undefined ? String(own) : (p.ref && ctx().isec.player(p.ref)?.photo) || null; },
    ownPhoto: (p: Player) => { const rgb = ownPhoto(p.id); return rgb && bmp(rgb); },
    /** Takes an admin's photo of a player if a face can be recognised in it. Returns what's wrong with it otherwise. */
    async setPhoto(p: Player, rgb: Uint8Array): Promise<{ code: number; error: string } | null> {
      const no = (error: string, code = 422) => ({ code, error });
      if (engine.busy()) return no('The face check is busy. Try again in a moment.', 503);
      let l: Look;
      try { l = await engine.look(rgb); }
      catch (e) { console.error(`photo check failed: ${(e as Error).message}`); return no('Couldn’t check the photo. Try again.', 503); }
      if (!l.faces) return no('No face found in this photo.');
      if (l.faces > 1) return no('Use a photo with one person in it.');
      if (l.size < MIN_FACE) return no('The face is too small. Crop the photo closer.');
      if (Math.abs(l.turn) > STRAIGHT) return no('Use a photo where they look straight ahead.');
      const still = ctx().db.playerById(p.id);
      if (!still) return no('not found', 404);
      startOver(still, () => ctx().db.savePhoto(p.id, ctx().box.sealBytes(rgb)));
      return null;
    },
    removePhoto(p: Player) { startOver(p, () => ctx().db.deletePhoto(p.id)); },
    /** Takes back every pass, on air or not. */
    recheck(p: Player) { startOver(p, () => ctx().db.deleteChecks(p.id)); },
    allow(p: Player) { save(p, '', { state: 'passed', note: 'admin' }); },
    picture(id: string): Buffer | undefined { const rgb = pictures.get(id)?.rgb; return rgb && bmp(rgb); },
    sweep(now = Date.now()) { for (const [id, x] of pictures) if (now - x.at > PICTURE_MS) pictures.delete(id); },
    close() { engine.close(); pictures.clear(); },
  };
}
export type Faces = ReturnType<typeof createFaces>;
