// Looks at the scroll movement on one real page of each kind in the built site, at 1280x800 and 375x812, and fails when
//   - a moving element does not change enough to be noticed while at least half of it is on the screen
//   - a line out of focus is cut off by a box that clips it
//   - the first view is not the same as with motion switched off
//   - a moving element is soft or faint in the middle of the screen, or still soft anywhere on the screen when the page has come to its end
//   - an element reached by a jump link, the skip link or the keyboard is not sharp at once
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
  brushes: ['/tools/brushes/search/', ['fx-pull', 't-h']],
  catalogue: ['/tools/ui-design/search/', ['fx-pull']],
  credits: ['/credits/', ['fx-squeeze', 't-h'], '#ui-design'],
  privacy: ['/privacy/', ['fx-squeeze', 't-h']],
  missing: ['/404.html', ['fx-pull']],
};
/**
 * The brush page has a live bench: with motion allowed its stroke draws itself over and over, and with motion reduced it
 * stands finished. So its first view differs between the two on purpose, and by another amount at every look. That is the
 * brush engine, and check-brush-page.mjs looks after it; here the question is what the scroll styles do. So for the first
 * picture, and for this page only, the strokes stand still in both modes, by the page's own "Pause strokes" button as an
 * earlier page of the visit would have left it. Nothing is masked: the bench, its finished stroke and its controls are
 * compared like the rest. After the picture the strokes play again, and the pass down the page is made with them running.
 */
