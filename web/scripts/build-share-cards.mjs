// Takes the pictures a shared link shows.
//
//   npm run build            (in web/site, with no PUBLIC_MEDIA_BASE)
//   node web/scripts/build-share-cards.mjs [--site <built site folder>] [--media <media folder>] [--limit <seconds>]
//   npm run build            (again, so the new pictures are in the build)
//
// Each page under /lab/cards/ of the built site is opened in Chromium at 1200 by 630 and saved to
// web/site/public/cards/<key>.jpg, under 200 KB. cards.json beside them records the line on each
// card, so a test can tell when a count has changed and the cards must be made again.
// The site icon files are made by build-site-icon.mjs.
//
// Every navigation has a timeout, and the whole run ends at --limit (default 120 seconds) with exit code 3.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { WEB, args, mediaDir } from './lib/common.mjs';
import { startServer } from './serve-media.mjs';

const MAX = 200 * 1024;
const WAIT = 15000;
const a = args();
const limit = Number(a.limit || 120);
setTimeout(() => { console.error(`FAIL: over the time limit of ${limit} seconds`); process.exit(3); }, limit * 1000).unref();

const site = resolve(a.site || join(WEB, 'site', 'dist'));
const pub = join(WEB, 'site', 'public');
const out = join(pub, 'cards');
if (!existsSync(join(site, 'lab', 'cards', 'default', 'index.html'))) {
  console.error('FAIL: no card pages in the built site. Run "npm run build" in web/site first.');
  process.exit(1);
}
mkdirSync(out, { recursive: true });

const html = readFileSync(join(site, 'lab', 'cards', 'index.html'), 'utf8');
const keys = [...new Set([...html.matchAll(/href="\/lab\/cards\/([a-z]+)\/"/g)].map((m) => m[1]))];
const { server, url } = await startServer({ site, media: mediaDir(a), port: 0 });
const browser = await chromium.launch({ timeout: 30000 });
const lines = {};
let bad = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  page.setDefaultTimeout(WAIT);
  for (const key of keys) {
    await page.goto(`${url}/lab/cards/${key}/`, { waitUntil: 'load', timeout: WAIT });
    await page.evaluate(() => document.fonts.ready);
    const seen = await page.evaluate(() => {
      const wide = [...document.querySelectorAll('.card h1, .card p, .card b')].filter((e) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        const box = range.getBoundingClientRect();
        const p = e.parentElement.getBoundingClientRect();
        return box.right > p.right + 1 || box.bottom > p.bottom + 1;
      });
      return { line: document.querySelector('.card').dataset.line, picture: document.querySelector('.card img').naturalWidth > 0, wide: wide.map((e) => e.textContent) };
    });
    if (!seen.picture) { console.error(`FAIL ${key}: its picture did not load. Is the media folder right?`); bad += 1; continue; }
    if (seen.wide.length) { console.error(`FAIL ${key}: text runs over its box: ${seen.wide.join(' / ')}`); bad += 1; }
    const png = await page.screenshot({ type: 'png', timeout: WAIT });
    let jpg = null;
    let quality = 88;
    for (; quality >= 50; quality -= 6) {
      jpg = await sharp(png).jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
      if (jpg.length < MAX) break;
    }
    if (jpg.length >= MAX) { console.error(`FAIL ${key}: over 200 KB`); bad += 1; continue; }
    writeFileSync(join(out, `${key}.jpg`), jpg);
    lines[key] = seen.line;
    console.log(`ok   cards/${key}.jpg  ${Math.round(jpg.length / 1024)} KB  quality ${quality}  "${seen.line}"`);
  }
} finally {
  await browser.close();
  server.close();
}
if (!bad) writeFileSync(join(out, 'cards.json'), JSON.stringify(lines, null, 2) + '\n');

process.exit(bad ? 1 : 0);
