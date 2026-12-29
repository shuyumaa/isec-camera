import type { FastifyInstance } from 'fastify';
import { dropStream, type Ctx } from '../app.js';
import { requireAdmin, session } from './auth.js';
import { newToken, isStreamId } from '../tokens.js';
import type { Player } from '../db.js';
import { dashboardPage, homePage } from '../views/pages.js';
import { qrSvg } from '../qr.js';
import { endsIn, matchInfo, PRACTICE, rosterOf } from '../stations.js';
import { names } from '../history.js';
import { lastTest } from '../rehearsal.js';

const UUID = /^[0-9a-f-]{36}$/;
export const cleanName = (v: unknown, max = 48): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim();
  return s.length >= 1 && s.length <= max ? s : null;
};

export function registerAdmin(app: FastifyInstance, ctx: Ctx) {
  const api = requireAdmin(ctx, 'api');
  const noStore = { 'Cache-Control': 'no-store' };

  app.get('/', async (req, reply) => {
    const s = session(ctx, req);
    return reply.headers(noStore).type('text/html').send((s ? dashboardPage({ csrf: s.csrf, user: ctx.db.adminById(s.adminId)?.username ?? '' })
      : homePage()).v);
  });

  app.get('/api/status', { preHandler: api }, async (_req, reply) => {
    const now = Date.now();
    const players = ctx.db.listPlayers().map(row => {
      const p = { ...row, roster: rosterOf(ctx, row), check: ctx.faces.summary(row), photo: ctx.faces.photo(row), photoV: ctx.faces.photoVersion(row), vpn: ctx.vpn.summary(row), test: lastTest(ctx, row, now) };
      const station = ctx.direct.online(p.stream, now), rep = ctx.reported.get(p.stream);
      if (station?.player !== p.id) return { ...p, live: null };
      const sent = rep && now - rep.at < 10_000 && rep.at >= station.since ? rep : undefined;
      return { ...p, live: { since: station.since, views: station.views, kbps: sent?.kbps ?? 0,
        ...(sent && (sent.relay !== undefined || sent.loss !== undefined) ? {
          route: sent.relay === undefined ? 'Unknown' : sent.relay ? 'Relayed' : 'Direct', upload: sent.kbps ?? null, loss: sent.loss ?? null,
        } : {}),
        ...(sent ? { width: sent.width, height: sent.height, fps: sent.fps, why: sent.why, camera: sent.camera, tools: sent.tools } : {}) } };
    });
    return reply.headers(noStore).send({ players, viewers: ctx.db.listViewers(), checks: ctx.faces.pending(), face: ctx.faces.mode(),
      stations: ctx.db.stations().map(s => ({ n: s.n, revision: ctx.db.stationRevision(s.n), endsIn: endsIn(s, now), keep: s.keep, match: matchInfo(ctx, ctx.isec.match(s.match)), practice: s.match === PRACTICE })), origin: ctx.cfg.publicOrigin, now });
  });

  app.get<{ Querystring: { before?: string } }>('/api/history', { preHandler: api }, async (req, reply) => {
    const { before } = req.query;
    if (before !== undefined && !/^\d{1,15}$/.test(before)) return reply.code(400).send({ error: 'bad request' });
    return reply.headers(noStore).send({ entries: ctx.history.page(before === undefined ? undefined : Number(before)) });
  });

  // Everyone on ISEC, for adding some of them without a match.
  app.get('/api/roster', { preHandler: api }, async (_req, reply) => reply.headers(noStore).send({
    teams: ctx.isec.feed.teams.filter(t => t.players.length).sort((a, b) => a.name.localeCompare(b.name, 'en')).map(t => ({ name: t.name, school: t.school,
      players: [...t.players].sort((a, b) => Number(a.benched) - Number(b.benched)).map(p => ({ ref: p.slug, name: p.nickname, photo: p.photo, benched: p.benched })) })) }));

  /** Creates a player with their own camera link. `ref` is their id on ISEC. */
  const create = (name: string, ref: string | null) => {
    const { token, hash } = newToken();
    const player = ctx.db.createPlayer(name, hash, ctx.box.seal(token), { ref, team: ref && (ctx.isec.teamOf(ref)?.name.slice(0, 48) ?? null) });
    return { player, link: `${ctx.cfg.publicOrigin}/p/#${token}` };
  };
  const gone = 'This player is no longer on ISEC.';

  app.post('/api/players', { preHandler: api }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>, ref = b.ref === undefined ? null : String(b.ref);
    const known = ref === null ? undefined : ctx.isec.player(ref);
    if (ref !== null && !known) return reply.code(400).send({ error: gone });
    const name = cleanName(known?.nickname ?? b.name);
    if (!name) return reply.code(400).send({ error: 'Enter a name between 1 and 48 characters.' });
    const { player, link } = create(name, ref);
    ctx.history.by(req, `Added ${name}`);
    return reply.code(201).headers(noStore).send({ player, link, qr: qrSvg(link) });
  });

  // Several from ISEC at once: all of them, or none.
  app.post('/api/players/many', { preHandler: api }, async (req, reply) => {
    const refs = (req.body as { refs?: unknown } | undefined)?.refs;
    if (!Array.isArray(refs) || !refs.length || refs.length > 300 || !refs.every(r => typeof r === 'string')) return reply.code(400).send({ error: 'Choose up to 300 players.' });
    const chosen = [...new Set(refs as string[])].map(ref => ({ ref, name: cleanName(ctx.isec.player(ref)?.nickname) }));
    if (chosen.some(c => !c.name)) return reply.code(400).send({ error: gone });
    const ids = ctx.db.tx(() => chosen.map(c => create(c.name!, c.ref).player.id));
    ctx.history.by(req, `Added ${names(chosen as { name: string }[])}`);
    return reply.code(201).headers(noStore).send({ ids });
  });

  app.post<{ Params: { id: string } }>('/api/players/:id/rotate', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not found' });
    const p = ctx.db.playerById(req.params.id);
    if (!p) return reply.code(404).send({ error: 'not found' });
    const { token, hash } = newToken();
    ctx.db.rotatePlayerToken(p.id, hash, ctx.box.seal(token));
    ctx.vpn.forget(p.id);
    dropStream(ctx, p.stream);   // ends whatever used the old link
    ctx.history.by(req, `Replaced the camera link of ${p.name}`);
    const link = `${ctx.cfg.publicOrigin}/p/#${token}`;
    return reply.headers(noStore).send({ link, qr: qrSvg(link), player: ctx.db.playerById(p.id) });
  });

  app.post<{ Params: { id: string } }>('/api/players/:id/vpn', { preHandler: api }, async (req, reply) => {
    const allow = (req.body as { allow?: unknown } | undefined)?.allow;
    if (typeof allow !== 'boolean') return reply.code(400).send({ error: 'bad request' });
    if (!UUID.test(req.params.id) || !ctx.db.allowVpn(req.params.id, allow)) return reply.code(404).send({ error: 'not found' });
    ctx.history.by(req, `${allow ? 'Allowed a VPN' : 'Blocked VPNs'} for ${ctx.db.playerById(req.params.id)!.name}`);
    return reply.send({ ok: true });
  });

  // Mics and cameras on air, for one player or a whole team.
  app.post('/api/players/air', { preHandler: api }, async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>, { ids } = b;
    const what = (['muted', 'hidden'] as const).filter(k => typeof b[k] === 'boolean');
    if (!Array.isArray(ids) || !ids.length || ids.length > 300 || !ids.every(id => typeof id === 'string' && UUID.test(id)) || what.length !== 1) return reply.code(400).send({ error: 'bad request' });
    const off = b[what[0]!] as boolean, changed: Player[] = [];
    for (const id of ids as string[]) {
      const p = ctx.db.setAir(id, what[0]!, off);
      if (p) changed.push(p);
      if (p && what[0] === 'hidden' && off) ctx.direct.cut(p.stream); else if (p) ctx.direct.wake(p.stream);
    }
    if (changed.length) ctx.history.by(req, `${what[0] === 'muted' ? off ? 'Muted' : 'Unmuted' : off ? 'Hid the camera of' : 'Showed the camera of'} ${names(changed)}`);
    return reply.send({ ok: true });
  });

  // The player's current link and QR code (token stored sealed with DATA_KEY, like PD tokens).
  app.get<{ Params: { id: string } }>('/api/players/:id/link', { preHandler: api }, async (req, reply) => {
    const enc = UUID.test(req.params.id) ? ctx.db.playerTokenEnc(req.params.id) : undefined;
    const token = enc ? ctx.box.open(enc) : null;
    if (!token) return reply.code(404).send({ error: 'not found' });
    ctx.history.seen(req, `Opened the camera link of ${ctx.db.playerById(req.params.id)!.name}`);
    const link = `${ctx.cfg.publicOrigin}/p/#${token}`;
    return reply.headers(noStore).send({ link, qr: qrSvg(link) });
  });

  app.post<{ Params: { id: string } }>('/api/players/:id/revoke', { preHandler: api }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: 'not found' });
    const p = ctx.db.revokePlayer(req.params.id);
    if (!p) return reply.code(404).send({ error: 'not found' });
    ctx.vpn.forget(p.id);
    dropStream(ctx, p.stream);
    ctx.history.by(req, `Removed ${p.name}`);
    return reply.send({ ok: true });
  });

  const viewerName = (id: string) => ctx.db.listViewers().find(v => v.id === id)?.name ?? '';
  app.post('/api/viewers', { preHandler: api }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    const name = cleanName(b.name);
    if (!name) return reply.code(400).send({ error: 'Enter a name between 1 and 48 characters.' });
    let stream: string | null = null;
    if (b.stream != null) {
      const station = typeof b.stream === 'string' && /^M[1-9]$/.test(b.stream) && ctx.db.lineup(b.stream).length > 0;
      if (!station && (!isStreamId(b.stream) || !ctx.db.playerStreamActive(b.stream))) return reply.code(400).send({ error: 'Choose an active player.' });
      stream = b.stream;
    }
    const hours = b.hours === undefined ? 0 : b.hours;
    if (!Number.isFinite(hours) || hours < 0 || hours > 24 * 30) return reply.code(400).send({ error: 'Choose an expiry of up to 30 days.' });
    const { token, hash } = newToken();
    const v = ctx.db.createViewer(name, hash, stream, hours ? Date.now() + hours * 3600_000 : null, ctx.box.seal(token));
    ctx.history.by(req, `Created the PD access ${name}`);
    return reply.code(201).headers(noStore).send({ viewer: v, token });
  });

  app.get<{ Params: { id: string } }>('/api/viewers/:id/token', { preHandler: api }, async (req, reply) => {
    const enc = UUID.test(req.params.id) ? ctx.db.viewerTokenEnc(req.params.id) : undefined;
    const token = enc ? ctx.box.open(enc) : null;
    if (!token) return reply.code(404).send({ error: 'not found' });
    ctx.history.seen(req, `Copied a link of the PD access ${viewerName(req.params.id)}`);
    return reply.headers(noStore).send({ token });
  });

  app.post<{ Params: { id: string } }>('/api/viewers/:id/revoke', { preHandler: api }, async (req, reply) => {
    const name = viewerName(req.params.id);
    if (!UUID.test(req.params.id) || !ctx.db.revokeViewer(req.params.id)) return reply.code(404).send({ error: 'not found' });
    ctx.history.by(req, `Revoked the PD access ${name}`);
    return reply.send({ ok: true });
  });
}
