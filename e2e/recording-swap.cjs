// node e2e/recording-swap.cjs with Playwright and Chromium. Only the camera
// connection is simulated. Use the grid, browser recorder and private storage.
const { chromium } = require('playwright');
const { join } = require('node:path');
const assert = require('node:assert/strict');

async function watch({ video, onRoute, route, signal }) {
  if (route === 'relay') throw new Error('Candidate unavailable');
  if (!route) await new Promise(resolve => { window.connect = resolve; });
  window.swap = onRoute;
  const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
  const ctx = canvas.getContext('2d');
  let frame = 0;
  const timer = setInterval(() => {
    ctx.clearRect(0, 0, 320, 180);
    ctx.fillRect(++frame % 300, 80, 20, 20);
  }, 40);
  signal.addEventListener('abort', () => clearInterval(timer));
  video.srcObject = canvas.captureStream(25);
  return { id: route || 'original' };
}

async function run() {
  const browser = await chromium.launch({ args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(8000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://recorder.invalid') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html',
        body: '<main></main><p id="notice"></p><script type="module" src="/grid.js"></script>' });
      if (url.pathname === '/api/grid') return route.fulfill({ json: {
        ice: [], feeds: [{ stream: 'camera000001', name: 'Practice', version: 1, live: true }],
      } });
      if (url.pathname === '/watch.js') return route.fulfill({ contentType: 'text/javascript',
        body: "export { firstFrame, parseLink } from '/real-watch.js'; export " + watch.toString() });
      if (!/^\/[\w-]+\.js$/.test(url.pathname)) return route.abort();
      return route.fulfill({ path: join(__dirname, '../control/public', url.pathname === '/real-watch.js' ? 'watch.js' : url.pathname) });
    });
    await page.addInitScript(() => {
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Practice', { create: true });
      window.recorders = [];
      window.MediaRecorder = class extends MediaRecorder {
        constructor(...args) {
          super(...args);
          window.recorders.push(this);
          this.addEventListener('dataavailable', event => { if (event.data.size) this.hasData = true; });
        }
      };
    });
    await page.goto('https://recorder.invalid/#' + 'a'.repeat(43));
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await click('Record');
    await page.getByText('Recording to Practice').waitFor();
    await click('Clip reactions');
    await page.getByText('Waiting for CS2').waitFor();
    await page.waitForFunction(() => window.connect);
    await page.evaluate(() => window.connect());
    await page.waitForFunction(() => window.recorders[0]?.hasData);
    const states = () => page.evaluate(() => window.recorders.map(r => [r.state, r.stream === document.querySelector('video').srcObject]));
    assert.deepEqual(await states(), [['recording', true]]);
    await page.evaluate(() => {
      window.swap('relay');
      return new Promise(resolve => requestAnimationFrame(resolve));
    });
    assert.deepEqual(await states(), [['recording', true]], 'A failed candidate must leave the original recording intact');
    await page.evaluate(() => window.swap('tcp'));
    await page.waitForFunction(() => window.recorders[1]?.hasData && window.recorders[0].state === 'inactive');
    assert.deepEqual(await states(), [['inactive', false], ['recording', true]]);
    await click('Stop clips');
    await page.waitForFunction(() => window.recorders.length > 2);
    await click('Stop recording');
    await page.getByText('Saved', { exact: true }).waitFor();
    assert(await page.evaluate(() => window.recorders.every(r => r.state === 'inactive')));
    console.log('Recording survived a failed route, switched once and stopped cleanly.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
