import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import type { Ctx } from './app.js';
import { hashToken, isToken, isStreamId } from './tokens.js';

const PATH_RE = /^live\/([a-z0-9]{12})$/;
const eq = (a: unknown, b: string) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Internal-only listener: MediaMTX auth hook, Caddy forward_auth for HLS, key server. Never routed publicly. */
export async function buildInternal(ctx: Ctx) {
  const app = Fastify({ bodyLimit: 8 * 1024, logger: false });
  app.setErrorHandler((err: any, _q, reply) => reply.code(err.statusCode && err.statusCode < 500 ? err.statusCode : 500).send());

  app.post('/internal/mtx-auth', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ip = typeof b.ip === 'string' ? b.ip.slice(0, 64) : '?';
    const deny = () => { ctx.limit.hookFail.hit(ip); return reply.code(401).send(); };
    const path = typeof b.path === 'string' ? b.path : '';
    switch (b.action) {
      case 'publish': {
        // an IP that keeps failing is blocked for the rest of the window, even with a valid token
        if (ctx.limit.hookFail.blocked(ip)) return reply.code(401).send();
        const m = PATH_RE.exec(path);
        if (!m || b.protocol !== 'webrtc' || !isToken(b.token)) return deny();
        const p = ctx.db.playerByTokenHash(hashToken(b.token));
        if (!p || p.stream !== m[1]) return deny();
        return reply.code(200).send();
      }
      case 'read':
        if (PATH_RE.test(path) && b.protocol === 'rtsp' && eq(b.user, ctx.cfg.readUser) && eq(b.password, ctx.cfg.readPass)) return reply.code(200).send();
        return deny();
      case 'api':
        if (eq(b.user, 'control') && eq(b.password, ctx.cfg.hookSecret)) return reply.code(200).send();
        return deny();
      default:
        return deny();
    }
  });
  // Caddy forward_auth for every playlist/segment request: /hls/<viewer>/<stream>/...
  const viewerOk = (vt: string, stream: string) => isToken(vt) && isStreamId(stream) && ctx.db.viewerAllows(hashToken(vt), stream);
  app.get<{ Params: { vt: string; stream: string } }>('/internal/hls-auth/:vt/:stream', async (req, reply) =>
    reply.code(viewerOk(req.params.vt, req.params.stream) ? 200 : 403).send());

  app.get<{ Params: { vt: string; stream: string; id: string } }>('/internal/hlskey/:vt/:stream/:id', async (req, reply) => {
    const { vt, stream, id } = req.params;
    if (!viewerOk(vt, stream)) return reply.code(403).send();
    const key = ctx.keyring.get(stream, id);
    if (!key) return reply.code(404).send();
    return reply.header('Cache-Control', 'private, no-store').type('application/octet-stream').send(key);
  });
  return app;
}