const STROKES = { kind: 'brushes', key: 'rosw-brush-strokes' };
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
  // Where the letters are: the box of a heading may be as tall as the cell it stands in.
  const letters = (e) => { const range = document.createRange(); range.selectNodeContents(e); return range.getBoundingClientRect(); };
  // The part of it a visitor has on the screen, 0 to 1. A picture is seen through its frame, a leaf and a knob on their door.
  window.__seen = (e) => {
    const box = e.closest('.door') ?? (e.matches('.fx-push') ? e.parentElement : null);
    const r = box ? box.getBoundingClientRect() : letters(e);
    return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) / Math.min(r.height, innerHeight);
  };
  // The letters, against every box around them that clips. The soft edge of a blur reaches about twice its radius.
  window.__cutOff = (e) => {
    const blur = window.__look(e).blur;
    if (blur < 0.5 || !e.textContent.trim()) return null;
    const t = letters(e);
    for (let p = e.parentElement; p && p.tagName !== 'MAIN'; p = p.parentElement) {
      const c = getComputedStyle(p);
      if (c.overflowX === 'visible' && c.overflowY === 'visible') continue;
      const b = p.getBoundingClientRect(), more = c.overflowX === 'clip' ? parseFloat(c.overflowClipMargin) || 0 : 0;
      const room = Math.min(t.left - b.left, t.top - b.top, b.right - t.right, b.bottom - t.bottom) + more;
      if (room < 2 * blur) return `${p.tagName.toLowerCase()}.${p.className} leaves ${room.toFixed(0)}px for a blur of ${blur.toFixed(1)}px`;
    }
    return null;
  };
  // What a visitor would notice, by effect: the least that must change between two looks at it on the screen.
  const m = (t) => (t === 'none' ? [1, 0, 0, 1, 0, 0] : t.match(/-?[\d.e-]+/g).map(Number));
  const span = (looks, f) => { const v = looks.map(f); return Math.max(...v) - Math.min(...v); };
  const ENOUGH = {
    'fx-rack': (l) => span(l, (x) => x.blur) >= 1, 'fx-rack-in': (l) => span(l, (x) => x.blur) >= 1, 't-h': (l) => span(l, (x) => x.blur) >= 0.8,
    'fx-rack-out': (l) => span(l, (x) => x.blur) >= 1.5,
    'fx-cut': (l) => span(l, (x) => +x.weight) >= 200, 'fx-jump': (l) => span(l, (x) => +x.weight) >= 200,
    'fx-squeeze': (l) => span(l, (x) => parseFloat(x.stretch)) >= 15 || span(l, (x) => m(x.move)[0]) >= 0.2,
    'fx-pull': (l) => span(l, (x) => m(x.move)[0]) >= 0.12, 't-title': (l) => span(l, (x) => m(x.move)[0]) >= 0.12,
    'fx-pan': (l) => span(l, (x) => m(x.move)[4]) >= 10,
    'fx-push': (l) => span(l, (x) => m(x.move)[0]) >= 0.035,
    door__leaf: (l) => span(l, (x) => m(x.move)[0]) >= 0.07, door__knob: (l) => span(l, (x) => m(x.move)[4]) >= 10,
  };
  window.__noticed = (kinds, looks) => looks.length > 1 && kinds.every((k) => ENOUGH[k]?.(looks) ?? false);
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
      const strokes = kind === STROKES.kind;
      if (strokes) await context.addInitScript((key) => { try { sessionStorage.setItem(key, 'paused'); } catch { /* about:blank stores nothing */ } }, STROKES.key);
      const page = await context.newPage();
      await page.goto(url + path, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => Promise.all([...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight && !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 3000); }))));
      if (strokes) {
        await page.waitForSelector('#bench.is-live', { timeout: 15000 });
        const state = await page.evaluate(() => [document.getElementById('b-pause').dataset.paused, document.getElementById('bench-t').value].join(' '));
        if (state !== 'true 100') fail(where, `the strokes do not stand finished for the first picture (${state})`);
      }
      await page.waitForTimeout(400);
      await page.evaluate(helpers);
      // The home page offers "Show the live set" to a visitor who asked for less motion. That is meant.
      await page.addStyleTag({ content: '.os-slug { visibility: hidden; }' });
      const top = await page.evaluate(() => Math.ceil(document.querySelector('main').getBoundingClientRect().top) + 6); // the header has the moving logo and a strip of tape
      seen[motion] = { shot: await page.screenshot({ clip: { x: 0, y: top, width: wide, height: high - top } }) };
      if (strokes && motion) {
        await page.evaluate(() => document.getElementById('b-pause').click());
        await page.waitForFunction(() => document.getElementById('bench-t').value !== '100', null, { timeout: 5000 });
      }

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
          // On Work, Games and ESC-zine99 the row decides, from where its words start.
          const row = e.matches('.works-row__no, .works-row__name, .esc-row__no, .esc-row__name') && e.closest('.works-row, .esc-row');
          const start = row ? row.getBoundingClientRect().top + 14 : at;
          const looks = new Set(); const onScreen = []; let cut = null; let soft = ''; let faint = 1;
          const ys = [0, 0.03, 0.06, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.6].map((f) => f * innerHeight);
          for (const f of [1.02, 0.97, 0.92, 0.86, 0.8, 0.74, 0.6, 0.45, 0.3, 0.2, 0.1, 0.02]) ys.push(at - f * innerHeight);
          for (const y of ys.filter((v) => v >= 0 && v <= max)) {
            scrollTo(0, y); await frame();
            const l = window.__look(e), r = e.getBoundingClientRect();
            looks.add(JSON.stringify(l));
            if (window.__seen(e) >= 0.5) { onScreen.push(l); cut ??= window.__cutOff(e); }
            const middle = (r.top + Math.min(r.bottom, r.top + innerHeight)) / 2 / innerHeight;
            if (r.bottom > 0 && r.top < innerHeight) faint = Math.min(faint, l.opacity);
            if (middle > 0.33 && middle < 0.67 && (l.blur > 0.6 || l.opacity < 0.9)) soft = `blur ${l.blur.toFixed(1)}px, opacity ${l.opacity.toFixed(2)} at ${Math.round(middle * 100)}% of the screen`;
          }
          const entry = getComputedStyle(e).animationName.includes('fx-e');
          out.push({ kinds: window.__kind(e), text: e.textContent.trim().slice(0, 30), looks: looks.size, noticed: window.__noticed(window.__kind(e), onScreen), cut, soft, faint, wasThere: entry && start < innerHeight });
        }
        scrollTo(0, max); await frame();
        const stuck = window.__fx.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight - 40 && window.__seen(e) >= 0.9 && window.__look(e).blur > 0.4; }).map((e) => e.textContent.trim().slice(0, 30));
        return { out, stuck };
      });
      const there = new Set(report.out.flatMap((r) => r.kinds));
      for (const k of expected) if (!there.has(k)) fail(where, `no ${k} on the page`);
      for (const r of report.out) {
        const what = `${r.kinds.join(' ')} "${r.text}"`;
        if (r.looks < 2 && !r.wasThere) fail(where, `${what} never moves`);
        else if (!r.noticed && !r.wasThere) fail(where, `${what} moves, but not enough to be noticed while it is on the screen`);
        if (r.cut) fail(where, `${what} is cut off while it is soft: ${r.cut}`);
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

      // The skip link: the title it lands on, and everything else on the screen, is sharp.
      await page.evaluate(() => { scrollTo(0, 300); location.hash = '#main'; });
      await still(page);
      const landed = await page.evaluate(() => window.__fx.filter((e) => window.__seen(e) > 0 && (window.__look(e).blur > 0 || window.__look(e).opacity < 1)).map((e) => e.textContent.trim().slice(0, 30)));
      for (const t of landed) fail(where, `"${t}" is soft after the skip link`);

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
