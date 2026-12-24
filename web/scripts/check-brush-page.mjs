// Checks the built brush page in a real browser: what the tests cannot see without one.
//
//   node web/scripts/check-brush-page.mjs --media <media folder> [--port 4655]
//
// It serves web/site/dist, opens it in Chromium with no window, prints one line for each check and exits 1 if one
// fails. Build the site first. It writes nothing.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { WEB, args, mediaDir } from './lib/common.mjs';

const a = args();
const port = Number(a.port) || 4655;
const base = `http://localhost:${port}`;
const page = `${base}/tools/brushes/search/?loading=off`;
const server = spawn(process.execPath, [join(WEB, 'scripts', 'serve-media.mjs'), '--site', join(WEB, 'site', 'dist'), '--media', mediaDir(a), '--port', String(port)], { stdio: 'ignore' });
let failed = 0;
const check = (what, ok, seen = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${seen}`}`); if (!ok) failed += 1; };
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
// The ink on a canvas, as the sum of what is not see-through.
const probe = () => { window.inkOf = (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i]; return n; }; };
let browser;
try {
  for (let i = 0; i < 50; i += 1) { try { await fetch(base); break; } catch { await wait(200); } }
  browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const open = async (options = {}, before = null, url = page) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
    const p = await context.newPage();
    p.errors = [];
    p.on('pageerror', (e) => p.errors.push(e.message));
    await p.addInitScript(probe);
    if (before) await before(p);
    await p.goto(url);
    return p;
  };
  const liveBench = (p) => p.waitForSelector('#bench.is-live', { timeout: 15000 });

  {
    const p = await open();
    await liveBench(p);
    await p.locator('#b-sheet').scrollIntoViewIfNeeded();
    await p.evaluate(() => document.getElementById('b-sheet').scrollIntoView());
    await p.waitForSelector('.b-live.is-live canvas');
    await wait(800);
    await p.evaluate(() => { window.old = [...document.querySelectorAll('.b-live canvas')]; });
    await p.fill('#b-q', 'ink');
    await wait(900);
    const left = await p.evaluate(() => window.old.filter((c) => c.width !== 1 || c.isConnected).length);
    check('a new search lets go of the canvases of the old cards', left === 0, `${left} still held`);
    await p.fill('#b-q', '');
    await wait(1500);

    await p.click('#b-pause');
    await wait(300);
    const still = await p.evaluate(async () => {
      const c = [...document.querySelectorAll('.b-live canvas')];
      const one = c.map(window.inkOf);
      await new Promise((r) => { setTimeout(r, 700); });
      return c.every((x, i) => window.inkOf(x) === one[i]);
    });
    check('Pause stops every card', still);
    await p.click('#b-pause');
    await wait(7000);
    // Each card's ink as a share of its own most, over one loop: how far apart are cards that stand side by side?
    const spread = await p.evaluate(async () => {
      const c = [...document.querySelectorAll('.b-live canvas')].slice(0, 3);
      const rows = [];
      for (let i = 0; i < 26; i += 1) { rows.push(c.map(window.inkOf)); await new Promise((r) => { setTimeout(r, 250); }); }
      const most = c.map((_, i) => Math.max(...rows.map((r) => r[i])));
      const share = rows.map((r) => r.map((v, i) => v / most[i]));
      return { apart: share.reduce((s, r) => s + Math.max(...r) - Math.min(...r), 0) / share.length, blank: share.filter((r) => r.every((v) => v < 0.03)).length };
    });
    check('after Pause and Play the cards of a row are not in step', spread.apart > 0.3 && spread.blank === 0, JSON.stringify(spread));

    const card = p.locator('.b-card .b-put').nth(4);
    const id = await card.evaluate((b) => b.closest('.b-card').dataset.id);
    await card.click();
    await wait(1200);
    check('On the bench moves the focus to the bench', await p.evaluate(() => document.activeElement.id === 'bench'));
    await p.click('#bench-back');
    await wait(1000);
    check('Back to the sheet returns to that card', await p.evaluate((x) => document.activeElement.closest('.b-card')?.dataset.id === x && document.activeElement.getBoundingClientRect().top > 0, id));
    check('no error on the page', p.errors.length === 0, p.errors.join(' | '));
    await p.context().close();
  }
  {
    // The engine's images fail at first, then come back.
    let blocked = true;
    const p = await open({}, (x) => x.route('**/brushes/engine/*.webp', (r) => (blocked ? r.abort() : r.continue())));
    await p.waitForSelector('#bench.is-still', { timeout: 15000 });
    check('a bench that cannot start says so', await p.locator('#bench-fail').isVisible());
    blocked = false;
    await p.locator('.b-put').first().click();
    await liveBench(p);
    check('the note goes when a brush works', !(await p.locator('#bench-fail').isVisible()));
    await p.context().close();
  }
  {
    const p = await open({}, (x) => x.route(/index\.[\w-]+\.json/, (r) => r.abort()));
    await liveBench(p);
    await p.locator('.b-put').nth(2).click();
    await wait(900);
    const [on, name] = await p.evaluate(() => [document.getElementById('bench-name').textContent, document.querySelectorAll('.b-card__name')[2].textContent]);
    check('On the bench works without the search index', on === name, `${on} / ${name}`);
    await p.context().close();
  }
  for (const [name, url] of [['brush page', page], ['engine lab page', `${base}/lab/brush-engine/?loading=off`]]) {
    const p = await open({ reducedMotion: 'reduce' }, null, url);
    await wait(3500);
    const [moved, ink] = await p.evaluate(async () => {
      const c = [...document.querySelectorAll('canvas:not([hidden])')].filter((x) => x.id === 'bench-canvas' || x.id === 'big' || x.closest('.b-live, .many'));
      const one = c.map(window.inkOf);
      await new Promise((r) => { setTimeout(r, 1200); });
      return [c.filter((x, i) => window.inkOf(x) !== one[i]).length, one[0]];
    });
    check(`${name}: nothing moves under reduced motion, and the stroke is there`, moved === 0 && ink > 0, `${moved} moved, ink ${ink}`);
    await p.context().close();
  }
  for (const width of [375, 768]) {
    const p = await open({ viewport: { width, height: 812 } });
    await liveBench(p);
    await p.locator('.b-card').nth(9).evaluate((c) => c.scrollIntoView({ block: 'center' }));
    await wait(300);
    const button = p.locator('#b-filter-button');
    check(`${width} px: the filter button is in view deep in the sheet`, await button.evaluate((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= 60; }));
    await button.click();
    await p.locator('.b-chip[data-f]').first().click();
    await wait(700);
    const show = await p.evaluate(() => { const b = document.getElementById('b-show'); const r = b.getBoundingClientRect(); return { word: b.textContent, seen: r.top > 0 && r.bottom <= innerHeight, n: document.getElementById('b-number').textContent }; });
    check(`${width} px: the button that shows the results is in view and says how many`, show.seen && show.word === `Show ${show.n} brushes`, JSON.stringify(show));
    await p.click('#b-show');
    await wait(300);
    check(`${width} px: it closes the filters and shows the sheet`, await p.evaluate(() => !document.getElementById('b-rail').classList.contains('is-open') && Math.abs(document.getElementById('b-sheet').getBoundingClientRect().top - 50) < 4));
    check(`${width} px: nothing runs off the side`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.context().close();
  }
} finally {
  await browser?.close();
  server.kill();
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1); }
