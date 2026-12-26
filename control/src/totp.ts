import type { Ctx } from './app.js';
import type { Admin } from './db.js';
import type { createBox } from './box.js';

/** Authenticator secrets are sealed with DATA_KEY. Those from before this have no mark in front, and are sealed by sealTotpSecrets. */
const MARK = 'sealed:';
type Box = ReturnType<typeof createBox>;
export const sealTotp = (box: Box, secret: string) => MARK + box.seal(secret);
/** Null when it can't be opened, because DATA_KEY has changed. */
export const openTotp = (box: Box, a: Admin): string | null => a.totpSecret.startsWith(MARK) ? box.open(a.totpSecret.slice(MARK.length)) : a.totpSecret;

export function sealTotpSecrets(ctx: Ctx) {
  const plain = ctx.db.adminSecrets().filter(a => !a.totpSecret.startsWith(MARK));
  if (plain.length) ctx.db.replaceTotpSecrets(plain.map(a => ({ id: a.id, totpSecret: sealTotp(ctx.box, a.totpSecret) })));
}
