// Evidence for the home page and its set. Every mode has a timeout on each
// navigation and a hard limit on the whole run: when the limit passes, the
// process exits with code 3 whatever state the browser is in.
//
//   node shoot-home.mjs --explore <views.json> --out <folder>   look at the set from any point (lab page)
//
// Build the site first (npm run build in web/site). The media folder comes from
// --media or HUB_MEDIA_LOCAL.
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve-media.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const flag = (name) => process.argv.includes('--' + name);

const LIMIT_MS = Number(arg('limit', 240)) * 1000;
const NAV_MS = 30000;
const killer = setTimeout(() => { console.error(`HARD LIMIT: ${LIMIT_MS / 1000} s passed, giving up.`); process.exit(3); }, LIMIT_MS);

const out = resolve(arg('out', '.'));
const media = arg('media', process.env.HUB_MEDIA_LOCAL || join(HERE, '..', '..', '..', '..', 'hub-media-local'));
const site = arg('site', join(HERE, '..', 'site', 'dist'));
mkdirSync(out, { recursive: true });
const SET = arg('set', 'ten_bells');
const SIZE = arg('size', '2048q16');

const GPU = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];
const SOFT = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const launch = (software = false) => chromium.launch({ headless: true, args: software ? SOFT : GPU });

async function newPage(browser, { width = 1440, height = 900, ...rest } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...rest });
  const page = await context.newPage();
  page.setDefaultTimeout(NAV_MS);
  page.setDefaultNavigationTimeout(NAV_MS);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { context, page, errors };
}
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));

