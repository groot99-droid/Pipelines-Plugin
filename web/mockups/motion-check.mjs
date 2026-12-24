// Looks at the scroll movement on one real page of each kind in the built site, at 1280x800 and 375x812, and fails when
//   - a moving element does not change at all while the page passes its range
//   - the first view is not the same as with motion switched off
//   - a moving element is soft or faint in the middle of the screen, or still soft when the page has come to its end
//   - an element reached by a jump link or by the keyboard is not sharp at once
//   - anything moves with "reduce motion" set, or in print
//   - the page scrolls sideways, at any point
//   - the layout shifts more, while scrolling, than it does with motion switched off
// The styles themselves are in web/site/src/styles/fx.css.
//
//   cd web/scripts && node ../mockups/motion-check.mjs            (build the site first)
//   ... --only tools,work    some page kinds
//   ... --size 1920x1080    another size
//   ... --media <folder>     the local media folder, for the pictures kept there
//   ... --out <folder>       keeps both pictures of a first view that differs
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { readdirSync, existsSync } from 'node:fs';
import { noCover } from '../scripts/lib/no-cover.mjs';
import { startServer } from '../scripts/serve-media.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(pathToFileURL(join(HERE, '..', 'scripts', 'package.json')));
const { chromium } = require('playwright');
const sharp = require('sharp');
const DIST = join(HERE, '..', 'site', 'dist');
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const first = (dir) => readdirSync(join(DIST, dir), { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(DIST, dir, d.name, 'index.html')))[0].name;

/** kind: [address, the names of the effects that must be there, a jump link to try] */
const PAGES = {
  home: ['/', ['fx-rack', 'fx-cut']],
  scenes: ['/scenes/', ['fx-squeeze', 'fx-rack-in', 'fx-cut'], '#library'],
  scene: [`/scenes/lot/${first('scenes/lot')}/`, ['fx-rack-out', 'fx-push']],
  set: [`/scenes/sets/${first('scenes/sets')}/`, ['fx-rack-out', 'fx-rack-in', 'fx-push']],
  models: ['/scenes/models/', ['fx-squeeze', 'fx-rack-in']],
  library: ['/scenes/library/', ['fx-squeeze', 'fx-rack-in']],
  esc: ['/esc-zine99/', ['fx-pan', 'fx-rack-in', 'fx-cut'], '.esc-row:nth-child(4)'],
  games: ['/games/', ['fx-jump', 'fx-rack-in', 'fx-cut']],
  work: ['/work/', ['fx-pan', 'fx-rack-out', 'fx-rack-in', 'fx-cut']],
  tools: ['/tools/', ['fx-pull', 'door__leaf', 'door__knob', 't-h', 'fx-rack-in']],
  tool: ['/tools/graphic-design/', ['t-title', 't-h']],
  preflight: ['/tools/graphic-design/preflight/', ['t-title', 't-h']],
  brushes: ['/tools/brushes/search/', ['t-title', 't-h']],
  catalogue: ['/tools/ui-design/search/', ['fx-pull']],
  credits: ['/credits/', ['fx-squeeze', 't-h'], '#ui-design'],
  privacy: ['/privacy/', ['fx-squeeze', 't-h']],
  missing: ['/404.html', ['fx-rack-out']],
};
const only = arg('only')?.split(',');
const kinds = Object.entries(PAGES).filter(([k]) => !only || only.includes(k));

