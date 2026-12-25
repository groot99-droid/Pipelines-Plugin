// Evidence for the home-page set: screenshots and measurements of packed sets,
// taken from the built lab page in a test browser.
//
//   node shoot-set.mjs --out <folder> [--sets galleries:2048,galleries:1024,galleries:orig]
//                      [--stops 0,1,2,3] [--map] [--collision] [--compare] [--rail] [--embed] [--stills]
//                      [--software] [--sync] [--scale 2] [--no-measure] [--no-shots] [--limit 900]
//
// Build the site first (npm run build in web/site). The media folder comes from
// --media or HUB_MEDIA_LOCAL. Screenshots are 1440 by 900 and are named
// <set>-<size>-<stop>.png; the numbers go to results.json in the same folder.
//
// The browser is asked for the real graphics card (ANGLE on Direct3D 11). The
// renderer it actually got is printed and saved, because a frame time means
// nothing without it. --software forces the software renderer for comparison.
// --sync makes the page wait for the graphics card after every frame, so the "draw"
// time is the whole cost of a frame and shows how much room is left under 16.7 ms.
// --scale 2 draws at twice the pixel density (2880 by 1800), as a high-density laptop screen would.
// --compare takes no pictures: it sets each packed picture beside the unpacked one.
// --rail checks the rail camera: keys, the looped route, the reduced-motion cut, and
// a sheet of frames caught in the middle of every move. --stills also writes each
// stop's picture as a WebP into the media folder, to serve as the still behind the canvas.
// --embed --throttle 20 instead loads the embed page once over a line held to 20 Mbit/s
// (40 ms delay) and reports the time from opening the page to the live set.
// --embed opens the embed page at three window shapes: what the first view weighs, a
// picture of the still, a picture of the live set, and how far the two differ.
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve-media.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const flag = (name) => process.argv.includes('--' + name);

const out = arg('out', process.env.HUB_SHOW_DIR || '');
const media = arg('media', process.env.HUB_MEDIA_LOCAL || '');
const site = arg('site', join(HERE, '..', 'site', 'dist'));
if (!out || !media) { console.error('Give --out <folder> and the media folder (--media or HUB_MEDIA_LOCAL).'); process.exit(2); }
if (!existsSync(join(site, 'lab', 'set', 'index.html'))) { console.error('Build the site first: npm run build in web/site.'); process.exit(2); }
mkdirSync(resolve(out), { recursive: true });

const sets = (arg('sets', 'galleries:2048,galleries:1024,galleries:orig,ten_bells:2048,ten_bells:1024,ten_bells:orig,millers_court:2048,millers_court:orig'))
  .split(',').map((s) => s.trim().split(':')).filter((p) => p.length === 2);
const stops = arg('stops', '0,1,2,3').split(',').map(Number);
const tag = arg('tag', ''); // added to file names, for a second pass

// A hung browser must not hold the run for ever: after --limit seconds (default 900) the process exits with code 3.
const LIMIT_S = Number(arg('limit', 900));
setTimeout(() => { console.error(`HARD LIMIT: ${LIMIT_S} s passed, giving up.`); process.exit(3); }, LIMIT_S * 1000).unref();
const NAV_MS = 60000;

const { server, url } = await startServer({ site, media, port: Number(arg('port', 0)) });
const launch = () => chromium.launch({
  headless: true,
  args: [
    ...(flag('software') ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']),
  ],
});
let browser = await launch();

const resultsFile = join(resolve(out), 'results.json');
const results = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : {};
const save = () => writeFileSync(resultsFile, JSON.stringify(results, null, 1));

async function open(query) {
  // A new browser and a new context each time: nothing cached, so the first-frame
  // time is a cold load (from this machine's disk: no network time is in it).
  await browser.close();
  browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(arg('scale', 1)) });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(NAV_MS);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('requestfailed', (r) => errors.push('request failed: ' + r.url().replace(url, '')));
  const outside = [];
  page.on('request', (r) => { if (!r.url().startsWith(url) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) outside.push(r.url()); });
  await page.goto(`${url}/lab/set/?${query}`);
  return { context, page, errors, outside };
}
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));

