// Screenshots, a keyboard pass and a first-view weight count for the home page and the mock-ups.
//
//   cd web/scripts
//   OUT=<folder for the pictures> [MEDIA_DIR=<folder served as /media>] node ../mockups/shots.mjs [only]
//
// It serves web/site/dist itself (build first), so nothing else has to run.
// Playwright is taken from web/scripts/node_modules (run it from there).
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, dirname, extname, normalize } from 'node:path';
import { createServer } from 'node:http';
import { existsSync, statSync, createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { noCover } from '../scripts/lib/no-cover.mjs';

const require = createRequire(pathToFileURL(join(process.cwd(), 'x.js')));
const { chromium } = require('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(HERE, '..', 'site', 'dist');
const OUT = process.env.OUT;
const MEDIA = process.env.MEDIA_DIR || '';
const only = process.argv[2] || '';
if (!OUT) { console.error('Set OUT to the folder for the pictures.'); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.ico': 'image/x-icon', '.xml': 'application/xml' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file;
  if (MEDIA && p.startsWith('/media/')) file = join(MEDIA, normalize(p.slice(7)));
  else {
    file = join(DIST, normalize(p));
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  }
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
  const size = statSync(file).size;
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  const head = { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'accept-ranges': 'bytes' };
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...head, 'content-length': size });
    createReadStream(file).pipe(res);
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const pages = [
  ['01-mockup1-call-sheet-ten-bells', '/lab/mockup-1/ten-bells/'],
  ['02-mockup1-call-sheet-galleries', '/lab/mockup-1/galleries/'],
  ['03-mockup2-on-set-ten-bells', '/lab/mockup-2/ten-bells/'],
  ['04-mockup2-on-set-galleries', '/lab/mockup-2/galleries/'],
  ['05-fallback-home', '/'],
  ['06-section-page-scenes', '/scenes/'],
].filter(([n]) => !only || n.includes(only));
const views = [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]];

const browser = await chromium.launch();
const report = { weights: {}, focus: {}, outside: [], noScript: {} };

async function settle(page) {
  // Walk the page so lazy pictures load, then go back to the top.
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < h; y += 600) { await page.evaluate((v) => scrollTo(0, v), y); await page.waitForTimeout(60); }
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

for (const [name, path] of pages) {
  for (const [vn, viewport] of views) {
    // First screen, motion on, counting what the first view asks for.
    let ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    await noCover(ctx);
    let page = await ctx.newPage();
    let bytes = 0;
    const asked = [];
    page.on('request', (r) => { if (!r.url().startsWith(base) && !r.url().startsWith('data:')) report.outside.push(`${name}: ${r.url()}`); });
    page.on('response', async (r) => {
      try { const b = (await r.body()).length; bytes += b; asked.push(`${Math.round(b / 1024)} KB ${new URL(r.url()).pathname}`); } catch {}
    });
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    report.weights[`${name}-${vn}`] = { firstViewKB: Math.round(bytes / 1024), files: asked };
    await page.screenshot({ path: join(OUT, `${name}-${vn}-a-first-screen.png`) });
    if (vn === '1440' && !name.startsWith('06')) {
      // Three stops down the page, motion on, to show the scroll-driven type.
      for (const y of [180, 360, 700]) {
        await page.evaluate((v) => scrollTo(0, v), y);
        await page.waitForTimeout(250);
        await page.screenshot({ path: join(OUT, `${name}-${vn}-c-scrolled-${y}.png`) });
      }
    }
    await ctx.close();

    // Full page, with motion reduced so every line is in its finished state.
    ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await noCover(ctx);
    page = await ctx.newPage();
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await settle(page);
    await page.screenshot({ path: join(OUT, `${name}-${vn}-b-full-page.png`), fullPage: true });
    await ctx.close();
  }
}

// Scripts off: the home page must still read, and every section must be one link away.
{
  const ctx = await browser.newContext({ viewport: views[0][1], javaScriptEnabled: false, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  report.noScript = {
    h1: (await page.locator('h1').innerText()).replace(/\s+/g, ' '),
    sectionLinks: await page.locator('main a[href^="/"]').evaluateAll((a) => a.map((e) => e.getAttribute('href'))),
    stageImage: await page.locator('#set-stage img').evaluate((i) => `${i.naturalWidth}x${i.naturalHeight}`),
  };
  if (!only) await page.screenshot({ path: join(OUT, '07-fallback-home-1440-scripts-off-full-page.png'), fullPage: true });
  await ctx.close();
}

// The loop: scroll to it and see whether it plays (with a film at the address) or keeps its poster (without).
{
  const ctx = await browser.newContext({ viewport: views[0][1] });
  await noCover(ctx);
  const page = await ctx.newPage();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const before = await page.locator('video.loop').evaluate((v) => v.hasAttribute('src'));
  await page.locator('video.loop').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
  report.loop = await page.locator('video.loop').evaluate((v, had) => ({
    srcBeforeScroll: had,
    srcAfterScroll: v.getAttribute('src') || '',
    playing: !v.paused && v.currentTime > 0,
    seconds: Number(v.currentTime.toFixed(2)),
    duration: Number((v.duration || 0).toFixed(2)),
    muted: v.muted,
    pauseButtonShown: !document.querySelector('.loop__btn').hidden,
  }), before);
  await ctx.close();
}

// Keyboard pass: tab through the page and write down where focus lands.
for (const [name, path] of pages.filter(([n]) => !n.startsWith('06'))) {
  const ctx = await browser.newContext({ viewport: views[0][1] });
  await noCover(ctx);
  const page = await ctx.newPage();
  await page.goto(base + path, { waitUntil: 'networkidle' });
  const order = [];
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab');
    const d = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      const ring = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
      const rowRing = e.closest('.row, .os-shot') ? getComputedStyle(e.closest('.row, .os-shot')).outlineStyle !== 'none' : false;
      return {
        tag: e.tagName.toLowerCase(),
        text: (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
        href: e.getAttribute('href') || '',
        visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
        ring: ring || rowRing,
      };
    });
    if (!d) break;
    order.push(d);
  }
  report.focus[name] = order;
  await ctx.close();
}

await browser.close();
server.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
for (const [k, v] of Object.entries(report.weights)) console.log(`first view ${String(v.firstViewKB).padStart(5)} KB  ${k}`);
console.log(`\nrequests to other hosts: ${report.outside.length}`);
report.outside.forEach((u) => console.log('  ' + u));
console.log(`\nscripts off, home page: h1 "${report.noScript.h1}", stage image ${report.noScript.stageImage}, links in main: ${report.noScript.sectionLinks.join(' ')}`);
console.log(`\nloop: ${JSON.stringify(report.loop)}`);
for (const [k, v] of Object.entries(report.focus)) {
  console.log(`\nfocus order: ${k} (${v.length} stops)`);
  v.forEach((d, i) => console.log(`  ${String(i + 1).padStart(2)}. ${d.tag} "${d.text}" ${d.href}${d.visible ? '' : '  [not in view]'}${d.ring ? '' : '  [no focus ring]'}`));
}
