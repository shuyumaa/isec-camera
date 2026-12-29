// Run with Playwright and Chromium. Exercise the actual PD controls with two
// local folder choices, a synthetic quota error and a writable private folder.
const { chromium } = require('playwright');
const { join } = require('node:path');
const assert = require('node:assert/strict');

async function run() {
  const browser = await chromium.launch({ args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://recorder.invalid') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html',
        body: '<main></main><p id="notice"></p><script type="module" src="/grid.js"></script>' });
      if (!/^\/[\w-]+\.js$/.test(url.pathname)) return route.abort();
      return route.fulfill({ path: join(__dirname, '../control/public', url.pathname) });
    });
    await page.goto('https://recorder.invalid');
    await page.evaluate(() => {
      let full = true;
      window.showDirectoryPicker = async () => {
        if (!full) return (await navigator.storage.getDirectory()).getDirectoryHandle('Practice', { create: true });
        full = false;
        return { getFileHandle: async (_, options) => {
          if (!options?.create) throw new DOMException('missing', 'NotFoundError');
          return { createWritable: async () => ({ write: async () => { throw new DOMException('full', 'QuotaExceededError'); } }) };
        } };
      };
    });
    const record = page.getByRole('button', { name: 'Record', exact: true });
    await record.click();
    await page.locator('#bar [role=status][data-wrong]').filter({ hasText: 'The disk is full.' }).waitFor();
    assert(await record.isEnabled());
    await record.click();
    await page.locator('#bar [role=status]:not([data-wrong])').filter({ hasText: 'Recording to Practice' }).waitFor();
    await page.getByRole('button', { name: 'Stop recording' }).click();
    await page.getByText('No video recorded', { exact: true }).waitFor();
    console.log('Quota warning visible, Record enabled, folder retry started, empty take identified.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
