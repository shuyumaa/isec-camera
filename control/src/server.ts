import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildApp, makeCtx } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { startSweep } from './sweep.js';
import { startSync } from './isec-feed.js';
import { shareTurnSecret } from './turn.js';
import { sealTotpSecrets } from './totp.js';

const cfg = loadConfig();
if (process.env.TURN_SECRET_FILE) shareTurnSecret(cfg, process.env.TURN_SECRET_FILE);
const dbPath = process.env.DB_PATH ?? '/data/isec-camera.db';
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
const db = openDb(dbPath);
const ctx = makeCtx(db, cfg);
const app = await buildApp({ db, cfg, ctx });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
const stopSweep = startSweep(ctx), stopSync = startSync(ctx);
// Not at once: the version before this can't read sealed secrets, and the updater may still go back to it in the first minutes.
setTimeout(() => { try { sealTotpSecrets(ctx); } catch (e) { console.error(`couldn't seal the authenticator secrets: ${(e as Error).message}`); } }, 15 * 60_000).unref();
console.log('isec-camera control up');

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, async () => {
  stopSweep(); stopSync(); await app.close(); db.raw.close(); process.exit(0);
});
