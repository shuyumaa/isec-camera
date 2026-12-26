// node design/mascot/draw.cjs [out-dir] [size]: exports every pose as WebP and the icons as PNG, or one sheet with `node draw.cjs sheet file.png`.
// Without out-dir, the site's poses go to control/public and the guides' to design/mascot/guide, because the server keeps all of public in memory.
// The invite card's tally-card.webp is tally-wave.webp exported at 1000.
const { chromium } = require('playwright'), { mkdirSync, writeFileSync } = require('node:fs'), { join } = require('node:path');
(async () => {
  const [a = join(__dirname, '../../control/public'), b = '520'] = process.argv.slice(2), guide = process.argv[2] ?? join(__dirname, 'guide');
  const browser = await chromium.launch(), page = await browser.newPage();
  await page.addScriptTag({ path: join(__dirname, 'tally.js') });
  if (a === 'sheet') {
    const url = await page.evaluate(() => { const S = 460, all = [...poseNames, ...guideNames], n = all.length, sheet = document.createElement('canvas'); sheet.width = S * 4; sheet.height = S * Math.ceil(n / 4); const x = sheet.getContext('2d');
      all.forEach((p, i) => { const c = document.createElement('canvas'); c.width = c.height = S; paint(c, p); x.fillStyle = i % 2 ? '#262626' : '#fff'; const X = i % 4 * S, Y = Math.floor(i / 4) * S; x.fillRect(X, Y, S, S); x.drawImage(c, X, Y); }); return sheet.toDataURL(); });
    writeFileSync(b, Buffer.from(url.split(',')[1], 'base64'));
  } else for (const [pose, dir] of await page.evaluate(([a, guide]) => [...poseNames.map(p => [p, a]), ...guideNames.map(p => [p, guide])], [a, guide])) {
    mkdirSync(dir, { recursive: true });
    const url = await page.evaluate(([p, size]) => { const c = document.createElement('canvas'); c.width = c.height = size; paint(c, p); return c.toDataURL('image/webp', .86); }, [pose, Number(b)]);
    const f = join(dir, `tally-${pose}.webp`); writeFileSync(f, Buffer.from(url.split(',')[1], 'base64')); console.log(f);
  }
  if (a !== 'sheet') {   // the desk is wider than the rest
    const url = await page.evaluate(h => { const c = document.createElement('canvas'); c.width = h * 1.6; c.height = h; paintDesk(c); return c.toDataURL('image/webp', .86); }, Number(b) * 2);
    const f = join(guide, 'tally-desk.webp'); writeFileSync(f, Buffer.from(url.split(',')[1], 'base64')); console.log(f);
  }
  if (a !== 'sheet') for (const [name, size, back] of [['icon', 64], ['icon-phone', 180, '#0043ce']]) {
    const url = await page.evaluate(([n, c]) => { const big = document.createElement('canvas'); big.width = big.height = n * 4; paintIcon(big, c); const x = document.createElement('canvas'); x.width = x.height = n; const g = x.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(big, 0, 0, n, n); return x.toDataURL('image/png'); }, [size, back]);
    const f = join(a, `tally-${name}.png`); writeFileSync(f, Buffer.from(url.split(',')[1], 'base64')); console.log(f);
  }
  await browser.close();
})();
