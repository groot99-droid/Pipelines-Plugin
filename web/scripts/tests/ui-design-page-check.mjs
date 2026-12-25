// Checks the built catalogue search page in a real browser, and takes its pictures.
//
//   cd web/site && npm run build
//   node web/scripts/tests/ui-design-page-check.mjs [--shots <folder>]
//
// It serves web/site/dist itself on 127.0.0.1 and checks that:
//   - typing a query makes no request other than for a catalogue list on the same site,
//     and that no request carries the query text;
//   - a big list (fonts, a stack) is fetched only when it is picked;
//   - the page shows the same rows as the search module run here in Node;
//   - the address keeps the search, and a copied address gives the same result;
//   - the whole form works from the keyboard, with a visible focus ring;
//   - text meets AA contrast; with scripts off the page explains itself and links on.
// It prints the first-view weight and what loads later. Every navigation has a
// time limit and the whole run stops after 150 seconds whatever happens.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { noCover } from '../lib/no-cover.mjs';
import { makeTable } from '../../site/src/tools/ui-design/table.js';
import { searchDomain, searchStack, weakMatches } from '../../site/src/tools/ui-design/search.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const DIST = join(REPO, 'web', 'site', 'dist');
const DATA = join(REPO, 'web', 'site', 'src', 'data', 'tools', 'ui-design');
const PAGE = '/tools/ui-design/search/';
const shotsAt = process.argv.indexOf('--shots');
const SHOTS = shotsAt > 0 ? resolve(process.argv[shotsAt + 1]) : null;
const NAV = 20000;

const hardStop = setTimeout(() => {
  console.error('STOPPED: the run passed its 150 second limit');
  process.exit(2);
}, 150000);

