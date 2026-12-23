// Tests over the built site for the morphing logo: its lab page, and that no other page carries it.
// They read web/site/dist, so build first (npm run build in web/site). With no build they are skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import sharp from 'sharp';
import { WEB, readJson } from '../lib/common.mjs';

const BRAND = join(WEB, 'site', 'src', 'assets', 'brand', 'logos');
const DRIVERS = join(WEB, 'site', 'src', 'components', 'brand', 'morph', 'drivers');
const { mark, name: line } = readJson(join(BRAND, 'layout.json'));

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const built = existsSync(join(DIST, 'index.html'));
const skip = built ? false : 'no built site: run "npm run build" in web/site first';
const PAGE = 'lab/logo/index.html';
const read = (p) => readFileSync(join(DIST, p), 'utf8');
const ALT = 'ROS and a rose: the logo of Resonant Origins Studio Works';
const picturesIn = (text) => [...new Set([...text.matchAll(/logo-\d-[a-z]+-\d+\.[\w-]+\.webp/g)].map((m) => m[0]))].sort();

const files = [];
if (built) (function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(relative(DIST, p).split(sep).join('/'));
  }
})(DIST);

test('morphing logo: the lab page is built and kept out of search engines', { skip }, () => {
  assert.ok(files.includes(PAGE), `${PAGE} is missing from the build`);
  assert.match(read(PAGE), /<meta name="robots" content="noindex, nofollow"/);
});

test('morphing logo: the first logo is a real picture with its text', { skip }, () => {
  const tags = [...read(PAGE).matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((t) => t.includes('logo-1-glass'));
  assert.equal(tags.length, 4, 'on paper, on ink, small, and without the name');
  for (const tag of tags) {
    assert.ok(tag.includes(`alt="${ALT}"`), tag);
    assert.match(tag, /srcset="[^"]+ 600w, [^"]+ 1200w"/);
    assert.ok(tag.includes(`width="${mark.width}" height="${mark.height}"`), tag);
  }
});

test('morphing logo: the page itself names one logo only, in its two sizes', { skip }, () => {
  const named = picturesIn(read(PAGE));
  assert.equal(named.length, 2, named.join(', '));
  assert.match(named[0], /^logo-1-glass-1200\./);
  assert.match(named[1], /^logo-1-glass-600\./);
  for (const f of named) assert.ok(files.includes(`_astro/${f}`), `${f} is not in the build`);
});

test('morphing logo: the name is a still picture of its own, left out when asked', { skip }, () => {
  const html = read(PAGE);
  const tags = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((t) => t.includes('name-line'));
  assert.equal(tags.length, 3, 'four logos, one of them without the name');
  for (const tag of tags) {
    assert.match(tag, /\balt(=""|[\s>])/, 'the mark says the name already');
    assert.ok(tag.includes(`width="${line.width}" height="${line.height}"`), tag);
  }
  // It stands outside the box the drivers draw in.
  for (const [, box] of html.matchAll(/data-box[^>]*>(.*?)<\/div>/gs)) assert.ok(!box.includes('name-line'));
});

test('morphing logo: melt is what it uses unless told otherwise, and flow is gone', { skip }, () => {
  const html = read(PAGE);
  assert.deepEqual([...html.matchAll(/data-driver="([^"]*)"/g)].map((m) => m[1]), ['melt', 'melt', 'melt', 'melt']);
  assert.deepEqual([...html.matchAll(/data-way="([a-z]+)"/g)].map((m) => m[1]), ['melt', 'fade']);
  assert.deepEqual(readdirSync(DRIVERS).sort(), ['fade.js', 'melt.js']);
  assert.ok(!existsSync(join(BRAND, 'flow')));
});

test('morphing logo: every picture is see-through, of one size, and under 200 KB', async () => {
  const names = readdirSync(BRAND).filter((f) => f.endsWith('.webp'));
  assert.equal(names.length, 16);
  for (const f of names) {
    const file = join(BRAND, f);
    assert.ok(statSync(file).size < 200_000, f);
    const { width, height, hasAlpha } = await sharp(file).metadata();
    const whole = f.startsWith('name-line') ? line : mark;
    const size = Number(f.match(/-(\d+)\.webp$/)[1]);
    assert.ok(hasAlpha, f);
    assert.deepEqual([width, height], [size, (whole.height * size) / whole.width], f);
    // Nothing touches the edge of the window: no background, and nothing cut off.
    const { data } = await sharp(file).extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    let edge = 0;
    for (let x = 0; x < width; x++) edge = Math.max(edge, data[x], data[(height - 1) * width + x]);
    for (let y = 0; y < height; y++) edge = Math.max(edge, data[y * width], data[y * width + width - 1]);
    assert.ok(edge < 8, `${f}: alpha ${edge} at the edge`);
  }
});

test('morphing logo: its script knows all seven, in both sizes', { skip }, () => {
  const scripts = files.filter((f) => f.endsWith('.js') && picturesIn(read(f)).length);
  assert.equal(scripts.length, 1, scripts.join(', '));
  const named = picturesIn(read(scripts[0]));
  assert.equal(named.length, 14);
  for (const f of named) assert.ok(files.includes(`_astro/${f}`), `${f} is not in the build`);
});

test('morphing logo: no page outside /lab/ carries it', { skip }, () => {
  const own = files.filter((f) => /\.(js|css)$/.test(f) && (picturesIn(read(f)).length || read(f).includes('mlogo')));
  assert.ok(own.length, 'the component has no script or style in the build');
  for (const p of files.filter((f) => f.endsWith('.html') && !f.startsWith('lab/'))) {
    const html = read(p);
    assert.doesNotMatch(html, /data-morph-logo|mlogo/, p);
    assert.deepEqual(picturesIn(html), [], p);
    for (const f of own) assert.ok(!html.includes(f), `${p} loads ${f}`);
  }
});
