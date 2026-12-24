// Tries the "Save the Blender file" button in Chromium, on real built pages, against made-up pieces from a server on
// this machine. Nothing is asked of GitHub: every other host is blocked. Build the site first. Run by hand:
//
//   node --test web/scripts/tests/blend-save-check.mjs
//
// The piece server answers as the real host does: Access-Control-Allow-Origin: * on a plain GET, 403 to OPTIONS.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';
import { DATA, WEB, readJson } from '../lib/common.mjs';
import { noCover } from '../lib/no-cover.mjs';

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const blends = readJson(join(DATA, 'blends.snapshot.json')).scenes;
const scenes = readJson(join(DATA, 'scenes.json')).scenes;
const pathOf = (b) => { const s = scenes.find((x) => x.id === b.id); return `/scenes/${s.project}/${s.slug}/`; };
const ONE = blends.find((b) => b.urls.length === 1 && b.complete);
const THREE = blends.find((b) => b.urls.length === 3 && b.bytes <= 300 * 1048576);
const BIG = blends.find((b) => b.urls.length === 4 && b.bytes > 300 * 1048576);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

let site, pieces, browser, siteAt, piecesAt;
/** The pieces served now: a Buffer, { status, open }, { slow: Buffer } or { zeros: n }. And what was asked for. */
let served = [], asked = [], cut = 0;
/** What the page says about them: { scene, sizes, sha256 }. */
let shown = null;

const listen = (server) => new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)));

