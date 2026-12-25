import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildApp, makeCtx } from './app.js';
import { buildInternal } from './internal.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createMtx } from './mtx.js';
import { createPackager } from './packager.js';
import { startPoller } from './live.js';

const cfg = loadConfig();
const dbPath = process.env.DB_PATH ?? '/data/isec-camera.db';
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
const db = openDb(dbPath);
const ctx = makeCtx(db, cfg);
const mtx = createMtx(cfg.mtxApi, cfg.hookSecret);
const pk = createPackager({ cfg, keyring: ctx.keyring, onEvent: (s, m) => console.warn(`[packager ${s}] ${m}`) });
ctx.onRevoke = async (stream) => { ctx.direct.drop(stream); const ok = await mtx.kick(stream).catch(() => false); await pk.stop(stream); ctx.live.delete(stream); return ok; };

ctx.kickReader = id => mtx.kickSession(id);

const app = await buildApp({ db, cfg, ctx });
const internal = await buildInternal(ctx);
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
await internal.listen({ host: '0.0.0.0', port: Number(process.env.INTERNAL_PORT ?? 3001) });
const stopPoll = startPoller(ctx, mtx, pk);
console.log('isec-camera control up');

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, async () => {
  stopPoll(); await pk.stopAll(); await app.close(); await internal.close(); db.raw.close(); process.exit(0);
});
