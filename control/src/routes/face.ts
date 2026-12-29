import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../app.js';
import type { Player } from '../db.js';
import { FRAME_BYTES, PHOTO_BYTES } from '../face-math.js';
import { bearer, hashToken, isToken } from '../tokens.js';
import { vpnOn } from '../vpn.js';
import { cameraName, parseReport } from '../rehearsal.js';
import { directOnly, iceServers } from '../turn.js';
import { hasEnded, stationOf } from '../stations.js';
import { requireAdmin, stillSignedIn } from './auth.js';

const UUID = /^[0-9a-f-]{36}$/;
const later = 'Too many tries. Wait a minute, then try again.';

export function faceRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); });
    const api = requireAdmin(ctx, 'api');
    /** Under its version (?v=) a photo never changes, so the browser may keep it. */
    const keep = (req: FastifyRequest, reply: FastifyReply, version: string | null, seconds = 31536000) => {
      if (version && (req.query as Record<string, unknown>).v === version) reply.header('Cache-Control', `private, max-age=${seconds}, immutable`);
    };
    /** Their ISEC photo, which is on isec.net.cn as well. */
    const isecPhoto = async (ref: string | null, req: FastifyRequest, reply: FastifyReply) => {
      const photo = ref ? ctx.isec.player(ref)?.photo : undefined, body = photo ? await ctx.isec.image('photo/' + photo) : undefined;
      if (!body) return reply.code(404).send();
      keep(req, reply, photo!);
      return reply.type('image/webp').send(body);
    };

    /** Player link and this browser's own key, both in the body. */
    const who = (req: FastifyRequest, reply: FastifyReply): { p: Player; device: string } | undefined => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const p = isToken(b.token) ? ctx.db.playerByTokenHash(hashToken(b.token)) : undefined;
      if (!ctx.limit.player.hit(p?.id, req.ip)) { reply.code(429).send({ error: later }); return; }
      if (!p) { reply.code(404).send({ error: 'This camera link no longer works. Ask an admin for a new one.' }); return; }
      const vpn = ctx.vpn.on(p, req.ip);
      if (vpn) { vpnOn(reply, vpn); return; }
      if (!isToken(b.device)) { reply.code(400).send({ error: 'bad request' }); return; }
      return { p, device: hashToken(b.device) };
    };
    app.post('/api/player/check/begin', async (req, reply) => {
      const w = who(req, reply);
      const { consent, camera } = (req.body ?? {}) as Record<string, unknown>;
      return !w ? reply : ctx.faces.begin(w.p, w.device, consent, cameraName(camera) ?? undefined) ?? reply.code(412).send({ error: 'Reload this page and agree to the check first.' });
    });

    /** Someone who could go live now, for the test of their setup. */
    const tester = (req: FastifyRequest, reply: FastifyReply) => {
      const b = (req.body ?? {}) as Record<string, unknown>, p = isToken(b.token) ? ctx.db.playerByTokenHash(hashToken(b.token)) : undefined;
      if (!ctx.limit.test.hit(p?.id, req.ip)) { reply.code(429).send({ error: later }); return; }
      const w = who(req, reply);
      if (!w) return;
      if (hasEnded(stationOf(ctx, w.p)) || !ctx.faces.allowed(w.p, w.device, req.ip)) { reply.code(403).send({ error: 'Finish the setup first.' }); return; }
      return w.p;
    };
    // The page sends its picture to itself through the relay, so that is all it gets.
    app.post('/api/player/test/begin', async (req, reply) => { const p = tester(req, reply); return !p ? reply : directOnly(ctx) ? { directOnly: true, ice: [] } : { ice: iceServers(ctx.cfg, p.id).slice(1) }; });
    app.post('/api/player/test', async (req, reply) => {
      const p = tester(req, reply);
      if (!p) return reply;
      if (directOnly(ctx)) return reply.code(409).send({ error: 'Relay test disabled.' });
      const report = parseReport((req.body as Record<string, unknown>).report);
      if (!report) return reply.code(400).send({ error: 'bad request' });
      ctx.db.saveTest(p.id, JSON.stringify(report));
      return reply.code(204).send();
    });

    // A player's own face, for the top of their page. A photo an admin added is never sent to a camera link.
    app.get('/api/player/photo', async (req, reply) => {
      const hash = bearer(req), p = hash ? ctx.db.playerByTokenHash(hash) : undefined;
      reply.header('Vary', 'Authorization');
      if (!ctx.limit.player.hit(p?.id, req.ip)) return reply.code(429).send({ error: later });
      return isecPhoto(p?.ref ?? null, req, reply);
    });

    await app.register(async pictures => {
      pictures.removeAllContentTypeParsers();
      pictures.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
      pictures.post('/api/player/check', { bodyLimit: 2 * FRAME_BYTES,
        // Runs before the body is read, so a stranger can't make the server take in a megabyte.
        onRequest: async (req, reply) => {
          const hash = bearer(req), device = req.headers['x-device'], p = hash ? ctx.db.playerByTokenHash(hash) : undefined;
          if (!ctx.limit.check.hit(p?.id, req.ip)) return reply.code(429).header('Retry-After', '30').send({ error: later });
          if (!p) return reply.code(404).send({ error: 'This camera link no longer works. Ask an admin for a new one.' });
          const vpn = ctx.vpn.on(p, req.ip);
          if (vpn) return vpnOn(reply, vpn);
          if (!isToken(device)) return reply.code(400).send({ error: 'bad request' });
          (req as any).who = { p, device: hashToken(device) };
        } }, async (req, reply) => {
        const { p, device } = (req as any).who as { p: Player; device: string };
        const id = String(req.headers['x-check'] ?? '');
        const r = Buffer.isBuffer(req.body) ? await ctx.faces.submit(p, device, req.ip, id, req.body, req.headers['x-ask'] === '1') : null;
        return r ?? reply.code(409).send({ error: 'That took too long. Try again.' });
      });
      // Raw RGB, made in the admin's browser: this server never decodes an image file.
      pictures.post<{ Params: { id: string } }>('/api/players/:id/photo', { bodyLimit: PHOTO_BYTES, onRequest: api }, async (req, reply) => {
        const p = UUID.test(req.params.id) ? ctx.db.playerById(req.params.id) : undefined;
        if (!p) return reply.code(404).send({ error: 'not found' });
        if (!Buffer.isBuffer(req.body) || req.body.length !== PHOTO_BYTES) return reply.code(400).send({ error: 'bad request' });
        const wrong = await ctx.faces.setPhoto(p, req.body, () => stillSignedIn(ctx, req));
        if (wrong) return reply.code(wrong.code).send({ error: wrong.error });
        ctx.history.by(req, `Added a photo of ${p.name}`);
        return { ok: true };
      });
    });

    // ---- admin ----
    app.post<{ Params: { id: string } }>('/api/players/:id/photo/remove', { preHandler: api }, async (req, reply) => {
      const p = UUID.test(req.params.id) ? ctx.db.playerById(req.params.id) : undefined;
      if (!p) return reply.code(404).send({ error: 'not found' });
      ctx.faces.removePhoto(p);
      ctx.history.by(req, `Removed the photo of ${p.name}`);
      return { ok: true };
    });
    app.post<{ Params: { id: string } }>('/api/checks/:id', { preHandler: api }, async (req, reply) => {
      const action = (req.body as any)?.action;
      if (!['approve', 'refuse', 'retry'].includes(action)) return reply.code(400).send({ error: 'bad request' });
      const c = UUID.test(req.params.id) ? ctx.db.checkById(req.params.id) : undefined, name = c && ctx.db.playerById(c.player)?.name;
      if (!c || !ctx.faces.decide(c.id, action)) return reply.code(404).send({ error: 'This check is already settled.' });
      ctx.history.by(req, action === 'retry' ? `Gave ${name} more tries` : `${action === 'approve' ? 'Approved' : 'Refused'} ${name}`);
      return { ok: true };
    });
    for (const which of ['front', 'turned'] as const) app.get<{ Params: { id: string } }>(`/api/checks/:id/picture${which === 'turned' ? '/turned' : ''}`, { preHandler: api }, async (req, reply) => {
      const bmp = UUID.test(req.params.id) ? ctx.faces.picture(req.params.id, which) : undefined;
      return bmp ? reply.type('image/bmp').send(bmp) : reply.code(404).send();
    });
    app.post<{ Params: { id: string } }>('/api/players/:id/recheck', { preHandler: api }, async (req, reply) => {
      const p = UUID.test(req.params.id) ? ctx.db.playerById(req.params.id) : undefined;
      if (!p) return reply.code(404).send({ error: 'not found' });
      ctx.faces.recheck(p);
      ctx.history.by(req, `Asked ${p.name} to check in again`);
      return { ok: true };
    });
    app.post<{ Params: { id: string } }>('/api/players/:id/allow', { preHandler: api }, async (req, reply) => {
      const p = UUID.test(req.params.id) ? ctx.db.playerById(req.params.id) : undefined;
      if (!p) return reply.code(404).send({ error: 'not found' });
      ctx.faces.allow(p);
      ctx.history.by(req, `Skipped the check of ${p.name}`);
      return { ok: true };
    });
    app.get<{ Params: { id: string } }>('/api/players/:id/photo', { preHandler: api }, async (req, reply) => {
      const p = UUID.test(req.params.id) ? ctx.db.playerById(req.params.id) : undefined, own = p && ctx.faces.ownPhoto(p);
      if (!own) return isecPhoto(p?.ref ?? null, req, reply);
      keep(req, reply, ctx.faces.photoVersion(p), 12 * 3600);   // as long as a sign-in lasts
      return reply.type('image/bmp').send(own);
    });
    app.get<{ Params: { ref: string } }>('/api/roster/:ref/photo', { preHandler: api }, async (req, reply) => isecPhoto(req.params.ref, req, reply));
    app.get('/api/isec-logo', { preHandler: api }, async (_req, reply) => {
      const body = await ctx.isec.image('logo');
      return body ? reply.type('image/webp').send(body) : reply.code(404).send();
    });
  };
}
