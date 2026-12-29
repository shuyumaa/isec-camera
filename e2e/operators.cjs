// Run after building control, with Playwright and Chromium available. Offline signed-page fixtures.
const { chromium } = require('playwright');
const { existsSync, readFileSync } = require('node:fs');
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
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value) { window.copied = value; } } });
    });
    let grid = 0, revision = 2, sent;
    const parent = 'a'.repeat(43), first = 'a12345678901', second = 'b12345678901', opponent = 'c12345678901';
    const team = [first, second].join(','), requests = [];
    const lineup = version => [
      { stream: first, seat: 'M1-A1', name: version === 1 ? 'Player' : 'Sub', version: 'v' + version, team: 'Northwind' },
      { stream: second, seat: 'M1-A2', name: 'Robin', version: 'v1', team: 'Northwind' },
      { stream: opponent, seat: 'M1-B1', name: 'Sky', version: 'v1', team: 'East' },
    ];
    // The seat keeps its stream. Replacing its occupant changes the individual and team grants.
    const grants = version => ({
      [first]: ['b', 'd', 'h'][version - 1].repeat(43), [second]: 'c'.repeat(43),
      [opponent]: 'e'.repeat(43), [team]: ['f', 'g', 'i'][version - 1].repeat(43),
    });
    const currentVersion = () => grid <= 2 ? 1 : grid === 3 ? 2 : 3;
    const link = (token, scope) => 'https://fixture.invalid/grid/#' + token + '/' + scope;
    const match = {id:'m1',version:'v1',ready:true,players:[5,5],event:'Winter',stage:'Final',status:'upcoming',start:'2026-12-01T12:00:00Z',
      a:{name:'Alpha',tag:'A'},b:{name:'Beta',tag:'B'},noPhoto:['Owen'],unconfirmed:[]};
    const matches = [match, {...match,id:'m2',event:'Spring',status:'completed',score:[2,1],noPhoto:[]}];
    await page.route('**/*', async route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.hostname !== 'fixture.invalid') return route.abort();
      if (p === '/pd/') return route.fulfill({ contentType:'text/html', body: pdPage().v });
      if (p === '/matches') return route.fulfill({ contentType:'text/html', body: matchesPage({csrf:'fixture',user:'admin'}).v });
      if (p === '/api/matches') return route.fulfill({ json: {sync:{configured:true}, revisions: [revision,0,0,0,0,0,0,0,0], matches,
        stations: matches.filter(m => m.station).map(m => ({n:m.station,match:m.id}))} });
      if (p === '/api/stations/1') { sent = route.request().postDataJSON(); return route.fulfill({ status:409, json:{error:'Station changed. Check again.'} }); }
      if (p === '/api/grid') {
        grid++;
        if (grid === 2) return route.fulfill({contentType:'application/json', body:'{'});
        return route.fulfill({json: {feeds:lineup(currentVersion())}});
      }
      if (p === '/api/grid/link') {
        const req = route.request(), headers = await req.allHeaders();
        if (req.method() !== 'POST' || headers.authorization !== 'Bearer ' + parent || headers.cookie ||
            headers['content-type'] !== 'application/json' || u.search) return route.fulfill({status:403});
        const body = req.postDataJSON();
        const token = Array.isArray(body.streams) && grants(currentVersion())[body.streams.join(',')];
        if (!token) return route.fulfill({status:400});
        requests.push(body);
        return route.fulfill({status:201, json:{token}});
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
    await page.goto('https://fixture.invalid/pd/#' + parent);
    await page.locator('#file').waitFor();
    const download = async selector => {
      const [file] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
      return file;
    };
    const exportScenes = async version => {
      const feeds = lineup(version), tokens = grants(version);
      const file = await download('#save');
      assert.equal(file.suggestedFilename(), 'ISEC Camera OBS.json');
      const { sources } = JSON.parse(readFileSync(await file.path(), 'utf8'));
      const browsers = sources.filter(s => s.id === 'browser_source');
      const scene = name => sources.find(s => s.id === 'scene' && s.name === name).settings.items.map(i => i.name);
      const camera = name => browsers.find(s => s.name === 'Camera ' + name).settings.url;
      assert.equal(browsers.length, feeds.length + 1);
      for (const f of feeds) {
        assert.equal(camera(f.name), link(tokens[f.stream], f.stream));
        assert.deepEqual(scene(f.name), ['Camera ' + f.name]);
      }
      const names = feeds.map(f => 'Camera ' + f.name);
      assert.deepEqual(scene('Northwind'), names.slice(0, 2));
      assert.deepEqual(scene('All cameras'), names);
      assert.deepEqual(scene('Observed player'), ['Camera Observed player']);
      assert.equal(camera('Observed player'), link(parent, version === 1 ? 'watched' : 'auto'));
      // The team row uses a separate link when copied. Its OBS scene shares the individual sources.
      await page.evaluate(() => { window.copied = ''; });
      await page.locator('#views li').filter({hasText:'Northwind'}).getByRole('button').click();
      await page.waitForFunction(() => !!window.copied);
      assert.equal(await page.evaluate(() => window.copied), link(tokens[team], team));
      const scopes = requests.splice(0).map(body => body.streams);
      assert.deepEqual(scopes.sort(), [[first], [second], [opponent], [first, second]].sort());
    };
    assert.equal((await download('#file')).suggestedFilename(), 'gamestate_integration_isec_camera.cfg');
    await exportScenes(1);
    await page.clock.fastForward(11000);
    await page.getByText('Lineup out of date').waitFor();
    assert.equal(await page.isDisabled('#save'),true);
    await page.clock.fastForward(11000);
    await page.getByText('Lineup changed. Export OBS again.').waitFor();
    assert.equal(await page.isEnabled('#save'),true);
    await page.check('#auto');
    await exportScenes(2);
    assert.equal(await page.isVisible('#wait'),false);
    // Another replacement has the same display name and seat. Only the version identifies it.
    await page.clock.fastForward(11000);
    await page.getByText('Lineup changed. Export OBS again.').waitFor();
    await exportScenes(3);
    assert.equal(await page.isVisible('#wait'),false);
    await page.goto('https://fixture.invalid/matches');
    const winter = page.locator('#rows tr').filter({hasText:'Winter'});
    const warning = winter.locator('summary').first();
    await warning.tap();
    assert.equal(await page.getByText('Owen').isVisible(),true);
    await warning.focus();
    // A poll changes the order, the open warning's count and the station controls.
    matches.unshift({...match,id:'m3',event:'Summer',noPhoto:['Jin']});
    Object.assign(match,{station:1,revision, noPhoto:['Owen','Sam'],unconfirmed:['Kim']});
    await page.clock.fastForward(6000);
    await winter.getByText('Station 1').waitFor();
    assert.equal(await winter.getByText('Owen, Sam').isVisible(),true);
    assert.equal(await page.locator('#rows details[open]').count(),1);
    assert.equal(await warning.evaluate(el => el === document.activeElement),true);
    await page.fill('#search','Winter');
    assert.equal(await page.locator('#rows tr').count(),1);
    assert.equal(await page.locator('#search').evaluate(el => el === document.activeElement),true);
    assert.equal(await winter.getByText('Owen, Sam').isVisible(),true);
    await page.fill('#search','');
    await page.getByText('Finished',{exact:true}).click();
    assert.equal(await page.locator('#rows tr').count(),1);
    assert.match(await page.locator('#rows').innerText(),/Spring/);
    await page.getByText('Live and upcoming').click();
    assert.equal(await winter.getByText('Owen, Sam').isVisible(),true);
    assert.equal(await winter.getByText('Kim').isVisible(),false);
    Object.assign(match,{station:null,revision:null});
    await page.clock.fastForward(6000);
    await winter.getByText('Put on station').click();
    revision++;
    await page.clock.fastForward(6000);
    await page.getByText('Station 1',{exact:true}).click();
    await page.getByText('Station changed. Check again.').waitFor();
    assert.deepEqual(sent,{action:'seat',match:'m1',revision:2,version:'v1'});
    assert.deepEqual(errors,[]);
    console.log('Photo details, match filters, keyboard focus, station updates, stale assignment, observer filename, malformed refresh, scoped team links and OBS re-export after both named and same-name substitutions passed.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
