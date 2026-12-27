import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { matchday, result } from './fake-isec.js';
import { newToken } from '../src/tokens.js';
import { CONSENT } from '../src/consent.js';
// @ts-expect-error plain JS
import * as i18n from '../public/player-i18n.js';
// @ts-expect-error plain JS
import { ZH } from '../public/consent-zh.js';

const device = () => newToken().token;
const begin = async (m: Awaited<ReturnType<typeof matchday>>, consent?: unknown, d = device()) => m.post('/api/player/check/begin', { token: await m.token('M1-A1'), device: d, consent });
const born = async (m: Awaited<ReturnType<typeof matchday>>, under14: unknown) => { m.isec.state.feed.teams[0].players[0].under14 = under14; m.isec.state.feed.version = 'v2'; await m.ctx.isec.sync(); };

describe('consent to the player check', () => {
  it('comes before any picture is taken', async () => {
    const m = await matchday([result(.9)]);
    for (const c of [undefined, null, 'yes', {}, { who: 'self', to: 'face' }, { who: 'self', to: 'face', wording: 'older' }, { who: 'self', to: 'anything', wording: CONSENT }, { who: 'friend', to: 'face', wording: CONSENT }])
      expect((await begin(m, c)).statusCode, JSON.stringify(c)).toBe(412);
    expect(m.db.consents()).toEqual([]);
    expect((await begin(m, { who: 'self', to: 'face', wording: CONSENT })).json()).toHaveProperty('side');
  });
  it('is kept with who agreed, to what, when and in which words', async () => {
    const m = await matchday(), d = device(), from = Date.now();
    await begin(m, { who: 'self', to: 'face', wording: CONSENT }, d);
    await begin(m, { who: 'self', to: 'face', wording: CONSENT }, d);   // another try is the same consent
    const [c, ...more] = m.db.consents();
    expect(more).toEqual([]);
    expect(c).toMatchObject({ player: m.player('M1-A1').id, name: 'M1-A1 A1', ref: 'a1', match: 'm1', who: 'self', to: 'face', wording: CONSENT });
    expect(c!.at).toBeGreaterThanOrEqual(from);
    await begin(m, { who: 'self', to: 'admin', wording: CONSENT }, d);
    expect(m.db.consents()).toHaveLength(2);
    await m.admin('POST', `/api/players/${m.player('M1-A1').id}/revoke`);
    expect(m.db.consents()).toHaveLength(2);   // proof outlives the camera link
  });
  it('takes a parent for someone ISEC knows is under 14, whatever the page says', async () => {
    const m = await matchday(); await born(m, true);
    for (const who of ['self', 'age']) expect((await begin(m, { who, to: 'face', wording: CONSENT })).statusCode).toBe(412);
    expect((await begin(m, { who: 'parent', to: 'face', wording: CONSENT })).statusCode).toBe(200);
  });
  it('asks about age when ISEC doesn’t know the player', async () => {
    const m = await matchday(), p = (await m.admin('POST', '/api/players', { name: 'Guest' })).json();
    const go = (who: string) => m.post('/api/player/check/begin', { token: p.link.split('#')[1], device: device(), consent: { who, to: 'face', wording: CONSENT } });
    expect((await go('self')).statusCode).toBe(412);
    expect((await go('age')).statusCode).toBe(200);
  });
  it('to an admin looking is not consent to face recognition', async () => {
    const m = await matchday([result(.9)]), token = await m.token('M1-A1'), d = device();
    expect((await m.check(token, d, undefined, {}, { who: 'self', to: 'admin', wording: CONSENT })).json()).toEqual({ state: 'review' });
    expect(m.asked).toHaveLength(0);
  });
  it('may be given in Chinese, and the record says so', async () => {
    const m = await matchday();
    expect((await begin(m, { who: 'self', to: 'face', wording: CONSENT + '-fr' })).statusCode).toBe(412);
    expect((await begin(m, { who: 'self', to: 'face', wording: CONSENT + '-zh' })).statusCode).toBe(200);
    expect(m.db.consents()).toMatchObject([{ wording: CONSENT + '-zh' }]);
    expect(Object.keys(ZH).sort()).toEqual(['su-age', 'su-agree', 'su-ask', 'su-auto', 'su-device', 'su-first', 'su-manual', 'su-parent']);
  });
  it('is asked for in words that are on file', () => {
    expect(i18n.CONSENT).toBe(CONSENT);
    const doc = readFileSync(new URL('../../docs/consent.md', import.meta.url), 'utf8'), part = doc.split(/^## /m).find(x => x.startsWith(`Wording ${CONSENT}\n`));
    for (const k of ['su-auto', 'su-manual', 'su-parent', 'su-age', 'su-agree', 'su-ask']) expect(part, `${k} changed: give it a new number in docs/consent.md, src/consent.ts and player-i18n.js`).toContain(i18n.STRINGS[k]);
    for (const k of ['su-auto', 'su-manual', 'su-parent', 'su-age', 'su-agree', 'su-ask']) expect(part, k).toContain(ZH[k]());
  });
});
