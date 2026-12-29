import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Config, Ctx } from './app.js';

const TURN_TTL = 5 * 60;
const hmac = (alg: string, key: string, v: string) => createHmac(alg, key).update(v);

/** The key shared with the relay (coturn) and used for nothing else. */
export const turnSecret = (cfg: Config) => hmac('sha256', cfg.dataKey, 'turn').digest('base64url');

/** The relay's container waits for this file. */
export function shareTurnSecret(cfg: Config, file: string) { writeFileSync(file, turnSecret(cfg), { mode: 0o600 }); }

/**
 * What a browser needs to connect: STUN for a direct path, and a login to the relay for when there is none.
 * coturn's `use-auth-secret` scheme. A login lasts at most five minutes; authorized pages refresh it, and it says nothing about its owner.
 */
export function iceServers(cfg: Config, owner: string, now = Date.now()) {
  const username = `${Math.floor(now / 1000) + TURN_TTL}:${hmac('sha256', turnSecret(cfg), owner).digest('base64url').slice(0, 16)}`;
  return [{ urls: cfg.stun }, { urls: cfg.turn, username, credential: hmac('sha1', turnSecret(cfg), username).digest('base64') }];
}

export const HIDE_IPS = 'hide-ips';
/** Whether players and viewers may only meet at the relay, so that neither learns the other's address. */
export const hidesIps = (ctx: Ctx) => ctx.db.setting(HIDE_IPS) === 'on';
export const DIRECT_ONLY = 'direct-only';
export const directOnly = (ctx: Ctx) => !hidesIps(ctx) && ctx.db.setting(DIRECT_ONLY) === 'on';
/** Older clients also enforce these boundaries via the server list. Never issue TURN credentials in direct mode. */
export const iceFor = (ctx: Ctx, owner: string) => directOnly(ctx)
  ? { directOnly: true, ice: [{ urls: ctx.cfg.stun }] }
  : { ice: iceServers(ctx.cfg, owner).slice(hidesIps(ctx) ? 1 : 0) };
