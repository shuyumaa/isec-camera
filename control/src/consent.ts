import type { Player } from './db.js';

/*
 * What a player, or their parent, agreed to before the check takes a picture. The page says which button was pressed and
 * which wording it showed; the server keeps that, and gives out no turn to make (so takes no pictures) without it.
 * The words are in public/player-i18n.js and consent-zh.js and, under each number, in docs/consent.md. New words need a new number in all three.
 */
export const CONSENT = '1';
/** The same words in English and in Chinese. The record keeps which of the two was on the page. */
const WORDINGS = [CONSENT, `${CONSENT}-zh`];
/** `age`: 14 or older, or a parent agrees. Asked when ISEC doesn't know the player's age. */
export type Who = 'self' | 'age' | 'parent';
/** `face`: face recognition, and an admin where it can't tell. `admin`: only a person looks. */
export type To = 'face' | 'admin';
export interface Consent { player: string; name: string; ref: string | null; match: string; who: Who; to: To; wording: string; at: number }

/** Whose word is needed. */
export const needed = (under14: boolean | null | undefined): Who => under14 == null ? 'age' : under14 ? 'parent' : 'self';

/** What was agreed to, if it is enough for this player. */
export function agreed(v: unknown, under14: boolean | null | undefined): { to: To; wording: string } | null {
  const c = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return WORDINGS.includes(c.wording as string) && c.who === needed(under14) && (c.to === 'face' || c.to === 'admin') ? { to: c.to, wording: c.wording as string } : null;
}
export const consentOf = (p: Player, match: string, who: Who, yes: { to: To; wording: string }): Consent => ({ player: p.id, name: p.name, ref: p.ref, match, who, ...yes, at: Date.now() });
