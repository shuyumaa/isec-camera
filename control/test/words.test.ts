import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import * as pages from '../src/views/pages.js';
// @ts-expect-error plain JS
import { STRINGS } from '../public/player-i18n.js';

const who = { csrf: 'x', user: 'sean' };
const all = Object.entries({ home: pages.homePage(), pd: pages.pdPage(), login: pages.loginPage({}), join: pages.joinPage(), matches: pages.matchesPage(who), practice: pages.practicePage(who), settings: pages.settingsPage(who),
  latency: pages.latencyPage(who), board: pages.dashboardPage(who), player: pages.playerPage() });
const plain = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

/*
 * A label is enough. A sentence is on a page only if somebody has to do what it says, or if it says how things are now.
 * Before adding one to these lists, try a clearer label.
 */
describe('the words on the pages', () => {
  it('keeps the camera config separate from ISEC scoring on the same observer PC', () => {
    const pd = readFileSync(new URL('../public/pd.js', import.meta.url), 'utf8');
    expect(pd.match(/gamestate_integration_\w+\.cfg/g)).toEqual(['gamestate_integration_isec_camera.cfg']);
  });
  it('are labels, but for these sentences', () => {
    const found = all.flatMap(([page, html]) => [...String(html).replace(/<footer.*?<\/footer>/s, '').matchAll(/<(p|dd|small)\b[^>]*>(.*?)<\/\1>/gs)].map(m => plain(m[2]!)).filter(x => x && x !== '–').map(text => `${page}: ${text}`));
    expect(found).toEqual([
      'pd: Loading cameras…',
      'pd: Scene Collection, Import, then pick ISEC Camera',
      'pd: Settings, Video: 1920 × 1080, 60 FPS',
      'pd: Save it on the observer’s PC in Counter-Strike Global Offensive\\game\\csgo\\cfg and restart CS2',
      'join: Your username is .',
      'join: Scan with an authenticator app',
      'join: Checking your invite…',
      'latency: Point the player’s camera here',
      'player: Checking your link…',
    ]);
  });
  it('explain no choice under its label', () => {
    for (const [page, html] of all) for (const [, label] of String(html).matchAll(/<label class="choice"[^>]*>(.*?)<\/label>/gs)) expect(label, page).not.toMatch(/<span[^>]*>[^<]/);
  });
  it('tell a player under a title only what to do, and that they may be recorded', () => {
    expect(Object.keys(STRINGS).filter(k => k.endsWith('-p')).sort()).toEqual(['su-ready-p', 'su-refused-p', 'su-taken-p', 'su-vpn-p', 'su-wait-p']);
    expect(STRINGS['su-ready-p']).toMatch(/recorded/);
  });
  it('are in English everywhere', () => {
    const root = new URL('../', import.meta.url);
    for (const dir of ['public', 'src', 'src/routes', 'src/views']) for (const f of readdirSync(new URL(dir + '/', root)).filter(f => /\.(js|ts|css)$/.test(f)))
      expect(readFileSync(new URL(`${dir}/${f}`, root), 'utf8'), f).not.toMatch(/\p{Script=Han}/u);
  });
});

describe('the admin pages', () => {
  it('have at most one primary button on show', () => {
    for (const [page, html] of all.filter(([p]) => ['matches', 'practice', 'settings', 'board', 'latency'].includes(p))) {
      const open = String(html).replace(/<dialog.*?<\/dialog>/gs, '');
      expect([...open.matchAll(/class="btn( lg)?"/g)].length, page).toBeLessThanOrEqual(1);
    }
  });
  it('keep a PD’s links in one place, PD access', () => { expect(String(pages.dashboardPage(who))).not.toMatch(/copy-all|copy-grid|pd-select/); });
});
