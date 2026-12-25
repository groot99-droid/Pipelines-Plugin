// Proves the scroll-driven type runs in the built site: reads computed styles at
// several scroll positions on mock-up 1 and fails if nothing moves, or if the
// page is not back to plain type when motion is reduced.
//
//   cd web/scripts && node ../mockups/fx-check.mjs        (build the site first)
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, dirname, extname } from 'node:path';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { noCover } from '../scripts/lib/no-cover.mjs';

const require = createRequire(pathToFileURL(join(process.cwd(), 'x.js')));
const { chromium } = require('playwright');
const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'site', 'dist');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  let f = join(DIST, decodeURIComponent(req.url.split('?')[0]));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/lab/mockup-1/ten-bells/`;

const read = () => {
  const h = document.querySelector('.cs-head');
  const a = document.querySelector('.cs-head__a');
  const row = document.querySelectorAll('.row__name')[1];
  const no = document.querySelectorAll('.row__no')[1];
  const c = getComputedStyle(row);
  return {
    headlineBlur: getComputedStyle(h).filter,
    headlinePan: getComputedStyle(a).transform,
    rowTop: Math.round(row.getBoundingClientRect().top),
    rowWeight: c.fontWeight,
    rowBlur: c.filter,
    numberWeight: getComputedStyle(no).fontWeight,
  };
};

const browser = await chromium.launch();
let fail = 0;
for (const reduced of [false, true]) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await noCover(ctx);
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  const seen = new Set();
  console.log(reduced ? '\nmotion reduced' : 'motion on');
  for (const y of [0, 120, 240, 360, 480]) {
    await page.evaluate((v) => scrollTo(0, v), y);
    await page.waitForTimeout(120);
    const s = await page.evaluate(read);
    seen.add(JSON.stringify({ ...s, rowTop: 0 }));
    console.log(`  scroll ${String(y).padStart(3)}  headline ${s.headlineBlur} ${s.headlinePan}  row 02 at ${s.rowTop}px weight ${s.rowWeight} ${s.rowBlur}  number weight ${s.numberWeight}`);
  }
  if (!reduced && seen.size < 3) { console.log('  FAIL: the type does not change with scroll'); fail = 1; }
  if (reduced && seen.size !== 1) { console.log('  FAIL: the type still moves with motion reduced'); fail = 1; }
  await ctx.close();
}
await browser.close();
server.close();
console.log(fail ? '\nFAIL' : '\nok');
process.exit(fail);