before(async () => {
  pieces = createServer((req, res) => {
    asked.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.method === 'OPTIONS') { res.writeHead(403).end(); return; }
    const p = served[Number(req.url.match(/part(\d+)$/)?.[1] ?? 0)];
    const open = { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' };
    if (p?.status) { res.writeHead(p.status, p.open === false ? {} : open).end('no'); return; }
    if (p?.zeros) {
      res.writeHead(200, { ...open, 'content-length': p.zeros });
      const lump = Buffer.alloc(1048576);
      let left = p.zeros;
      const more = () => { while (left > 0) { const n = Math.min(left, lump.length); left -= n; if (!res.write(lump.subarray(0, n))) { res.once('drain', more); return; } } res.end(); };
      more();
      return;
    }
    if (p?.slow) {
      res.writeHead(200, { ...open, 'content-length': p.slow.length });
      let at = 0;
      const timer = setInterval(() => { res.write(p.slow.subarray(at, at + 1000)); at += 1000; if (at >= p.slow.length) { clearInterval(timer); res.end(); } }, 20);
      res.on('close', () => { clearInterval(timer); if (at < p.slow.length) cut++; });
      return;
    }
    res.writeHead(200, { ...open, 'content-length': p.length }).end(p);
  });
  piecesAt = `http://127.0.0.1:${await listen(pieces)}`;
  // The built page, with its own addresses, sizes and sha256 put to the made-up ones.
  site = createServer((req, res) => {
    let file = join(DIST, new URL(req.url, 'http://x').pathname);
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) { res.writeHead(404).end(); return; }
    let body = readFileSync(file);
    if (shown && extname(file) === '.html') {
      let html = body.toString('utf8');
      shown.scene.urls.forEach((u, i) => { html = html.replaceAll(`"${u}"`, `"${piecesAt}/x/refined.blend.part00${i}"`); });
      html = html.replace(/data-sizes="[^"]*"/, `data-sizes="${shown.sizes.join(' ')}"`).replace(/data-sha="[^"]*"/, `data-sha="${shown.sha256}"`);
      body = Buffer.from(html);
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  });
  siteAt = `http://localhost:${await listen(site)}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); site?.closeAllConnections(); pieces?.closeAllConnections(); site?.close(); pieces?.close(); });

// The stand-in for the save dialog: a real file in the browser's private file system, with real streams.
const picker = (how) => {
  window.showSaveFilePicker = async (o) => {
    window.__asked = o;
    if (how === 'cancel') throw new DOMException('The user aborted a request.', 'AbortError');
    if (how === 'discard') {
      window.__bytes = 0;
      return { name: o.suggestedName, getFile: async () => new Blob([]), remove: async () => {}, createWritable: async () => ({ write: async (c) => { window.__bytes += c.length; }, close: async () => { window.__closed = true; }, abort: async () => {} }) };
    }
    const dir = await navigator.storage.getDirectory();
    const file = await dir.getFileHandle(o.suggestedName, { create: true });
    if (how === 'full') { const w = await file.createWritable(); await w.write('older work'); await w.close(); }
    if (how === 'refused-later') {
      window.__times = (window.__times ?? 0) + 1;
      if (window.__times > 1) file.createWritable = async () => { throw new DOMException('not allowed', 'NotAllowedError'); };
    }
    return file;
  };
};
/** What lies in the private file system under a name: its size and sha256, or null. */
const onDisk = (page, name) => page.evaluate(async (n) => {
  const dir = await navigator.storage.getDirectory();
  const f = await dir.getFileHandle(n).then((h) => h.getFile(), () => null);
  if (!f) return null;
  const d = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
  return { size: f.size, sha: [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('') };
}, name);

async function open(t, scene, parts, { how = null, sizes = parts.map((p) => (p.slow ?? p).length), sum = null, scripts = true } = {}) {
  served = parts; asked = []; cut = 0;
  shown = { scene, sizes, sha256: sum ?? sha(Buffer.concat(parts.map((p) => p.slow ?? (Buffer.isBuffer(p) ? p : Buffer.alloc(0))))) };
  const context = await browser.newContext({ javaScriptEnabled: scripts, acceptDownloads: true });
  t.after(() => context.close());
  const outside = [], errors = [];
  await context.route((u) => !['localhost', '127.0.0.1'].includes(u.hostname), (r) => { outside.push(r.request().url()); return r.abort(); });
  await noCover(context);
  if (how) await context.addInitScript(picker, how);
  else await context.addInitScript(() => { delete window.showSaveFilePicker; delete Window.prototype.showSaveFilePicker; });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(siteAt + pathOf(scene), { waitUntil: 'load' });
  t.after(() => { assert.deepEqual(errors, []); assert.deepEqual(outside, [], 'no other host was asked'); });
  const box = page.locator('.sc-blend');
  return { page, box, save: box.locator('[data-save]'), cancel: box.locator('[data-cancel]'), say: box.locator('[data-say]'), said: (re) => page.waitForFunction(([s]) => new RegExp(s).test(document.querySelector('[data-say]').textContent), [re.source], { timeout: 20000 }).then(() => box.locator('[data-say]').textContent()) };
}
const PARTS = [randomBytes(700001), randomBytes(1), randomBytes(300017)];
const WHOLE = sha(Buffer.concat(PARTS));
const order = () => asked.map((a) => a.url.slice(-1)).join('');

test('straight to disk: three pieces, byte for byte, by keyboard, with plain requests', async (t) => {
  const p = await open(t, THREE, PARTS, { how: 'file' });
  await p.page.waitForTimeout(300);
  assert.equal(asked.length, 0, 'nothing is asked for when the page loads');
  assert.equal(await p.box.locator('details').evaluate((d) => d.open), false);
  await p.save.focus();
  await p.page.keyboard.press('Enter');
  const text = await p.said(/^Saved as/);
  assert.equal(text, `Saved as ${THREE.name}. The size is right. Checked: the file matches its sha256.`);
  assert.deepEqual(await onDisk(p.page, THREE.name), { size: 1000019, sha: WHOLE });
  assert.equal(order(), '012');
  for (const a of asked) {
    assert.equal(a.method, 'GET');
    for (const h of ['cookie', 'authorization', 'range', 'x-requested-with', 'content-type']) assert.equal(a.headers[h], undefined, h);
  }
  assert.equal(await p.page.evaluate(() => document.activeElement.textContent), 'Save the Blender file');
  assert.equal(await p.cancel.isVisible(), false);
  assert.equal((await p.page.evaluate(() => window.__asked)).suggestedName, THREE.name);
});

test('through the browser, with no save dialog: the same bytes, under the right name', async (t) => {
  const p = await open(t, THREE, PARTS);
  const [download] = await Promise.all([p.page.waitForEvent('download'), p.save.click()]);
  assert.equal(download.suggestedFilename(), THREE.name);
  assert.equal(sha(readFileSync(await download.path())), WHOLE);
  assert.match(await p.said(/^Handed/), /Checked: the file matches/);
  const q = await open(t, ONE, [PARTS[0]]);
  const [single] = await Promise.all([q.page.waitForEvent('download'), q.save.click()]);
  assert.equal(single.suggestedFilename(), ONE.name);
  assert.equal(sha(readFileSync(await single.path())), sha(PARTS[0]));
});

test('429 on piece two: the message, no file left, no word of saving, piece three not asked for', async (t) => {
  const sizes = PARTS.map((x) => x.length);
  for (const how of ['file', null]) {
    const p = await open(t, THREE, [PARTS[0], { status: 429 }, PARTS[2]], { how, sizes, sum: WHOLE });
    let downloads = 0; p.page.on('download', () => downloads++);
    await p.save.click();
    assert.equal(await p.said(/limiting/), 'GitHub is limiting downloads right now. Try again in a few minutes. The file was not saved.');
    assert.equal(order(), '01');
    assert.equal(await onDisk(p.page, THREE.name), null);
    assert.equal(downloads, 0);
    assert.equal(await p.save.isVisible(), true);
  }
  // A refusal with no open header looks like a lost connection to the page.
  const p = await open(t, THREE, [PARTS[0], { status: 429, open: false }, PARTS[2]], { how: 'file', sizes, sum: WHOLE });
  await p.save.click();
  assert.match(await p.said(/did not arrive/), /^Piece 2 of 3 did not arrive in full\. The connection failed, or GitHub refused it\./);
});

test('Cancel stops the fetch and leaves nothing; the button works again', async (t) => {
  for (const how of ['file', null]) {
    const p = await open(t, THREE, [PARTS[0], { slow: randomBytes(500000) }, PARTS[2]], { how });
    await p.save.click();
    await p.page.waitForFunction(() => document.querySelector('progress').value > 700001 + 3000);
    assert.equal(await p.page.evaluate(() => document.activeElement.textContent), 'Cancel', 'the focus went along');
    assert.match(await p.say.textContent(), /^Downloading piece 2 of 3\. 25% done\.$/);
    assert.match(await p.box.locator('[data-count]').textContent(), /^0\.\d MB of 1\.\d MB, \d+%$/);
    await p.page.keyboard.press('Enter');
    assert.equal(await p.said(/Cancelled/), 'Cancelled. The file was not saved.');
    await p.page.waitForTimeout(200);
    assert.equal(cut, 1, 'the connection was closed');
    assert.equal(order(), '01');
    assert.equal(await onDisk(p.page, THREE.name), null);
    assert.equal(await p.page.evaluate(() => document.activeElement.textContent), 'Save the Blender file');
    served = [PARTS[0], { slow: randomBytes(1) }, PARTS[2]];
    await p.save.click();
    await p.said(/incomplete/);
  }
});

test('a try that fails before the download starts is not called cancelled because an earlier one was', async (t) => {
  const p = await open(t, THREE, [PARTS[0], { slow: randomBytes(500000) }, PARTS[2]], { how: 'refused-later' });
  await p.save.click();
  await p.page.waitForFunction(() => document.querySelector('progress').value > 700001);
  await p.cancel.click();
  await p.said(/^Cancelled/);
  const before = asked.length;
  await p.save.click();
  await p.page.waitForFunction(() => window.__times === 2);
  await p.page.waitForTimeout(300);
  assert.match(await p.say.textContent(), /^The file could not be written\..*The file was not saved\.$/);
  assert.equal(asked.length, before, 'nothing was fetched');
});

test('a short piece is reported as incomplete, a wrong byte as a wrong file', async (t) => {
  const sizes = PARTS.map((x) => x.length);
  let p = await open(t, THREE, [PARTS[0], PARTS[1], PARTS[2].subarray(1)], { how: 'file', sizes, sum: WHOLE });
  await p.save.click();
  assert.equal(await p.said(/incomplete/), 'The file is incomplete: 1000018 of 1000019 bytes arrived. Try again later. The file was not saved.');
  assert.equal(await onDisk(p.page, THREE.name), null);
  p = await open(t, THREE, [PARTS[0], PARTS[1], randomBytes(300017)], { how: 'file', sizes, sum: WHOLE });
  await p.save.click();
  assert.match(await p.said(/sha256 does not match/), /The file was not saved\.$/);
  assert.equal(await onDisk(p.page, THREE.name), null);
});

test('a file that was there before is not lost when a download fails', async (t) => {
  const p = await open(t, THREE, [{ status: 404 }, PARTS[1], PARTS[2]], { how: 'full', sizes: PARTS.map((x) => x.length) });
  await p.save.click();
  assert.match(await p.said(/answered 404/), /^Piece 1 of 3 could not be fetched/);
  assert.equal((await onDisk(p.page, THREE.name)).size, 10);
});

test('the save dialog closed without a choice: a calm line, nothing fetched', async (t) => {
  const p = await open(t, THREE, PARTS, { how: 'cancel' });
  await p.save.click();
  assert.equal(await p.said(/./), 'No place was chosen, so nothing was downloaded.');
  assert.equal(await p.say.evaluate((e) => e.classList.contains('sc-blend__say--bad')), false);
  assert.equal(asked.length, 0);
});

test('over 300 MB: with no save dialog the pieces and commands show and nothing is fetched', async (t) => {
  const p = await open(t, BIG, [PARTS[0], PARTS[0], PARTS[0], PARTS[0]], { sizes: BIG.piece_bytes });
  assert.equal(await p.save.isVisible(), false);
  assert.equal(await p.box.locator('details').evaluate((d) => d.open), true);
  assert.match(await p.box.innerText(), /This browser cannot join a file of this size\. Save the 4 pieces below/);
  assert.equal(await p.box.locator('a[data-piece]:visible').count(), 4);
  assert.ok((await p.box.innerText()).includes(`copy /b refined.blend.part000+refined.blend.part001+refined.blend.part002+refined.blend.part003 ${BIG.name}`));
  await p.page.waitForTimeout(300);
  assert.equal(asked.length, 0);
});

test('over 300 MB, straight to disk: it streams, and says that the sha256 was not checked', async (t) => {
  const sizes = [80, 80, 80, 70].map((n) => n * 1048576);
  const p = await open(t, BIG, sizes.map((zeros) => ({ zeros })), { how: 'discard', sizes, sum: 'f'.repeat(64) });
  await p.save.click();
  assert.match(await p.said(/^Saved/), /The size is right\. Not checked here: the file is over 300 MB\. The command to check it is below\.$/);
  assert.equal(await p.page.evaluate(() => window.__bytes), 310 * 1048576);
});

test('scripts off: no dead button, the links and commands are there', async (t) => {
  const p = await open(t, THREE, PARTS, { scripts: false });
  assert.equal(await p.box.locator('button:visible').count(), 0);
  assert.equal(await p.box.locator('a[data-piece]:visible').count(), 3);
  assert.match(await p.box.innerText(), /copy \/b[\s\S]*cat [\s\S]*certutil -hashfile[\s\S]*shasum -a 256/);
});

test('the copy button says what it did', async (t) => {
  const p = await open(t, ONE, [PARTS[0]]);
  await p.page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: siteAt });
  await p.box.locator('[data-copy]').click();
  await p.page.waitForFunction(() => document.querySelector('[data-copied]').textContent === 'Copied');
  assert.equal(await p.page.evaluate(() => navigator.clipboard.readText()), sha(PARTS[0]));
});
