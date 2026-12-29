// Run after building control, with Playwright and Chromium available. Offline signed-page fixtures.
const { chromium } = require('playwright');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
async function run() {
  const { pdPage, matchesPage } = await import('../control/dist/views/pages.js');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, hasTouch: true });
    const errors = [];
    page.setDefaultTimeout(4500);
    page.on('pageerror', e => errors.push(e.message));
    let grid = 0, revision = 2, sent;
    await page.route('**/*', route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.hostname !== 'fixture.invalid') return route.abort();
      if (p === '/pd/') return route.fulfill({ contentType:'text/html', body: pdPage().v });
      if (p === '/matches') return route.fulfill({ contentType:'text/html', body: matchesPage({csrf:'fixture',user:'admin'}).v });
      if (p === '/api/matches') return route.fulfill({ json: {sync:{configured:true}, revisions: [revision,0,0,0,0,0,0,0,0], stations:[],
        matches:[{id:'m1',version:'v1',ready:true,players:[5,5],event:'Winter',stage:'Final',status:'upcoming',start:'2026-12-01T12:00:00Z',
          a:{name:'Alpha',tag:'A'},b:{name:'Beta',tag:'B'},noPhoto:['Owen'],unconfirmed:[]}] } });
      if (p === '/api/stations/1') { sent = route.request().postDataJSON(); return route.fulfill({ status:409, json:{error:'Station changed. Check again.'} }); }
      if (p === '/api/grid') {
        grid++;
        if (grid === 2) return route.fulfill({contentType:'application/json', body:'{'});
        return route.fulfill({json: {feeds:[{stream:'a12345678901',seat:'M1-A1',name:grid < 3 ? 'Player' : 'Sub',team:'Northwind'}]}});
      }
      if (p === '/api/observer') return route.fulfill({json:{on:false,unknown:[]}});
      if (p === '/api/observer/file') return route.fulfill({contentType:'text/plain',body:'fixture'});
      if (/^\/static\/[\w.-]+$/.test(p)) {
        const f=p.split('/').at(-1);
        for (const dir of ['dist/public','public']) {
          const file=join(__dirname,'../control',dir,f);
          if (existsSync(file)) return route.fulfill({path:file});
        }
      }
      return route.abort();
    });
    await page.clock.install();
    await page.goto('https://fixture.invalid/pd/#'+'a'.repeat(43));
    await page.locator('#file').waitFor();
    const download = async selector => {
      const [file] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
      return file.suggestedFilename();
    };
    assert.equal(await download('#file'), 'gamestate_integration_isec_camera.cfg');
    assert.equal(await download('#save'), 'ISEC Camera OBS.json');
    await page.clock.fastForward(11000);
    await page.getByText('Lineup out of date').waitFor();
    assert.equal(await page.isDisabled('#save'),true);
    await page.clock.fastForward(11000);
    await page.getByText('Lineup changed. Export OBS again.').waitFor();
    assert.equal(await page.isEnabled('#save'),true);
    await download('#save');
    assert.equal(await page.isVisible('#wait'),false);
    await page.goto('https://fixture.invalid/matches');
    await page.locator('#rows summary').tap();
    assert.equal(await page.getByText('Owen').isVisible(),true);
    await page.locator('#rows summary').tap();
    await page.getByText('Put on station').click();
    revision++;
    await page.clock.fastForward(6000);
    await page.getByText('Station 1',{exact:true}).click();
    await page.getByText('Station changed. Check again.').waitFor();
    assert.deepEqual(sent,{action:'seat',match:'m1',revision:2,version:'v1'});
    assert.deepEqual(errors,[]);
    console.log('Touch photo details, stale assignment, observer filename, malformed refresh and OBS re-export passed.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
