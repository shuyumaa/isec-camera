import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { qrSvg } from '../qr.js';
import type { Ctx } from '../app.js';
import type { Player } from '../db.js';
import { newToken } from '../tokens.js';
import { cleanName } from './admin.js';

/*
 * Server-to-server provisioning for isec.net.cn. ISEC sends a station's lineup (who sits in which seat);
 * this server keeps one player per seat, with a stable stream (so the PD's HLS URL never changes when a
 * substitute comes in) and returns each player's camera link and QR code. Nobody types player data in.
 *
 * Auth: HMAC-SHA256 over METHOD \n PATH \n TIMESTAMP \n NONCE \n sha256(body), key = ISEC_SECRET.
 * Timestamp must be within 5 minutes; each nonce is accepted once (stored in SQLite, survives restarts).
 */
const SKEW_S = 300;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const REF = /^[A-Za-z0-9._-]{1,64}$/;
type Seat = { seat: string; ref: string; name: string; team: string };

export const seatName = (station: number, side: 'A' | 'B', order: number) => `M${station}-${side}${order}`;

function verify(ctx: Ctx, req: FastifyRequest, raw: string): boolean {
  const secret = ctx.cfg.isecSecret!;
  const h = req.headers;
  const ts = String(h['x-isec-timestamp'] ?? ''), nonce = String(h['x-isec-nonce'] ?? ''), sig = String(h['x-isec-signature'] ?? '');
  if (!/^\d{1,12}$/.test(ts) || !NONCE.test(nonce) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > SKEW_S) return false;
  const msg = [req.method, req.url, ts, nonce, createHash('sha256').update(raw).digest('hex')].join('\n');
  const want = createHmac('sha256', secret).update(msg).digest();
  if (!timingSafeEqual(want, Buffer.from(sig, 'hex'))) return false;
  return ctx.db.useNonce(nonce, Date.now() + 2 * SKEW_S * 1000);   // only after the signature checks out
}

function parseLineup(station: number, raw: string): Seat[] | null {
  let b: any; try { b = JSON.parse(raw); } catch { return null; }
  if (!b || typeof b !== 'object' || !Array.isArray(b.players) || b.players.length > 12) return null;
  const teamName = (side: 'A' | 'B') => cleanName(b.teams?.[side]?.name) ?? side;
  const out: Seat[] = [], seen = new Set<string>();
  for (const p of b.players) {
    const side = p?.side, order = p?.order, name = cleanName(p?.name);
    if ((side !== 'A' && side !== 'B') || !Number.isInteger(order) || order < 1 || order > 6 || !name || typeof p.ref !== 'string' || !REF.test(p.ref)) return null;
    const seat = seatName(station, side, order);
    if (seen.has(seat)) return null;
    seen.add(seat);
    out.push({ seat, ref: p.ref, name, team: teamName(side) });
  }
  return out;
}

export function isecRoutes(ctx: Ctx) {
  const updating = new Set<number>();
  return async (app: FastifyInstance) => {
    // Keep the exact bytes: the signature covers the body as sent.
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));

    const view = (p: Player) => {
      const enc = ctx.db.playerTokenEnc(p.id), token = enc ? ctx.box.open(enc) : null;
      const link = token ? `${ctx.cfg.publicOrigin}/p/#${token}` : null;
      const qr = link ? qrSvg(link) : null;
      return { seat: p.seat, ref: p.ref, name: p.name.replace(/^M\d-[AB]\d /, ''), team: p.team, link, qr, hls: `${p.stream}/index.m3u8` };
    };
    const current = (station: number) => ({ station, hlsBase: `${ctx.cfg.publicOrigin}/hls/<viewer-token>/`, seats: ctx.db.seatPlayers(`M${station}-`).map(view) });

    const guard = async (req: FastifyRequest<{ Params: { n: string } }>, raw: string): Promise<number | 404 | 401 | 400> => {
      if (!ctx.cfg.isecSecret) return 404;
      if (!verify(ctx, req, raw)) return 401;
      const n = /^[1-9]$/.test(req.params.n) ? Number(req.params.n) : 0;
      return n || 400;
    };

    app.get<{ Params: { n: string } }>('/api/isec/v1/stations/:n', async (req, reply) => {
      const g = await guard(req, '');
      if (g === 404 || g === 401 || g === 400) return reply.code(g).send({ error: g === 401 ? 'bad signature' : g === 400 ? 'bad station' : 'not found' });
      return reply.header('Cache-Control', 'no-store').send(current(g));
    });

    app.put<{ Params: { n: string } }>('/api/isec/v1/stations/:n', async (req, reply) => {
      const raw = typeof req.body === 'string' ? req.body : '';
      const g = await guard(req, raw);
      if (g === 404 || g === 401 || g === 400) return reply.code(g).send({ error: g === 401 ? 'bad signature' : g === 400 ? 'bad station' : 'not found' });
      const want = parseLineup(g, raw);
      if (!want) return reply.code(400).send({ error: 'bad lineup' });

      // Don't let overlapping requests assign a seat while its old publisher is being kicked.
      if (updating.has(g)) return reply.code(409).send({ error: 'Station update in progress' });
      updating.add(g);
      try {
        const have = new Map(ctx.db.seatPlayers(`M${g}-`).map(p => [p.seat!, p]));
        const wanted = new Map(want.map(s => [s.seat, s]));
        const kicks: Promise<boolean>[] = [];
        for (const [seat, p] of have) {
          if (wanted.get(seat)?.ref === p.ref) continue;
          ctx.db.revokePlayer(p.id);
          ctx.reported.delete(p.stream);
          kicks.push(ctx.onRevoke(p.stream));
          have.delete(seat);
        }
        await Promise.all(kicks);
        for (const s of want) {
          const name = `${s.seat} ${s.name}`;
          const existing = have.get(s.seat);
          if (existing && ctx.db.playerById(existing.id)) {
            if (existing.name !== name || existing.team !== s.team) ctx.db.updateSeatLabel(existing.id, name, s.team);
            continue;
          }
          const { token, hash } = newToken();
          ctx.db.createSeatPlayer({ seat: s.seat, name, ref: s.ref, team: s.team, tokenHash: hash, tokenEnc: ctx.box.seal(token) });
        }
        return reply.header('Cache-Control', 'no-store').send(current(g));
      } finally { updating.delete(g); }
    });
  };
}