let server = null;
let browser = null;
try {
  const started = await startServer({ site, media, port: Number(arg('port', 0)) });
  server = started.server;
  const url = started.url;

  if (flag('smoke')) {
    browser = await launch();
    const [w, h] = (arg('shape', '1440x900')).split('x').map(Number);
    const { page, errors } = await newPage(browser, { width: w, height: h });
    const requests = [];
    page.on('response', (r) => requests.push(`${r.status()} ${r.url().replace(url, '')}`));
    await page.goto(`${url}/${arg('query', '')}`);
    await page.waitForFunction(() => window.__home && (window.__home.state === 'live' || window.__home.reason), null, { timeout: 60000 }).catch((e) => console.log('never live:', e.message.split('\n')[0]));
    await page.waitForTimeout(1500);
    console.log(JSON.stringify(await page.evaluate(() => ({ state: window.__home.state, reason: window.__home.reason, t: window.__home.t, file: window.__home.file, renderer: window.__home.renderer, at: document.getElementById('stage').dataset.at, live: document.getElementById('set-live').textContent, marks: [...document.querySelectorAll('.os-marks li')].map((li) => [li.dataset.stop, li.className, li.style.cssText]) }))));
    await page.screenshot({ path: join(out, 'smoke.png') });
    console.log(requests.join('\n'));
    if (errors.length) console.log('errors', errors);
  }
  if (flag('home')) {
    // The home page itself, at 1440 by 900 with the graphics card: the still, the live set at
    // every stop, frames caught in the middle of every move, keys, focus order, frame times.
    const { default: sharp } = await import('sharp');
    const { brotliCompressSync, gzipSync } = await import('node:zlib');
    const report = {};
    const W = 1440, H = 900;
    const BARE = '.slate, .os-marks-nav, .os-low, .skip, .os-meter { visibility: hidden !important; }';
    const state = (page) => page.evaluate(() => ({ state: window.__home.state, reason: window.__home.reason, at: document.getElementById('stage').dataset.at || '', moving: !!(window.__home.set && window.__home.set.moving), path: location.pathname }));
    const live = (page) => page.waitForFunction(() => window.__home && window.__home.state === 'live' && getComputedStyle(document.querySelector('#set-stage canvas')).opacity === '1', null, { timeout: 60000 });
    const arrive = (page, id) => page.waitForFunction((want) => { const s = window.__home.set; return s && !s.moving && s.current.id === want && document.getElementById('stage').dataset.at === want; }, id, { timeout: 12000 });
    const shot = (page, name) => page.screenshot({ path: join(out, name), type: name.endsWith('.jpg') ? 'jpeg' : 'png', ...(name.endsWith('.jpg') ? { quality: 86 } : {}) });

    // --- 1. Still first: hold the model back, look at the page, then let it through.
    browser = await launch();
    const only = arg('only', '');
    if (!only || only === 'shots') {
      const { context, page, errors } = await newPage(browser, { width: W, height: H });
      const got = [];
      page.on('response', (r) => { if (r.url().startsWith(url)) got.push({ path: r.url().replace(url, ''), bytes: Number(r.headers()['content-length']) || 0 }); });
      let release;
      const held = new Promise((r) => { release = r; });
      await page.route('**/*.glb', async (route) => { await held; await route.continue(); });
      await page.goto(`${url}/`);
      await page.waitForFunction(() => { const i = document.querySelector('#set-stage img'); return i.complete && i.naturalWidth > 0; });
      await page.evaluate(() => document.querySelector('#set-stage img').decode());
      await page.waitForFunction(() => window.__home && window.__home.state === 'loading', null, { timeout: 15000 });
      await page.waitForTimeout(400);
      await shot(page, '01-still-1440x900.png');
      const later = (r) => /three\.|ten_bells\.|rolldown-runtime|\.glb$|\/sets\/.*\.json$/.test(r.path);
      const first = got.filter((r) => !later(r));
      report.first_view = { bytes: first.reduce((n, r) => n + r.bytes, 0), files: first.map((r) => `${r.path} ${r.bytes}`) };
      const style = await page.addStyleTag({ content: BARE });
      const stillBare = await page.screenshot({ type: 'png' });
      release();
      await live(page);
      await page.waitForTimeout(150);
      const liveBare = await page.screenshot({ type: 'png' });
      await style.evaluate((el) => el.remove());
      await shot(page, '02-live-stop-0-open.png');
      const [a, b] = await Promise.all([stillBare, liveBare].map((png) => sharp(png).removeAlpha().raw().toBuffer()));
      let sum = 0, big = 0;
      for (let k = 0; k < a.length; k++) { const d = Math.abs(a[k] - b[k]); sum += d; if (d > 24) big++; }
      report.still_vs_first_live_frame = { mean_abs_diff_of_255: +(sum / a.length).toFixed(2), share_of_values_over_24: +(big / a.length).toFixed(4) };
      await sharp({ create: { width: W * 2 + 8, height: H, channels: 3, background: '#f2c14e' } }).composite([{ input: stillBare, left: 0, top: 0 }, { input: liveBare, left: W + 8, top: 0 }]).jpeg({ quality: 88 }).toFile(join(out, '03-still-left-first-live-frame-right.jpg'));
      const after = got.filter(later);
      report.after_the_still = after.map((r) => `${r.path} ${r.bytes}`);
      const viewer = after.find((r) => /three\./.test(r.path));
      if (viewer) {
        const body = readFileSync(join(site, viewer.path));
        report.viewer_script = { file: viewer.path, bytes: body.length, gzip: gzipSync(body).length, brotli: brotliCompressSync(body).length };
      }

      // --- 2. Every stop, reached by clicking its mark; then the mark again goes to the page.
      const stops = await page.evaluate(() => window.__home.set.stops);
      report.stops = [];
      for (const s of stops.slice(1)) {
        await page.locator(`.os-marks li[data-stop="${s.id}"] .os-mark`).click({ timeout: 8000 });
        const during = await state(page);
        await arrive(page, s.id);
        await page.waitForTimeout(120);
        await shot(page, `04-live-stop-${s.index}-${s.id}.png`);
        report.stops.push({ id: s.id, label: s.label, moved_first: during.moving && during.path === '/', ...(await page.evaluate((id) => {
          const li = document.querySelector(`.os-marks li[data-stop="${id}"]`);
          return { mark_reads: li.querySelector('.os-mark').textContent.replace(/\s+/g, ' ').trim(), mark_href: li.querySelector('.os-mark').getAttribute('href'), focus_on_mark: document.activeElement === li.querySelector('.os-mark'), announced: document.getElementById('set-live').textContent, caption: document.getElementById('set-cap').textContent.trim(), marks_shown: [...document.querySelectorAll('.os-marks li')].filter((x) => !x.classList.contains('is-off')).map((x) => x.dataset.stop) };
        }, s.id)) });
        await page.keyboard.press('Escape');
        await arrive(page, stops[0].id);
      }
      report.errors_live = errors.slice();

      // --- 3. Every move, both ways: two frames caught on the way.
      report.moves = [];
      for (const a of stops) {
        const cells = [];
        for (const b of stops) {
          if (a.id === b.id) continue;
          await page.evaluate((id) => window.__home.set.goTo(id, { immediate: true }), a.id);
          await settle(page);
          const t0 = Date.now();
          const seconds = await page.evaluate((id) => { const s = window.__home.set; const p = s.plan(s.current.id, id, 0.5); s.goTo(id); return p.seconds; }, b.id);
          const frames = [];
          for (const share of [0.35, 0.65]) {
            await page.waitForTimeout(Math.max(0, seconds * 1000 * share - (Date.now() - t0)));
            const moving = (await state(page)).moving;
            if (moving) frames.push(await page.screenshot({ type: 'jpeg', quality: 80 }));
          }
          await arrive(page, b.id);
          report.moves.push({ from: a.id, to: b.id, planned_seconds: +seconds.toFixed(2), took_seconds: +((Date.now() - t0) / 1000).toFixed(2), frames_caught: frames.length });
          cells.push({ label: `${a.id} > ${b.id}`, frames });
        }
        const tw = 640, th = 400;
        const parts = [];
        for (let r = 0; r < cells.length; r++) for (let c = 0; c < cells[r].frames.length; c++) parts.push({ input: await sharp(cells[r].frames[c]).resize(tw, th).toBuffer(), left: c * tw, top: r * th });
        cells.forEach((cell, r) => parts.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${tw * 2}" height="34"><rect width="330" height="34" fill="#000"/><text x="10" y="23" fill="#f2c14e" font-family="monospace" font-size="18">${cell.label.replace('>', 'to')}, 35% and 65%</text></svg>`), left: 0, top: r * th }));
        await sharp({ create: { width: tw * 2, height: th * cells.length, channels: 3, background: '#000' } }).composite(parts).jpeg({ quality: 84 }).toFile(join(out, `05-moves-from-${a.index}-${a.id}.jpg`));
      }

      // --- 4. Frame times: five seconds at rest, then five seconds of travel.
      await page.evaluate((id) => window.__home.set.goTo(id, { immediate: true }), stops[0].id);
      const measure = (travel) => page.evaluate(async (go) => {
        const s = window.__home.set;
        let on = go;
        const off = s.on('stop', (x) => { if (on) s.goTo((x.index + 1) % x.count); });
        if (go) s.goTo(1);
        s.frames.reset();
        await new Promise((r) => setTimeout(r, 5000));
        on = false; off();
        return { ...s.frames.read(), draw_call: s.frames.readDraw() };
      }, travel);
      report.frames_1440x900 = { renderer: (await page.evaluate(() => window.__home.renderer)), canvas: await page.evaluate(() => { const c = document.querySelector('#set-stage canvas'); return `${c.width} x ${c.height}`; }), at_rest: await measure(false), moving: await measure(true) };
      report.errors_after_moves = errors.slice();
      await context.close();
    }

    // --- 5. Times, cold, nothing held back (from this machine's disk: no network time in them).
    await browser.close();
    browser = await launch();
    if (!only || only === 'times') {
      const { context, page } = await newPage(browser, { width: W, height: H });
      await page.goto(`${url}/?meter=1`);
      await live(page);
      await page.waitForTimeout(5600);
      report.times_ms = await page.evaluate(() => ({ page_open_to_still: window.__home.t.still, viewer_asked_for_at: window.__home.t.liveStart, page_open_to_first_live_frame: window.__home.t.firstFrame, fetch: window.__home.report.fetchMs, unpack: window.__home.report.parseMs, compile: window.__home.report.compileMs, model_bytes: window.__home.report.downloadBytes }));
      report.meter_reads = await page.evaluate(() => document.querySelector('.os-meter').innerText);
      await shot(page, '06-meter-read-out.png');
      await context.close();
    }

    // --- 6. Keys and focus.
    if (!only || only === 'keys') {
      const { context, page, errors } = await newPage(browser, { width: W, height: H });
      const opens = async (path, act) => { try { await Promise.all([page.waitForURL('**' + path, { timeout: 8000 }), act()]); } catch { /* reported below */ } return new URL(page.url()).pathname === path; };
      await page.goto(`${url}/`);
      await live(page);
      const order = [];
      for (let i = 0; i < 26; i++) {
        await page.keyboard.press('Tab');
        order.push(await page.evaluate(() => { const e = document.activeElement; const inMarks = !!e.closest('.os-marks'); return `${inMarks ? 'mark: ' : e.closest('.slate') ? 'slate: ' : e.closest('#shot-list') ? 'shot list: ' : ''}${(e.getAttribute('aria-label') || e.textContent).replace(/\s+/g, ' ').trim()}`; }));
        if (/shot list: /.test(order[order.length - 1])) break;
      }
      report.focus_order = order;
      const keys = {};
      const press = async (key, want) => { await page.keyboard.press(key); await arrive(page, want).catch(() => {}); return (await state(page)).at; };
      await page.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); }); // keys are ignored once the set has scrolled away
      keys['3 goes to games'] = (await press('3', 'games')) === 'games';
      keys['focus moves to the mark on arrival'] = await page.evaluate(() => document.activeElement === document.querySelector('.os-marks li[data-stop="games"] .os-mark'));
      keys['ArrowRight goes to tools'] = (await press('ArrowRight', 'tools')) === 'tools';
      keys['ArrowLeft goes back to games'] = (await press('ArrowLeft', 'games')) === 'games';
      keys['5 goes to work'] = (await press('5', 'work')) === 'work';
      keys['Escape returns to the door'] = (await press('Escape', 'open')) === 'open';
      keys['ArrowLeft from the door wraps to work'] = (await press('ArrowLeft', 'work')) === 'work';
      keys['ArrowRight from work wraps to the door'] = (await press('ArrowRight', 'open')) === 'open';
      // A second key in the middle of a move: the camera must still end at a stop.
      await page.keyboard.press('1'); await page.waitForTimeout(900); await page.keyboard.press('3');
      await arrive(page, 'games').catch(() => {});
      keys['a new key in mid move still ends at its stop'] = (await state(page)).at === 'games';
      await press('1', 'scenes');
      keys['state before Enter'] = JSON.stringify({ ...(await state(page)), focus: await page.evaluate(() => (document.activeElement.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)) });
      keys['1 then Enter opens /scenes/'] = await opens('/scenes/', () => page.keyboard.press('Enter'));
      await page.goto(`${url}/`);
      await live(page);
      await page.locator('.os-marks li[data-stop="tools"] .os-mark').click();
      await arrive(page, 'tools');
      keys['first click on a mark moves and stays on the page'] = new URL(page.url()).pathname === '/';
      keys['second click on the mark opens /tools/'] = await opens('/tools/', () => page.locator('.os-marks li[data-stop="tools"] .os-mark').click());
      await page.goto(`${url}/`);
      await live(page);
      const t0 = Date.now();
      keys['the arrow beside a mark opens /games/ with no move'] = (await opens('/games/', () => page.locator('.os-marks li[data-stop="games"] .os-mark__skip').click())) && Date.now() - t0 < 1500;
      report.keys = keys;
      report.errors_keys = errors.slice();
      await context.close();
    }
    writeFileSync(join(out, `home-report${only ? '-' + only : ''}.json`), JSON.stringify(report, null, 1));
    console.log(JSON.stringify(report, null, 1));
  }
  if (flag('stills')) {
    // The still behind the live set: the opening stop as the viewer itself draws it, 16:9,
    // at the three widths the page uses. Each file must stay under 200 KB.
    const { default: sharp } = await import('sharp');
    browser = await launch();
    const { page, errors } = await newPage(browser, { width: 1920, height: 1080 });
    await page.goto(`${url}/lab/set/?set=${SET}&size=${SIZE}&bare`);
    await page.waitForFunction(() => window.__lab && window.__lab.report, null, { timeout: 90000 });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#stage canvas')).opacity === '1');
    await page.evaluate(() => window.__lab.handle.goTo(0, { immediate: true }));
    await settle(page);
    const png = await page.screenshot({ type: 'png' });
    writeFileSync(join(out, 'still-source-1920.png'), png);
    const dest = resolve(arg('assets', join(HERE, '..', 'site', 'src', 'assets', 'home')));
    for (const w of [1920, 1280, 640]) {
      let q = 84, buf;
      do { buf = await sharp(png).resize(w).webp({ quality: q, effort: 6 }).toBuffer(); q -= 3; } while (buf.length > 190000 && q > 40);
      writeFileSync(join(dest, `ten-bells-set-${w}.webp`), buf);
      console.log(`ten-bells-set-${w}.webp ${buf.length} bytes, quality ${q + 3}`);
    }
    if (errors.length) console.log('errors', errors);
  }
  if (arg('explore')) {
    const views = JSON.parse(readFileSync(arg('explore'), 'utf8'));
    browser = await launch();
    const [w, h] = (arg('shape', '1600x900')).split('x').map(Number);
    const { page, errors } = await newPage(browser, { width: w, height: h });
    await page.goto(`${url}/lab/set/?set=${SET}&size=${SIZE}&bare${flag('sweep') ? '' : '&stops=sidecar'}`);
    await page.waitForFunction(() => window.__lab && window.__lab.report, null, { timeout: 90000 });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#stage canvas')).opacity === '1');
    for (const v of views) {
      await page.evaluate((view) => window.__lab.look(view), v);
      await settle(page);
      await page.screenshot({ path: join(out, `${v.name}.jpg`), type: 'jpeg', quality: 80 });
      if (v.probe) {
        // What is under these points of the picture (shares of its width and height)?
        const hits = await page.evaluate((pts) => {
          const { THREE, handle, fromThree } = window.__lab;
          const ray = new THREE.Raycaster();
          return pts.map(([x, y]) => {
            ray.setFromCamera(new THREE.Vector2(x * 2 - 1, -(y * 2 - 1)), handle.camera);
            const hit = ray.intersectObject(handle.set.root, true)[0];
            return hit ? { at: [x, y], point: fromThree(hit.point), m: +hit.distance.toFixed(2), on: hit.object.name } : { at: [x, y], point: null };
          });
        }, v.probe);
        console.log(v.name, JSON.stringify(hits));
      }
    }
    if (flag('sweep')) {
      const sweep = await page.evaluate(() => { const lab = window.__lab; for (const s of lab.handle.stops) lab.handle.goTo(s.id, { immediate: true }); return lab.sweep(); });
      writeFileSync(join(out, 'sweep.json'), JSON.stringify(sweep, null, 1));
      for (const m of sweep.moves) console.log(`${m.ok ? 'ok  ' : 'FAIL'} ${m.from} > ${m.to} via ${m.via.join(', ')}: ${m.metres} m in ${m.seconds} s, nearest surface ${m.nearest_m} m at ${JSON.stringify(m.nearest_at)}, tallest thing underfoot ${m.under_m} m at ${JSON.stringify(m.under_at)}`);
      console.log(`${sweep.moves.filter((m) => m.ok).length} of ${sweep.moves.length} moves clear (eye ${sweep.radius} m, body ${sweep.body} m, knee ${sweep.knee} m)`);
    }
    if (flag('plan')) {
      // A floor plan of obstacles, 10 cm cells: black is clear floor, grey is furniture, white is a wall or post.
      const min = [-6, -5.5], max = [6, 5.5], step = 0.1;
      const rows = await page.evaluate((o) => window.__lab.plan(o), { min, max, step });
      writeFileSync(join(out, 'plan.json'), JSON.stringify({ min, max, step, rows }));
      const { default: sharp } = await import('sharp');
      const w = rows[0].length, h = rows.length, k = 8;
      const px = Buffer.alloc(w * h * 3);
      rows.forEach((row, j) => row.forEach((top, i) => { const v = top >= 2.5 ? 255 : top > 0.25 ? 60 + Math.min(120, Math.round(top * 100)) : 0; px[(j * w + i) * 3] = v; px[(j * w + i) * 3 + 1] = v; px[(j * w + i) * 3 + 2] = top > 0.25 && top < 2.5 ? 40 : v; }));
      let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w * k}" height="${h * k}">`;
      for (let x = Math.ceil(min[0]); x <= max[0]; x++) svg += `<line x1="${(x - min[0]) / step * k + k / 2}" y1="0" x2="${(x - min[0]) / step * k + k / 2}" y2="${h * k}" stroke="#f2c14e" stroke-opacity="0.45"/><text x="${(x - min[0]) / step * k + k / 2 + 3}" y="12" fill="#f2c14e" font-size="12">${x}</text>`;
      for (let y = Math.ceil(min[1]); y <= max[1]; y++) svg += `<line y1="${(max[1] - y) / step * k + k / 2}" x1="0" y2="${(max[1] - y) / step * k + k / 2}" x2="${w * k}" stroke="#f2c14e" stroke-opacity="0.45"/><text y="${(max[1] - y) / step * k + k / 2 - 3}" x="3" fill="#f2c14e" font-size="12">${y}</text>`;
      svg += '</svg>';
      await sharp(px, { raw: { width: w, height: h, channels: 3 } }).resize(w * k, h * k, { kernel: 'nearest' }).composite([{ input: Buffer.from(svg) }]).png().toFile(join(out, 'plan.png'));
      console.log('plan', w, 'x', h);
    }
    if (errors.length) console.log('errors', errors);
  }
} catch (e) {
  console.error('FAILED', String(e && e.stack || e));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server?.close();
  clearTimeout(killer);
}
