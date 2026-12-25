import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Config, Ctx } from './app.js';

const HOUR = 3600;
const hmac = (alg: string, key: string, v: string) => createHmac(alg, key).update(v);

/** The key shared with the relay (coturn) and used for nothing else. */
export const turnSecret = (cfg: Config) => hmac('sha256', cfg.dataKey, 'turn').digest('base64url');

/** The relay's container waits for this file. */
export function shareTurnSecret(cfg: Config, file: string) { writeFileSync(file, turnSecret(cfg), { mode: 0o600 }); }

/**
 * What a browser needs to connect: STUN for a direct path, and a login to the relay for when there is none.
 * coturn's `use-auth-secret` scheme. A login lasts 12 to 13 hours, longer than any match day needs, and says nothing about its owner.
 */
export function iceServers(cfg: Config, owner: string, now = Date.now()) {
  const username = `${(Math.floor(now / 1000 / HOUR) + 13) * HOUR}:${hmac('sha256', turnSecret(cfg), owner).digest('base64url').slice(0, 16)}`;
  return [{ urls: cfg.stun }, { urls: cfg.turn, username, credential: hmac('sha1', turnSecret(cfg), username).digest('base64') }];
}

export const HIDE_IPS = 'hide-ips';
/** Whether players and viewers may only meet at the relay, so that neither learns the other's address. */
export const hidesIps = (ctx: Ctx) => ctx.db.setting(HIDE_IPS) === 'on';
/** Without a STUN server in the list, the pages use the relay alone. */
export const iceFor = (ctx: Ctx, owner: string) => iceServers(ctx.cfg, owner).slice(hidesIps(ctx) ? 1 : 0);