try {
  if (flag('compare')) {
    // Packed beside unpacked, stop by stop: a full side-by-side, a 3x detail of the
    // middle of the frame, and how far the pixels differ (0 to 255, and PSNR in dB).
    const { default: sharp } = await import('sharp');
    const dir = resolve(out);
    for (const [name, size] of sets) {
      if (size === 'orig') continue;
      const packedShots = results[`${name}:${size}`]?.shots || [];
      const origShots = results[`${name}:orig`]?.shots || [];
      const rows = [];
      for (let i = 0; i < packedShots.length; i++) {
        const a = join(dir, origShots[i] || ''), b = join(dir, packedShots[i]);
        if (!origShots[i] || !existsSync(a) || !existsSync(b)) continue;
        const [ra, rb] = await Promise.all([a, b].map((f) => sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
        let sum = 0, sq = 0, big = 0;
        for (let k = 0; k < ra.data.length; k++) { const d = Math.abs(ra.data[k] - rb.data[k]); sum += d; sq += d * d; if (d > 24) big++; }
        const n = ra.data.length;
        const stop = packedShots[i].replace(/\.png$/, '').split('-').slice(2).join('-');
        const row = { stop, mean_abs_diff: +(sum / n).toFixed(2), psnr_db: +(10 * Math.log10((255 * 255) / (sq / n))).toFixed(1), share_over_24: +(big / n).toFixed(4) };
        rows.push(row);
        const { width: w, height: h } = ra.info;
        await sharp({ create: { width: w * 2 + 8, height: h, channels: 3, background: '#f2c14e' } })
          .composite([{ input: a, left: 0, top: 0 }, { input: b, left: w + 8, top: 0 }]).jpeg({ quality: 88 }).toFile(join(dir, `compare-${name}-orig-vs-${size}-${stop}.jpg`));
        const cw = 400, ch = 300, crop = { left: Math.round((w - cw) / 2), top: Math.round((h - ch) / 2), width: cw, height: ch };
        const [da, db] = await Promise.all([a, b].map((f) => sharp(f).extract(crop).resize(cw * 3, ch * 3, { kernel: 'nearest' }).png().toBuffer()));
        await sharp({ create: { width: cw * 6 + 8, height: ch * 3, channels: 3, background: '#f2c14e' } })
          .composite([{ input: da, left: 0, top: 0 }, { input: db, left: cw * 3 + 8, top: 0 }]).jpeg({ quality: 90 }).toFile(join(dir, `detail-${name}-orig-vs-${size}-${stop}.jpg`));
      }
      results[`compare ${name}: orig vs ${size}`] = rows;
      console.log(`compare ${name}: orig vs ${size}`, JSON.stringify(rows));
    }
  } else if (flag('embed')) {
    const { default: sharp } = await import('sharp');
    for (const [name, size] of arg('throttle') ? sets : []) {
      const mbit = Number(arg('throttle'));
      await browser.close();
      browser = await launch();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: (mbit * 1e6) / 8, uploadThroughput: (mbit * 1e6) / 16 });
      await page.goto(`${url}/lab/set/embed/?set=${name}&size=${size}`);
      await page.waitForFunction(() => window.__embed.state !== 'still', null, { timeout: 180000 });
      const r = await page.evaluate(() => ({
        state: window.__embed.state,
        still_shown_ms: Math.round((performance.getEntriesByType('resource').find((e) => /still-1\.webp$/.test(e.name)) || {}).responseEnd || 0),
        page_open_to_live_ms: Math.round(window.__embed.liveAt || 0),
        viewer_first_frame_ms: window.__embed.report && window.__embed.report.firstFrameMs,
        model_fetch_ms: window.__embed.report && window.__embed.report.fetchMs,
      }));
      results[`embed ${name}:${size} at ${mbit} Mbit/s`] = r;
      console.log(`embed ${name}:${size} at ${mbit} Mbit/s`, JSON.stringify(r));
      await context.close();
    }
    for (const [name, size] of arg('throttle') ? [] : sets) {
      for (const [w, h] of [[1440, 900], [1920, 800], [390, 844]]) {
        const key = `embed ${name}:${size} ${w}x${h}${flag('software') ? ' software' : ''}${arg('probe') ? ' probe=' + arg('probe') : ''}`;
        await browser.close();
        browser = await launch();
        const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e.message)));
        const requests = [];
        page.on('response', async (r) => { const len = Number(r.headers()['content-length']) || 0; requests.push({ path: r.url().replace(url, ''), bytes: len, at: Date.now() }); });
        // Hold the viewer script back until the still has been photographed.
        let release;
        const held = new Promise((r) => { release = r; });
        await page.route('**/_astro/three.*.js', async (route) => { await held; await route.continue(); });
        const t0 = Date.now();
        await page.goto(`${url}/lab/set/embed/?set=${name}&size=${size}${arg('probe') ? '&probe=' + arg('probe') : ''}`);
        await page.waitForFunction(() => { const i = document.getElementById('still'); return i.complete && i.naturalWidth > 0; });
        await page.evaluate(() => document.getElementById('still').decode());
        await settle(page);
        const stillMs = Date.now() - t0;
        const firstView = requests.filter((r) => !/three\.|\.glb$|-\w+\.json$/.test(r.path));
        const stillPng = await page.screenshot({ type: 'png' });
        writeFileSync(join(resolve(out), `embed-${name}-${w}x${h}${flag('software') ? '-software' : ''}${arg('probe') ? '-' + arg('probe') : ''}-1-still.png`), stillPng);
        const tLive = Date.now();
        release();
        await page.waitForFunction(() => window.__embed.state !== 'still', null, { timeout: 120000 });
        await page.waitForTimeout(arg('probe') ? 9000 : 1500); // the first second of frames decides whether the set stays
        await page.waitForFunction(() => { const c = document.querySelector('#stage canvas'); return !c || getComputedStyle(c).opacity === '1'; }, null, { timeout: 10000 }).catch(() => {});
        const livePng = await page.screenshot({ type: 'png' });
        writeFileSync(join(resolve(out), `embed-${name}-${w}x${h}${flag('software') ? '-software' : ''}${arg('probe') ? '-' + arg('probe') : ''}-2-live.png`), livePng);
        // Compare the upper half only: the slate and the stop buttons change below.
        const half = { left: 0, top: 0, width: w, height: Math.round(h * 0.55) };
        const [a, b] = await Promise.all([stillPng, livePng].map((png) => sharp(png).removeAlpha().extract(half).raw().toBuffer()));
        let sum = 0;
        for (let k = 0; k < a.length; k++) sum += Math.abs(a[k] - b[k]);
        const state = await page.evaluate(() => ({ state: window.__embed.state, canvas_opacity: document.querySelector('#stage canvas') ? getComputedStyle(document.querySelector('#stage canvas')).opacity : 'no canvas', viewer_script_requested: performance.getEntriesByType('resource').some((r) => /_astro\/three\./.test(r.name)), glb_requested: performance.getEntriesByType('resource').some((r) => r.name.endsWith('.glb')), report: window.__embed.report && { firstFrameMs: window.__embed.report.firstFrameMs, renderer: window.__embed.report.renderer } }));
        results[key] = {
          still_shown_ms: stillMs,
          first_view_bytes: firstView.reduce((n, r) => n + r.bytes, 0),
          first_view_files: firstView.map((r) => `${r.path} ${r.bytes}`),
          later_bytes: requests.filter((r) => !firstView.includes(r)).reduce((n, r) => n + r.bytes, 0),
          live_after_release_ms: Date.now() - tLive,
          still_vs_live_mean_abs_diff: +(sum / a.length).toFixed(2),
          ...state, errors,
        };
        console.log(key, JSON.stringify({ ...results[key], first_view_files: undefined }));
        await context.close();
      }
    }
  } else if (flag('rail')) {
    const { default: sharp } = await import('sharp');
    for (const [name, size] of sets) {
      const key = `rail ${name}:${size}`;
      const { context, page, errors } = await open(`set=${name}&size=${size}&bare`);
      await page.evaluate(() => window.__lab.ready);
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#stage canvas')).opacity === '1');
      const stopsList = await page.evaluate(() => window.__lab.handle.stops);
      await page.evaluate(() => { window.__events = []; const h = window.__lab.handle; h.on('stop', (s) => window.__events.push(['stop', s.id, Math.round(performance.now())])); h.on('move', (s) => window.__events.push(['move', s.id, Math.round(performance.now())])); });
      const arrive = (id) => page.waitForFunction((want) => !window.__lab.handle.moving && window.__lab.handle.current.id === want, id, { timeout: 15000 });
      const where = () => page.evaluate(() => ({ id: window.__lab.handle.current.id, moving: window.__lab.handle.moving, at: window.__lab.fromThree(window.__lab.handle.camera.position) }));
      const checks = {};
      // Every leg of the route, forwards, with three frames caught on the way.
      const thumbs = [];
      const legs = [];
      for (let i = 0; i < stopsList.length; i++) {
        const next = stopsList[(i + 1) % stopsList.length];
        const t0 = Date.now();
        await page.keyboard.press('ArrowRight');
        const during = await where();
        const row = [];
        let seconds = 0;
        for (let k = 0; k < 3; k++) {
          await page.waitForTimeout(650);
          if ((await where()).moving) row.push(await page.screenshot({ type: 'png' }));
        }
        await arrive(next.id).catch(() => {});
        seconds = (Date.now() - t0) / 1000;
        const end = await where();
        legs.push({ to: next.id, started_moving: during.moving, arrived: end.id === next.id && !end.moving, seconds: +seconds.toFixed(1), frames_caught: row.length });
        thumbs.push(row);
      }
      checks.arrow_right_walks_the_whole_loop = legs.every((l) => l.arrived);
      checks.last_stop_wraps_to_first = legs[legs.length - 1].arrived && legs[legs.length - 1].to === stopsList[0].id;
      // A number key jumps; the left arrow goes back.
      if (stopsList.length >= 3) {
        await page.keyboard.press('3'); await arrive(stopsList[2].id).catch(() => {});
        checks.number_key_3 = (await where()).id === stopsList[2].id;
        await page.keyboard.press('ArrowLeft'); await arrive(stopsList[1].id).catch(() => {});
        checks.arrow_left = (await where()).id === stopsList[1].id;
        // A second key in the middle of a move: the camera must still end at a stop.
        await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500); await page.keyboard.press('ArrowLeft');
        await arrive(stopsList[1].id).catch(() => {});
        checks.turn_back_mid_move = (await where()).id === stopsList[1].id;
      }
      const events = await page.evaluate(() => window.__events);
      checks.stop_events = events.filter((e) => e[0] === 'stop').length;
      checks.move_events = events.filter((e) => e[0] === 'move').length;
      // The sheet of mid-move frames.
      const tw = 480, th = 300, cols = 3;
      const cells = [];
      thumbs.forEach((row, r) => row.forEach((png, c) => cells.push({ png, left: c * tw, top: r * th })));
      if (cells.length) {
        const small = await Promise.all(cells.map(async (c) => ({ input: await sharp(c.png).resize(tw, th).toBuffer(), left: c.left, top: c.top })));
        await sharp({ create: { width: tw * cols, height: th * thumbs.length, channels: 3, background: '#000' } }).composite(small).jpeg({ quality: 85 }).toFile(join(resolve(out), `rail-${name}-${size}-moves.jpg`));
      }
      await context.close();
      // Reduced motion: a move is a cut.
      const r = await open(`set=${name}&size=${size}&bare&reduce`);
      await r.page.evaluate(() => window.__lab.ready);
      const before = await r.page.evaluate(() => window.__lab.fromThree(window.__lab.handle.camera.position));
      await r.page.keyboard.press('ArrowRight');
      await settle(r.page);
      const after = await r.page.evaluate(() => ({ id: window.__lab.handle.current.id, moving: window.__lab.handle.moving, at: window.__lab.fromThree(window.__lab.handle.camera.position), fade: getComputedStyle(document.querySelector('#stage canvas')).transitionDuration }));
      checks.reduced_motion_cuts = !after.moving && after.id === stopsList[1 % stopsList.length].id && JSON.stringify(after.at) !== JSON.stringify(before);
      checks.reduced_motion_fade = after.fade;
      await r.context.close();
      results[key] = { stops: stopsList.map((s) => s.id), legs, checks, errors: [...errors, ...r.errors] };
      console.log(key, JSON.stringify(checks));
      for (const l of legs) console.log('  ', JSON.stringify(l));
      if (errors.length || r.errors.length) console.log('  errors:', errors, r.errors);
    }
  } else if (flag('map')) {
    for (const [name, size] of sets) {
      const { context, page, errors } = await open(`set=${name}&size=${size}&mode=map&cut=${arg('cut', '2.2')}`);
      await page.waitForFunction(() => window.__lab && window.__lab.nodes, null, { timeout: 120000 });
      await page.screenshot({ path: join(resolve(out), `map-${name}-${size}${tag}.png`) });
      const info = await page.evaluate(() => ({ nodes: window.__lab.nodes, bounds: window.__lab.bounds }));
      results[`map ${name}:${size}`] = info;
      console.log(`map ${name}:${size}`, JSON.stringify(info.bounds), errors.length ? errors : '');
      await context.close();
    }
  } else if (flag('collision')) {
    // Walk straight at a wall from the first camera position, with each way of
    // colliding, and see where the visitor ends up.
    for (const [name, size] of sets) {
      for (const collide of ['local', 'world']) {
        const key = `collision ${name}:${size} ${collide}`;
        const { context, page, errors } = await open(`set=${name}&size=${size}&mode=walk&collide=${collide}&view=${arg('view', '0')}`);
        try {
          await page.waitForFunction(() => window.__lab && window.__lab.walk, null, { timeout: 120000 });
          const r = await page.evaluate(async (yawArg) => {
            const lab = window.__lab;
            const w = lab.walk;
            const cam = lab.handle.camera;
            const pos = () => lab.fromThree(cam.position);
            const frames = (n) => new Promise((done) => { let i = 0; const f = () => (++i >= n ? done(null) : requestAnimationFrame(f)); requestAnimationFrame(f); });
            lab.force = true; // run the walk without capturing the mouse
            await frames(30); // settle onto the floor
            const start = pos();
            const tests = [];
            for (const yaw of yawArg) {
              w.spawn(Number(new URLSearchParams(location.search).get('view')) || 0);
              w.look(yaw);
              await frames(20);
              const from = pos();
              const ahead = w.probeAhead();
              w.keys.add('KeyW');
              const t0 = performance.now();
              let frozen = 0, last = pos();
              while (performance.now() - t0 < 12000 && frozen < 45) {
                await frames(1);
                const p = pos();
                frozen = Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.002 ? frozen + 1 : 0;
                last = p;
              }
              w.keys.delete('KeyW');
              const to = pos();
              const left = w.probeAhead();
              tests.push({
                yaw, from, to,
                wall_ahead_m: ahead ? +ahead.distance.toFixed(3) : null,
                walked_m: +Math.hypot(to[0] - from[0], to[1] - from[1]).toFixed(3),
                gap_left_m: left ? +left.distance.toFixed(3) : null,
                height_change_m: +(to[2] - from[2]).toFixed(3),
                seconds: +((performance.now() - t0) / 1000).toFixed(1),
              });
            }
            return { start, collider: { triangles: Math.round(w.collider.triangles), buildMs: w.collider.buildMs }, tests };
          }, (arg('yaws', '0,1.5708,3.1416,-1.5708')).split(',').map(Number));
          results[key] = r;
          console.log(key, JSON.stringify(r));
        } catch (e) {
          results[key] = { failed: String(e.message).split('\n')[0], errors };
          console.log(key, 'FAILED', String(e.message).split('\n')[0], errors);
        }
        await page.screenshot({ path: join(resolve(out), `collision-${name}-${size}-${collide}.png`) });
        await context.close();
      }
    }
  } else {
    for (const [name, size] of sets) {
      const key = `${name}:${size}${flag('software') ? ' software' : ''}${flag('sync') ? ' sync' : ''}${arg('scale') ? ' x' + arg('scale') : ''}${arg('ratio') ? ' ratio' + arg('ratio') : ''}${arg('aniso') ? ' aniso' + arg('aniso') : ''}`;
      const { context, page, errors, outside } = await open(`set=${name}&size=${size}&view=${stops[0]}&bare${arg('route') === 'sidecar' ? '&stops=sidecar' : ''}${flag('sync') ? '&sync' : ''}${arg('aniso') ? '&aniso=' + arg('aniso') : ''}${arg('ratio') ? '&ratio=' + arg('ratio') : ''}`);
      try {
        // The still must be what shows until the first frame is drawn.
        const stillFirst = await page.evaluate(() => getComputedStyle(document.querySelector('#stage canvas') || document.body).opacity);
        const report = await page.evaluate(() => window.__lab.ready);
        if (!report) throw new Error('the set did not load');
        await page.waitForFunction(() => getComputedStyle(document.querySelector('#stage canvas')).opacity === '1', null, { timeout: 10000 });
        const names = await page.evaluate(() => window.__lab.handle.stops);
        const shots = [];
        for (const i of flag('no-shots') ? [] : stops) {
          if (i >= names.length) continue;
          await page.evaluate((n) => window.__lab.handle.goTo(n, { immediate: true }), i);
          await settle(page);
          const file = `${name}-${size}${arg('aniso') ? 'aniso' + arg('aniso') : ''}-${i + 1}-${names[i].id}${tag}.png`.replace(/[^A-Za-z0-9._-]/g, '_');
          await page.screenshot({ path: join(resolve(out), file) });
          shots.push(file);
          if (flag('stills')) {
            const { default: sharp } = await import('sharp');
            await sharp(join(resolve(out), file)).webp({ quality: 80 }).toFile(join(resolve(media), 'sets', name, `${name}-still-${i + 1}.webp`));
          }
        }
        let still = null, moving = null;
        if (!flag('no-measure')) {
          await page.evaluate(() => window.__lab.handle.goTo(0, { immediate: true }));
          still = await page.evaluate(() => window.__lab.measure(5));
          // Five seconds of travel along the rail, stop to stop.
          moving = await page.evaluate(async () => {
            const h = window.__lab.handle;
            let on = true;
            const off = h.on('stop', () => { if (on) h.next(); });
            h.next();
            const m = await window.__lab.measure(5);
            on = false; off();
            return m;
          });
        }
        const { info, ...numbers } = report;
        results[key] = { ...numbers, canvas_hidden_before_first_frame: stillFirst === '0', packed: info.packed, frames_still: still, frames_moving: moving, shots, errors, requests_to_other_hosts: outside };
        console.log(`${key}: ${numbers.renderer}`);
        console.log(`  download ${(numbers.downloadBytes / 1e6).toFixed(2)} MB, ${numbers.triangles} triangles, ${numbers.textures} textures (largest ${numbers.largestTexture}), texture memory ${(numbers.textureBytes / 1e6).toFixed(0)} MB`);
        console.log(`  first frame ${numbers.firstFrameMs} ms (fetch ${numbers.fetchMs}, unpack ${numbers.parseMs}, compile ${numbers.compileMs})`);
        if (still) console.log(`  still:  average ${still.averageMs} ms, worst ${still.worstMs} ms, ${still.frames} frames in ${still.spanMs} ms; draw ${still.draw.averageMs} ms, worst ${still.draw.worstMs} ms`);
        if (moving) console.log(`  moving: average ${moving.averageMs} ms, worst ${moving.worstMs} ms, ${moving.frames} frames in ${moving.spanMs} ms; draw ${moving.draw.averageMs} ms, worst ${moving.draw.worstMs} ms`);
        if (errors.length) console.log('  errors:', errors);
        if (outside.length) console.log('  REQUESTS TO OTHER HOSTS:', outside);
      } catch (e) {
        results[key] = { failed: String(e.message).split('\n')[0], errors };
        console.log(key, 'FAILED', String(e.message).split('\n')[0], errors);
      }
      await context.close();
      save();
    }
  }
} finally {
  save();
  await browser.close();
  server.close();
}
