// Tests for the Blender file on the scene pages: the built pages (build first, or those are skipped) and the parts of the
// joiner that need no browser. tests/blend-save-check.mjs tries the button itself in Chromium; it is run by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { DATA, STILLS_HOSTS, WEB, readJson } from '../lib/common.mjs';
import { plainAddress } from '../lib/blends.mjs';
import { Collector, JoinError, Sha256, checkCommands, joinCommands, joinPieces, pieceName, sizeText } from '../../site/src/components/scenes/blend-join.js';

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const skip = existsSync(join(DIST, 'index.html')) ? false : 'no built site: run "npm run build" in web/site first';
const blends = readJson(join(DATA, 'blends.snapshot.json')).scenes;
const scenes = readJson(join(DATA, 'scenes.json')).scenes;
const page = (id) => {
  const s = scenes.find((x) => x.id === id);
  return readFileSync(join(DIST, 'scenes', s.project, s.slug, 'index.html'), 'utf8');
};
const block = (html) => html.match(/<section class="[^"]*\bsc-blend\b[\s\S]*?<\/section>/)?.[0] ?? '';
const links = (html) => [...html.matchAll(/<a href="([^"]*)"[^>]*data-piece/g)].map((m) => m[1]);
const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&gt;/g, '>').replace(/\s+/g, ' ');

test('scene page: a file in one piece has its name, size, sha256 and a direct link', { skip }, () => {
  const b = blends.find((x) => x.urls.length === 1 && x.complete === true);
  const html = block(page(b.id)), text = plain(html);
  assert.deepEqual(links(html), b.urls);
  for (const want of [b.name, sizeText(b.bytes), b.sha256, 'Save the Blender file', 'direct link saves the file under the name refined.blend', 'Saved by Blender 5.2; an older Blender may not open it', 'Served from GitHub, which is not a download service. If it fails, try later.', 'All rights reserved, except where a page says otherwise.']) assert.ok(text.includes(want), want);
  assert.doesNotMatch(text, /copy \/b|pink/);
});

test('rights: a download names no licence of its own, and points at the one exception the credits page states', { skip }, () => {
  const credits = plain(readFileSync(join(DIST, 'credits', 'index.html'), 'utf8'));
  assert.match(credits, /Some scenes use textures or models from Poly Haven\. Scene pages do not list them one by one\./);
  assert.doesNotMatch(credits, /its own page says so/);
  assert.match(readFileSync(join(DIST, 'credits', 'index.html'), 'utf8'), /id="poly-haven"/);
  for (const b of blends) assert.match(block(page(b.id)), /Assets from Poly Haven are <a href="\/credits\/#poly-haven"[^>]*>CC0<\/a>\./, b.id);
});

test('scene page: a file in several pieces lists them in order, with the commands filled in', { skip }, () => {
  const b = blends.find((x) => x.urls.length === 3);
  const html = block(page(b.id)), text = plain(html);
  assert.deepEqual(links(html), b.urls);
  assert.ok(html.includes(`data-sizes="${b.piece_bytes.join(' ')}"`));
  assert.ok(text.includes(`copy /b refined.blend.part000+refined.blend.part001+refined.blend.part002 ${b.name}`), text);
  assert.ok(text.includes(`cat refined.blend.part000 refined.blend.part001 refined.blend.part002 > ${b.name}`), text);
});

test('scene page: what is missing is said, and nothing is claimed where it is not known', { skip }, () => {
  assert.match(plain(block(page('wdi/pal_wharf'))), /Textures are not in this file\. Surfaces will show pink\./);
  assert.match(plain(block(page('lot/roof'))), /One picture is not in this file: roof_night\.webp\./);
  for (const b of blends) {
    const says = plain(block(page(b.id)));
    assert.equal(/In the file, by its build record/.test(says), b.complete === true, b.id);
    assert.equal(/not in this file|not complete on its own/.test(says), b.complete === false, b.id);
  }
});