// Runs in the page: everything with a movement of fx.css on it, and what it looks like now.
const helpers = () => {
  const names = (e) => getComputedStyle(e).animationName.split(', ').filter((n) => n.startsWith('fx-'));
  window.__fx = [...document.querySelectorAll('main *')].filter((e) => names(e).length && e.getClientRects().length);
  window.__look = (e) => {
    const c = getComputedStyle(e);
    return { blur: parseFloat(/blur\(([\d.e-]+)/.exec(c.filter)?.[1] ?? 0), opacity: +c.opacity, move: c.transform, weight: c.fontWeight, stretch: c.fontStretch };
  };
  window.__kind = (e) => {
    const own = [...e.classList].filter((c) => /^(fx-|door__|t-h$)/.test(c) && c !== 'fx-late');
    return own.length ? own : e.closest('.t-title') ? ['t-title'] : ['?'];
  };
  window.__moving = () => [...document.querySelectorAll('*')].filter((e) => names(e).length).length;
};
const shifts = () => {
  window.__cls = 0;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
};
const still = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

const { server, url } = await startServer({ site: DIST, media: arg('media') ?? DIST, port: 0 });
// With no 3D the home page keeps its still, so its first view holds still and the frames come in time.
const browser = await chromium.launch({ args: ['--disable-3d-apis'] });
let bad = 0;
const fail = (where, what) => { bad += 1; console.log(`  FAIL ${where}: ${what}`); };

const sizes = (arg('size') ?? '1280x800,375x812').split(',').map((s) => s.split('x').map(Number));
for (const [wide, high] of sizes) {
  console.log(`\n${wide}x${high}`);
  for (const [kind, [path, expected, jump]] of kinds) {
    const where = `${kind} ${wide}`;
    const seen = {};
    for (const motion of [true, false]) {
      const context = await browser.newContext({ viewport: { width: wide, height: high }, reducedMotion: motion ? 'no-preference' : 'reduce' });
      await noCover(context);
      await context.addInitScript(shifts);
      const page = await context.newPage();
      await page.goto(url + path, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => Promise.all([...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight && !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 3000); }))));
      await page.waitForTimeout(400);
      await page.evaluate(helpers);
      // The home page offers "Show the live set" to a visitor who asked for less motion. That is meant.
      await page.addStyleTag({ content: '.os-slug { visibility: hidden; }' });
      const top = await page.evaluate(() => Math.ceil(document.querySelector('main').getBoundingClientRect().top) + 6); // the header has the moving logo and a strip of tape
      seen[motion] = { shot: await page.screenshot({ clip: { x: 0, y: top, width: wide, height: high - top } }) };

      // One pass down the page, as a visitor makes it, for the layout and for sideways scrolling.
      // Shifts while the page loads (a font that comes late) are the same with motion and without, and are not counted.
      await page.evaluate(() => { window.__cls = 0; });
      const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      const pass = Math.min(end, 9000);
      let sideways = 0;
      for (let y = 0; y <= pass; y += Math.max(60, pass / 60)) {
        sideways = Math.max(sideways, await page.evaluate((v) => {
          scrollTo(60, v);
          const x = scrollX;
          scrollTo(0, v);
          return Math.max(x, document.documentElement.scrollWidth - document.documentElement.clientWidth);
        }, y));
        await still(page);
      }
      if (sideways) fail(where, `the page scrolls ${sideways}px sideways${motion ? '' : ' (motion reduced)'}`);
      seen[motion].cls = await page.evaluate(() => window.__cls);

      if (!motion) {
        for (const y of [0, 200, 900]) {
          const n = await page.evaluate((v) => { scrollTo(0, v); return window.__moving(); }, y);
          if (n) fail(where, `${n} elements move with motion reduced`);
        }
        await context.close();
        continue;
      }

      // Every moving element, looked at while it passes its range.
      const report = await page.evaluate(async () => {
        const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const max = document.documentElement.scrollHeight - innerHeight;
        const out = [];
        for (const e of window.__fx) {
          scrollTo(0, 0); await frame();
          const at = e.getBoundingClientRect().top;
          const looks = new Set(); let soft = ''; let faint = 1;
          const ys = [0, 0.03, 0.06, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5].map((f) => f * innerHeight);
          for (const f of [1.02, 0.97, 0.92, 0.86, 0.8, 0.74, 0.6, 0.45, 0.3, 0.2, 0.1, 0.02]) ys.push(at - f * innerHeight);
          for (const y of ys.filter((v) => v >= 0 && v <= max)) {
            scrollTo(0, y); await frame();
            const l = window.__look(e), r = e.getBoundingClientRect();
            looks.add(JSON.stringify(l));
            const middle = (r.top + Math.min(r.bottom, r.top + innerHeight)) / 2 / innerHeight;
            if (r.bottom > 0 && r.top < innerHeight) faint = Math.min(faint, l.opacity);
            if (middle > 0.33 && middle < 0.67 && (l.blur > 0.6 || l.opacity < 0.9)) soft = `blur ${l.blur.toFixed(1)}px, opacity ${l.opacity.toFixed(2)} at ${Math.round(middle * 100)}% of the screen`;
          }
          const entry = getComputedStyle(e).animationName.includes('fx-e');
          out.push({ kinds: window.__kind(e), text: e.textContent.trim().slice(0, 30), looks: looks.size, soft, faint, wasThere: entry && at < innerHeight });
        }
        scrollTo(0, max); await frame();
        const stuck = window.__fx.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > innerHeight / 2 && r.top < innerHeight - 40 && window.__look(e).blur > 0.4; }).map((e) => e.textContent.trim().slice(0, 30));
        return { out, stuck };
      });
      const there = new Set(report.out.flatMap((r) => r.kinds));
      for (const k of expected) if (!there.has(k)) fail(where, `no ${k} on the page`);
      for (const r of report.out) {
        const what = `${r.kinds.join(' ')} "${r.text}"`;
        if (r.looks < 2 && !r.wasThere) fail(where, `${what} never moves`);
        if (r.looks > 1 && r.wasThere) fail(where, `${what} was in the first view and moves after all`);
        if (r.soft) fail(where, `${what} is not sharp in the middle: ${r.soft}`);
        if (r.faint < 0.595) fail(where, `${what} goes down to opacity ${r.faint}`);
      }
      for (const s of report.stuck) fail(where, `"${s}" is still soft at the end of the page`);
      const moved = report.out.filter((r) => r.looks > 1).length;

      // The keyboard: a link at the foot of the screen, and the name beside it.
      const focus = await page.evaluate(async () => {
        const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const e = window.__fx.filter((x) => getComputedStyle(x).animationName.includes('fx-e') && x.closest('li, a')).at(-1);
        const box = e?.closest('li, a');
        const link = box && (box.matches('a') ? box : box.querySelector('a'));
        if (!link) return null;
        scrollTo(0, scrollY + e.getBoundingClientRect().top - innerHeight * 0.95); await frame();
        const before = window.__look(e).blur;
        link.focus({ preventScroll: true, focusVisible: true }); await frame();
        const after = window.__look(e);
        document.activeElement.blur();
        return { before, after: after.blur, opacity: after.opacity };
      });
      if (focus && (focus.after > 0 || focus.opacity < 1)) fail(where, `a row reached by the keyboard is not sharp (${JSON.stringify(focus)})`);

      if (jump) {
        const hash = jump.startsWith('#') ? jump : `#${await page.locator(jump).getAttribute('id')}`;
        await page.evaluate((h) => { location.hash = h; }, hash);
        await still(page);
        const l = await page.evaluate((h) => {
          const t = document.querySelector(h);
          return window.__fx.filter((e) => t === e || t.contains(e)).slice(0, 2).map((e) => window.__look(e));
        }, hash);
        if (!l.length || l.some((x) => x.blur > 0 || x.opacity < 1)) fail(where, `${hash} is not sharp after the jump`);
      }

      await page.emulateMedia({ media: 'print' });
      const printed = await page.evaluate(() => window.__moving());
      if (printed) fail(where, `${printed} elements move in print`);
      seen[motion].line = `${moved} of ${report.out.length} moving elements seen to move`;
      await context.close();
    }

    const [a, b] = await Promise.all([true, false].map((m) => sharp(seen[m].shot).removeAlpha().raw().toBuffer()));
    // A line that can move is drawn on a layer of its own, which may sit a part of a pixel off. So a pixel counts as
    // different only when it falls outside what the nine pixels around it are in the other picture. A few pixels in a million do, at the edges of letters.
    let off = 0;
    for (let i = 0; i < a.length; i += 1) {
      if (Math.abs(a[i] - b[i]) <= 40) continue;
      let low = 255, high = 0;
      for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) {
        const v = b[i + (dy * wide + dx) * 3];
        if (v < low) low = v;
        if (v > high) high = v;
      }
      if (a[i] < low - 24 || a[i] > high + 24) off += 1;
    }
    if (off > 150 && arg('out')) for (const m of [true, false]) await sharp(seen[m].shot).toFile(join(arg('out'), `${kind}-${wide}-${m ? 'motion' : 'plain'}.png`));
    if (off > 150) fail(where, `the first view is not the one without motion: ${off} pixels differ`);
    if (seen.true.cls > seen.false.cls + 0.0005) fail(where, `layout shift ${seen.true.cls.toFixed(4)} with motion, ${seen.false.cls.toFixed(4)} without`);
    console.log(`  ${kind.padEnd(10)} ${seen.true.line}; first view ${off} pixels off; layout shift while scrolling ${seen.true.cls.toFixed(4)} (without motion ${seen.false.cls.toFixed(4)})`);
  }
}
await browser.close();
server.close();
console.log(bad ? `\nFAIL: ${bad}` : '\nok');
process.exit(bad ? 1 : 0);