if (!existsSync(join(DIST, 'tools', 'ui-design', 'search', 'index.html'))) {
  console.error('STOPPED: build the site first (cd web/site && npm run build)');
  process.exit(2);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.xml': 'application/xml' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = normalize(join(DIST, path));
  if (file !== DIST && !file.startsWith(DIST + sep)) { res.writeHead(403).end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const problems = [];
const ok = (cond, msg) => { if (!cond) problems.push(msg); console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); };
const sizeOf = (url) => {
  const f = join(DIST, decodeURIComponent(new URL(url).pathname));
  const file = existsSync(f) && statSync(f).isDirectory() ? join(f, 'index.html') : f;
  if (!existsSync(file)) return { raw: 0, gz: 0 };
  const b = readFileSync(file);
  return { raw: b.length, gz: /\.(woff2|webp|png|jpg|ico)$/.test(file) ? b.length : gzipSync(b, { level: 9 }).length };
};
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const short = (url) => new URL(url).pathname.replace(/\.[A-Za-z0-9_-]{8}\./, '.');
const tableOf = (name) => makeTable(JSON.parse(readFileSync(join(DATA, `${name}.json`), 'utf8')));

const browser = await chromium.launch({ timeout: 30000 });
try {
  // ---------- 1. first view, typing, lazy lists ----------
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await noCover(context);
  context.setDefaultTimeout(10000);
  context.setDefaultNavigationTimeout(NAV);
  const page = await context.newPage();
  const requests = [];
  page.on('request', (r) => requests.push({ url: r.url(), method: r.method(), body: r.postData() || '' }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(base + PAGE, { waitUntil: 'networkidle', timeout: NAV });
  await page.waitForSelector('#ts-form[data-ready="true"]');
  const first = [...requests];
  let raw = 0;
  let gz = 0;
  console.log('\nFirst view:');
  for (const r of first) {
    const s = sizeOf(r.url);
    raw += s.raw; gz += s.gz;
    console.log(`  ${kb(s.raw).padStart(9)}  ${kb(s.gz).padStart(9)} gz  ${short(r.url)}`);
  }
  console.log(`  total ${kb(raw)} as files, ${kb(gz)} compressed, ${first.length} requests\n`);
  ok(raw < 1572864, `first view is under the 1.5 MB budget (${kb(raw)})`);
  ok(first.every((r) => r.url.startsWith(base)), 'the first view asks only this site for files');
  ok(!first.some((r) => /\.json(\?|$)/.test(r.url)), 'no catalogue list is fetched before a search');
  ok(await page.locator('#ts-empty').isVisible(), 'the empty state shows example queries');

  const later = () => requests.slice(first.length);
  /** Type a query (replacing the old one) and wait until the page shows the answer to it. */
  const ask = async (p, list, q) => {
    await p.locator('#ts-q').fill(q);
    await p.waitForFunction(([want]) => document.getElementById('ts-form').dataset.shown === want, [`${list}|${q}`]);
  };
  const QUERY = 'frosted glass transparent blurred layered UI';
  await page.locator('#ts-q').click();
  await page.keyboard.type(QUERY, { delay: 5 });
  await page.waitForSelector('#ts-form[data-state="results"]');
  await page.waitForTimeout(400);
  let after = later();
  ok(after.length === 1 && /\/_astro\/style\.[^/]+\.json$/.test(after[0].url) && after[0].method === 'GET',
    `typing a query made one request, for the styles list (${after.map((r) => `${r.method} ${short(r.url)}`).join(', ') || 'none'})`);
  const leak = (r) => [QUERY, encodeURIComponent(QUERY), QUERY.replace(/ /g, '+'), 'frosted'].some((t) => r.url.includes(t) || r.body.includes(t));
  ok(!requests.some(leak), 'no request holds the query text, in its address or its body');

  // the page shows what the module returns
  const shown = async () => page.locator('#ts-out .ts-row .ts-no__row').allTextContents();
  const want = searchDomain(tableOf('style'), QUERY, 'style', 10);
  ok(JSON.stringify(await shown()) === JSON.stringify(want.results.map((r) => `row ${r.id + 1}`)),
    `the page lists the rows the search module returns (${want.results.map((r) => r.id + 1).join(', ')})`);
  const caption = await page.locator('#ts-out caption').textContent();
  ok(caption.includes(`${want.count} shown of ${want.matched}`), `the caption says how many matched ("${caption}")`);
  ok(new URL(page.url()).hash.includes('q=frosted') && new URL(page.url()).search === '', 'the search is kept in the address, after the # sign');
  if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); }
  const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: join(SHOTS, name), fullPage: false }); };

  // typing more does not fetch again
  const before = requests.length;
  await ask(page, 'style', 'high contrast keyboard');
  await page.waitForTimeout(300);
  ok(requests.length === before, 'a second query in the same list makes no request at all');

  // fonts load only when picked
  ok(!requests.some((r) => /google-fonts/.test(r.url)), 'the fonts list has not been fetched yet');
  await page.locator('label[for="ts-d-google-fonts"]').click();
  await ask(page, 'google-fonts', 'hyperlegible accessible sans typeface for easier reading');
  ok(requests.filter((r) => /google-fonts\.[^/]+\.json$/.test(r.url)).length === 1, 'picking Fonts fetched the fonts list, once');
  const fontCells = await page.locator('#ts-out .ts-row').first().locator('td').allTextContents();
  ok(/OFL|Apache-2\.0|UFL/.test(fontCells.join(' ')), `a font result shows its licence as text (${fontCells.slice(0, 3).join(' / ')})`);
  ok(await page.locator('#ts-out a, #ts-out link, #ts-out img').count() === 0, 'a font result holds no link, image or font file');

  // a stack
  ok(!requests.some((r) => /stack-/.test(r.url)), 'no stack list has been fetched yet');
  await page.locator('#ts-stack').selectOption('astro');
  await ask(page, 'stack-astro', 'ship no browser JavaScript unless interaction requires it');
  ok(requests.filter((r) => /stack-/.test(r.url)).length === 1 && requests.some((r) => /stack-astro\.[^/]+\.json$/.test(r.url)), 'picking the Astro stack fetched that one stack list');
  const wantStack = searchStack(tableOf('stack-astro'), 'ship no browser JavaScript unless interaction requires it', 'astro', 10);
  ok(JSON.stringify(await shown()) === JSON.stringify(wantStack.results.map((r) => `row ${r.id + 1}`)), 'the stack result matches the search module');

  // abstain
  await page.locator('label[for="ts-d-style"]').click();
  await ask(page, 'style', 'zzzzqqqq');
  ok((await page.locator('#ts-form').getAttribute('data-state')) === 'none', 'a nonsense query ends in the "none" state');
  ok((await page.locator('.ts-abstain__stamp').textContent()) === 'No confident match', 'a query the tool will not answer shows "No confident match"');
  ok((await page.locator('#ts-status').textContent()).includes('No confident match'), 'the status line says so too, for screen readers');
  ok(await page.locator('.ts-weak').count() === 0, 'and no weak match, since no word of it is in the list');

  // weak matches, and the other lists
  await ask(page, 'style', 'portfolio');
  const weakRows = await page.locator('#ts-out .ts-weak__row .ts-no__row').allTextContents();
  ok(JSON.stringify(weakRows) === JSON.stringify(weakMatches(tableOf('style'), 'portfolio', 'style', null, 3).map((r) => `row ${r.id + 1}`)) && weakRows.length > 0,
    `the nearest rows are shown (${weakRows.join(', ')})`);
  ok((await page.locator('.ts-weak__tag').allTextContents()).every((t) => t === 'Weak') && await page.locator('#ts-out .ts-row').count() === 0, 'each is marked Weak, and none is drawn as a result');
  await page.waitForSelector('#ts-form[data-looked]');
  const lists = await page.locator('#ts-elsewhere a strong').allTextContents();
  ok(lists.includes('Landing pages') && (await page.locator('#ts-status').textContent()).includes('Landing pages'), `other lists that do match are offered (${lists.join(', ')})`);
  ok(!/\d%|\d\.\d/.test(await page.locator('.ts-abstain__why').first().textContent()), 'the message quotes no score');
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'search-1440-weak.png') });
  await page.locator('#ts-elsewhere a', { hasText: 'Landing pages' }).click();
  await page.waitForFunction(() => document.getElementById('ts-form').dataset.shown === 'landing|portfolio');
  ok(await page.locator('#ts-out .ts-row').count() > 0, 'choosing one searches that list for the same words');
  await page.locator('label[for="ts-d-style"]').click();
  await ask(page, 'style', 'glasmorphism');
  const near = await page.locator('.ts-near a').allTextContents();
  ok(JSON.stringify(near) === JSON.stringify(searchDomain(tableOf('style'), 'glasmorphism', 'style', 10).suggestions) && near.includes('glassmorphism'),
    `a misspelling is offered near words (${near.join(', ')})`);
  await page.locator('.ts-near a', { hasText: /^glassmorphism$/ }).click();
  await page.waitForFunction(() => document.getElementById('ts-form').dataset.shown === 'style|glassmorphism');
  ok((await page.locator('#ts-q').inputValue()) === 'glassmorphism' && (await page.locator('#ts-out caption').textContent()).includes('found by name'), 'choosing a near word searches for it');

  after = later();
  ok(after.every((r) => r.url.startsWith(base) && r.method === 'GET' && /\/_astro\/[^/]+\.json$/.test(new URL(r.url).pathname)),
    `everything fetched after the first view is a catalogue list on this site (${after.length} files)`);
  ok(!requests.some((r) => !r.url.startsWith(base)), 'no request went to any other host');
  console.log('\nLoaded later, on demand:');
  for (const r of after) { const s = sizeOf(r.url); console.log(`  ${kb(s.raw).padStart(9)}  ${kb(s.gz).padStart(9)} gz  ${short(r.url)}`); }
  console.log('');

  // a copied address gives the same result, in both spellings
  const page2 = await context.newPage();
  await page2.goto(`${base}${PAGE}#q=${encodeURIComponent(QUERY)}&domain=style`, { waitUntil: 'networkidle', timeout: NAV });
  await page2.waitForSelector('#ts-form[data-state="results"]');
  ok(JSON.stringify(await page2.locator('#ts-out .ts-row .ts-no__row').allTextContents()) === JSON.stringify(want.results.map((r) => `row ${r.id + 1}`)), 'opening a copied address shows the same result');
  await page2.goto(`${base}${PAGE}?q=${encodeURIComponent('pricing plans tiers comparison landing CTA')}&domain=landing`, { waitUntil: 'networkidle', timeout: NAV });
  await page2.waitForSelector('#ts-form[data-state="results"]');
  ok((await page2.locator('#ts-out caption').textContent()).startsWith('Landing pages'), 'an address written with ?q=&domain= is read as well');
  await page2.close();

  // ---------- 2. keyboard ----------
  const kpage = await context.newPage();
  await kpage.goto(base + PAGE, { waitUntil: 'networkidle', timeout: NAV });
  await kpage.waitForSelector('#ts-form[data-ready="true"]');
  const ring = () => kpage.evaluate(() => {
    const a = document.activeElement;
    const shown = a.classList.contains('vh') ? a.nextElementSibling : a;
    const cs = getComputedStyle(shown);
    return { id: a.id || a.tagName, width: parseFloat(cs.outlineWidth) || 0, style: cs.outlineStyle };
  });
  await kpage.keyboard.press('Tab'); // skip link
  let hops = 0;
  while ((await kpage.evaluate(() => document.activeElement.id)) !== 'ts-q' && hops++ < 20) await kpage.keyboard.press('Tab');
  ok((await kpage.evaluate(() => document.activeElement.id)) === 'ts-q', `the Tab key reaches the query field (${hops + 1} presses)`);
  const rings = [await ring()];
  await kpage.keyboard.type('keyboard focus');
  await kpage.keyboard.press('Enter');
  await kpage.waitForSelector('#ts-form[data-state="results"]');
  await kpage.keyboard.press('Tab'); rings.push(await ring()); // Search button
  await kpage.keyboard.press('Tab'); rings.push(await ring()); // domain radios
  ok((await kpage.evaluate(() => document.activeElement.name)) === 'domain', 'Tab moves on to the list picker');
  for (let i = 0; i < 5; i++) await kpage.keyboard.press('ArrowRight'); // style -> ux
  await kpage.waitForFunction(() => document.querySelector('#ts-out caption')?.textContent.startsWith('UX rules'));
  ok(true, 'arrow keys change the list and the result follows');
  await kpage.keyboard.press('Tab'); rings.push(await ring()); // stack select
  await kpage.keyboard.press('Tab'); rings.push(await ring()); // rows
  await kpage.keyboard.press('Tab'); rings.push(await ring()); // first More button
  ok((await kpage.evaluate(() => document.activeElement.className)) === 'ts-morebtn', 'Tab reaches the first "More" button');
  await kpage.keyboard.press('Enter');
  ok(await kpage.evaluate(() => document.activeElement.getAttribute('aria-expanded') === 'true' && !document.getElementById('ts-more-0').hidden), 'Enter opens the row\'s details');
  ok(rings.every((r) => r.width >= 2 && r.style !== 'none'), `every stop shows a focus ring (${rings.map((r) => `${r.id} ${r.width}px`).join(', ')})`);
  await shot(kpage, 'search-1440-keyboard-details.png');

  // the skip link's "#main" must not wipe the search
  await kpage.evaluate(() => { location.hash = '#main'; });
  await kpage.waitForTimeout(300);
  ok((await kpage.locator('#ts-q').inputValue()) === 'keyboard focus' && await kpage.locator('#ts-out caption').count() === 1, 'following the skip link leaves the search as it was');

  // ---------- 3. contrast ----------
  const low = await kpage.evaluate(() => {
    const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number); return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 }; };
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0.99) return c.rgb; } return [239, 234, 221]; };
    const out = [];
    for (const el of document.querySelectorAll('main *')) {
      if (el.closest('.ts-swatch, .vh, noscript, script')) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own || !el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      const fg = parse(cs.color);
      if (!fg) continue;
      const a = lum(fg.rgb); const b = lum(bgOf(el));
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const size = parseFloat(cs.fontSize);
      const need = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700) ? 3 : 4.5;
      if (ratio < need) out.push(`${el.tagName.toLowerCase()}.${el.className} ${ratio.toFixed(2)} "${el.textContent.trim().slice(0, 30)}"`);
    }
    return out;
  });
  ok(low.length === 0, `text in the page body meets AA contrast${low.length ? `: ${low.slice(0, 6).join('; ')}` : ''}`);
  await kpage.close();

  ok(errors.length === 0, `no script error in the page${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);

  // the search script does not arrive: the page must say so
  const blocked = await context.newPage();
  await blocked.route(/index\.astro_astro_type_script[^/]*\.js$/, (route) => route.abort());
  await blocked.goto(base + PAGE, { waitUntil: 'load', timeout: NAV });
  await blocked.waitForTimeout(300);
  ok(await blocked.locator('#ts-old').isVisible(), 'if the search script cannot start, the page says so');
  ok(!(await page.locator('#ts-old').isVisible()), 'and that notice stays hidden when the search works');
  await blocked.close();

  // ---------- 4. scripts off ----------
  const offContext = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 900 } });
  offContext.setDefaultTimeout(10000);
  const off = await offContext.newPage();
  await off.goto(base + PAGE, { waitUntil: 'load', timeout: NAV });
  ok(!(await off.locator('#ts-form').isVisible()), 'with scripts off the dead form is not shown');
  ok(await off.locator('.ts-noscript').isVisible() && (await off.locator('.ts-noscript').textContent()).includes('needs scripts'), 'with scripts off the page says the search needs scripts');
  ok(await off.locator('.ts-noscript a[href="/tools/ui-design/"]').count() === 1, 'and it links on to the tool\'s own page');
  ok(await off.locator('.ts-read').isVisible(), 'the notes stay readable');
  await shot(off, 'search-1440-scripts-off.png');
  await offContext.close();

  // ---------- 5. pictures ----------
  if (SHOTS) {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      const c = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1 });
      await noCover(c);
      c.setDefaultTimeout(10000);
      const p = await c.newPage();
      const states = [
        ['empty', ''],
        ['results-styles', `#q=${encodeURIComponent(QUERY)}&domain=style`],
        ['results-colours', `#q=${encodeURIComponent('beauty spa wellness soft pink lavender palette')}&domain=color`],
        ['results-fonts', `#q=${encodeURIComponent('hyperlegible accessible sans typeface for easier reading')}&domain=google-fonts`],
        ['results-stack-astro', `#q=${encodeURIComponent('ship no browser JavaScript unless interaction requires it')}&domain=stack&stack=astro`],
        ['abstain', `#q=${encodeURIComponent('enterprise dashboard')}&domain=icons`],
        ['abstain-misspelling', `#q=${encodeURIComponent('glasmorphism dashbord')}&domain=style`],
        ['by-name', `#q=${encodeURIComponent('Neubrutalism')}&domain=style`],
      ];
      for (const [name, hash] of states) {
        await p.goto('about:blank');
        await p.goto(base + PAGE + hash, { waitUntil: 'networkidle', timeout: NAV });
        await p.waitForSelector('#ts-form[data-ready="true"]');
        if (hash) await p.waitForSelector('#ts-form[data-state="results"], #ts-form[data-state="none"]');
        await p.waitForTimeout(250);
        await p.screenshot({ path: join(SHOTS, `search-${w}-${name}.png`) });
        if (name !== 'empty') {
          await p.locator(name.startsWith('abstain') ? '.ts-abstain' : '#ts-out').scrollIntoViewIfNeeded();
          await p.evaluate(() => { const o = document.getElementById('ts-status'); window.scrollTo(0, o.getBoundingClientRect().top + window.scrollY - 12); });
          await p.waitForTimeout(150);
          await p.screenshot({ path: join(SHOTS, `search-${w}-${name}-table.png`) });
        }
        const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        ok(wide <= 1, `${w} px wide, ${name}: the page does not scroll sideways`);
      }
      await p.goto(base + PAGE + states[1][1], { waitUntil: 'networkidle', timeout: NAV });
      await p.waitForSelector('#ts-form[data-state="results"]');
      await p.screenshot({ path: join(SHOTS, `search-${w}-full-page.png`), fullPage: true });
      await c.close();
    }
    console.log(`pictures written to ${SHOTS.split(sep).slice(-2).join('/')}`);
  }
  await context.close();
} finally {
  await browser.close().catch(() => {});
  server.close();
  clearTimeout(hardStop);
}

console.log(problems.length ? `\n${problems.length} check(s) failed` : '\nall checks passed');
process.exit(problems.length ? 1 : 0);