test('scene page: the scenes on hold have a page and no download', { skip }, () => {
  for (const { id } of readJson(join(DATA, 'blends-hold.json')).hold) {
    const html = page(id);
    assert.equal(block(html), '', id);
    assert.doesNotMatch(html, /refined\.blend|raw\.githubusercontent\.com|blend-h|BlendFile/, id);
  }
});

test('built site: no address of a held file, none outside the two repositories, and none beyond the page it belongs to', { skip }, () => {
  const files = [];
  (function walk(dir) {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (['.html', '.js', '.mjs', '.css', '.json', '.xml', '.txt'].includes(extname(p))) files.push(p);
    }
  })(DIST);
  const offered = new Set(blends.flatMap((b) => b.urls));
  const seen = new Map();
  for (const p of files) {
    const text = readFileSync(p, 'utf8');
    for (const [u] of text.matchAll(/https?:\/\/[^\s"'<>)]*(?:\.blend|raw\.githubusercontent\.com\/)[^\s"'<>)]*/g)) {
      if (!/\.blend/.test(u) && !STILLS_HOSTS.some((h) => u.startsWith(h))) continue; // the picture of another work
      assert.ok(plainAddress(u), `${p}: ${u}`);
      assert.doesNotMatch(u, /man-eater|pal_gallows|pal_guild|pal_abbey/);
      if (!/\.blend/.test(u)) continue;
      assert.ok(offered.has(u), u);
      assert.ok(!seen.has(u) || seen.get(u) === p, `${u} is on two pages`);
      assert.equal(extname(p), '.html', 'an address lies in a page, not in a script');
      seen.set(u, p);
    }
    assert.doesNotMatch(text, /githubusercontent[^\s"'<>]*man-eater/);
  }
  assert.equal(seen.size, offered.size, 'every offered piece has its link');
  for (const b of blends) assert.equal(new Set(b.urls.map((u) => seen.get(u))).size, 1, b.id);
});

test('built site: nothing on a scene page asks GitHub before a click', { skip }, () => {
  const html = page(blends[0].id);
  assert.doesNotMatch(html, /<(?:link|script|img|source|iframe)\b[^>]*githubusercontent/);
  assert.match(block(html), /<button[^>]*data-save disabled/);
});

test('Scenes front: the count of Blender files is true', { skip }, () => {
  const text = plain(readFileSync(join(DIST, 'scenes', 'index.html'), 'utf8'));
  const ready = blends.filter((b) => scenes.find((s) => s.id === b.id).state === 'ready').length;
  assert.equal(Number(text.match(/(\d+) scenes offer their Blender file on their pages/)[1]), ready);
});

// ---------- The joiner ----------

const URLS = ['https://h/x/refined.blend.part000', 'https://h/x/refined.blend.part001', 'https://h/x/refined.blend.part002'];
const PARTS = [randomBytes(1000), randomBytes(1), randomBytes(777)];
const SIZES = PARTS.map((p) => p.length);
const WHOLE = Buffer.concat(PARTS);
const SUM = createHash('sha256').update(WHOLE).digest('hex');
/** A stand-in for fetch; answers[i] is a piece, a status, or an error to throw. */
function host(answers = PARTS) {
  const asked = [];
  const get = async (url, init) => {
    asked.push({ url, init });
    const x = answers[URLS.indexOf(url)];
    if (x instanceof Error) throw x;
    if (typeof x === 'number') return new Response('no', { status: x });
    return new Response(new ReadableStream({ start(c) { for (let i = 0; i < x.length; i += 300) c.enqueue(new Uint8Array(x.subarray(i, i + 300))); c.close(); } }));
  };
  return { get, asked };
}
const run = async (h, more = {}) => {
  const out = [];
  const signal = more.signal ?? new AbortController().signal;
  const got = await joinPieces({ urls: URLS, sizes: SIZES, sha256: SUM, get: h.get, write: async (c) => { await null; out.push(Buffer.from(c)); }, ...more, signal });
  return { got, bytes: Buffer.concat(out) };
};
const fails = (code, more = {}) => (e) => { assert.ok(e instanceof JoinError, String(e)); assert.equal(e.code, code); for (const k of Object.keys(more)) assert.equal(e[k], more[k], k); return true; };

test('joiner: pieces in order, byte for byte, counted, with plain requests', async () => {
  const h = host(), seen = [];
  const r = await run(h, { onProgress: (got, piece) => seen.push([got, piece]) });
  assert.ok(r.bytes.equals(WHOLE)); assert.equal(r.got, WHOLE.length);
  assert.deepEqual(h.asked.map((a) => a.url), URLS);
  for (const { init } of h.asked) { assert.equal(init.headers, undefined); assert.equal(init.method, undefined); assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error'); }
  assert.deepEqual(seen.at(-1), [WHOLE.length, 3]);
  assert.ok(seen.every(([n], i) => !i || n >= seen[i - 1][0]));
});

test('joiner: every way a piece can fail stops it there', async () => {
  let h = host([PARTS[0], 429, PARTS[2]]);
  await assert.rejects(run(h), fails('limited', { piece: 2, status: 429, got: 1000 }));
  assert.equal(h.asked.length, 2, 'piece three is not asked for');
  await assert.rejects(run(host([PARTS[0], 404, PARTS[2]])), fails('refused', { piece: 2, status: 404 }));
  await assert.rejects(run(host([new TypeError('Failed to fetch')])), fails('network', { piece: 1 }));
  await assert.rejects(run(host([PARTS[0].subarray(1), PARTS[1], PARTS[2]])), fails('short', { piece: 1, got: 999 }));
  await assert.rejects(run(host([Buffer.concat([PARTS[0], PARTS[1]]), PARTS[1], PARTS[2]])), fails('long', { piece: 1 }));
  await assert.rejects(run(host([PARTS[0], PARTS[1], randomBytes(777)])), fails('sum'));
  await assert.rejects(run(host(), { write: () => { throw new Error('disk full'); } }), fails('write', { piece: 1 }));
});

test('joiner: a stop is a stop, not a failure', async () => {
  const c = new AbortController(), h = host();
  await assert.rejects(run(h, { signal: c.signal, write: () => c.abort() }), { name: 'AbortError' });
  assert.equal(h.asked.length, 1);
});

test('joiner: names, commands and sizes', () => {
  assert.deepEqual(URLS.map(pieceName), ['refined.blend.part000', 'refined.blend.part001', 'refined.blend.part002']);
  assert.deepEqual(joinCommands(['a.part000', 'a.part001'], 'lot_x.blend'), { windows: 'copy /b a.part000+a.part001 lot_x.blend', unix: 'cat a.part000 a.part001 > lot_x.blend' });
  assert.deepEqual(checkCommands('lot_x.blend'), { windows: 'certutil -hashfile lot_x.blend SHA256', unix: 'shasum -a 256 lot_x.blend' });
  assert.equal(sizeText(1648765), '1.6 MB');
  assert.equal(sizeText(1.5 * 2 ** 30), '1.50 GB');
});

test('joiner: the sha256 is the real one, for every length and however the bytes are cut', () => {
  for (let n = 0; n < 200; n++) {
    const b = randomBytes(n), s = new Sha256(), cut = Math.floor(n / 3);
    s.add(b.subarray(0, cut)).add(b.subarray(cut));
    assert.equal(s.hex(), createHash('sha256').update(b).digest('hex'), `${n} bytes`);
  }
});

test('joiner: collected chunks come out as they went in', async () => {
  const c = new Collector(), b = randomBytes(20 * 1048576 + 5);
  for (let i = 0; i < b.length; i += 3000001) c.add(new Uint8Array(b.subarray(i, i + 3000001)));
  assert.ok(Buffer.from(await c.done().arrayBuffer()).equals(b));
});
