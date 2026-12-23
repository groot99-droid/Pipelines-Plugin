// Tests over the built site for the morphing logo: its lab page, and the small one in the header of every page.
// They read web/site/dist, so build first (npm run build in web/site). With no build they are skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import sharp from 'sharp';
import { WEB, readJson } from '../lib/common.mjs';

const BRAND = join(WEB, 'site', 'src', 'assets', 'brand', 'logos');
const DRIVERS = join(WEB, 'site', 'src', 'components', 'brand', 'morph', 'drivers');
const { mark, name: line, sizes } = readJson(join(BRAND, 'layout.json'));

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const built = existsSync(join(DIST, 'index.html'));
const skip = built ? false : 'no built site: run "npm run build" in web/site first';
const PAGE = 'lab/logo/index.html';
const read = (p) => readFileSync(join(DIST, p), 'utf8');
const ALT = 'ROS and a rose: the logo of Resonant Origins Studio Works';
const textIn = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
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

// The header of a page, and the page without it.
const headerOf = (html) => html.match(/<header class="slate[\s\S]*?<\/header>/)?.[0] ?? '';
const figures = (html) => [...html.matchAll(/<figure\b[^>]*data-morph-logo[\s\S]*?<\/figure>/g)].map((m) => m[0]);
// The loading screen has the same logo in it: loading-screen.test.mjs looks at that one.
const bare = (html) => html.replace(/<template id="loading-cover-source">[\s\S]*?<\/template>/g, '')
  .replace(/<div\b[^>]*data-loading-mark[\s\S]*?<\/figure>/g, '');
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
const marksIn = (html) => [...html.matchAll(/<img\b[^>]*logo-\d-[^>]*>/g)].map((m) => m[0]);

test('morphing logo: the lab page shows it large, as in the header, and on a plate', { skip }, () => {
  const html = read(PAGE);
  const all = figures(bare(html).replace(headerOf(html), ''));
  assert.equal(all.length, 4, 'large, two header cells, and one on a plate');
  const [large, paper, set, plate] = all;
  assert.match(large, /name-line/);
  assert.match(marksIn(large)[0], new RegExp(`alt="${ALT}"`));
  assert.match(marksIn(large)[0], /srcset="[^"]+ 300w, [^"]+ 600w, [^"]+ 1200w"/);
  assert.equal(Number(attr(large, 'data-hold')) + Number(attr(large, 'data-duration')), 4000, 'the large logo keeps its timing');
  for (const f of [paper, set]) assert.equal(attr(f, 'data-every'), '5000');
  assert.match(plate, /class="[^"]*\bmlogo--plate\b/);
  assert.doesNotMatch(html, /On ink/);
  for (const tag of marksIn(html)) assert.ok(tag.includes(`width="${mark.width}" height="${mark.height}"`), tag);
});

test('morphing logo: the page itself names one logo only', { skip }, () => {
  const named = picturesIn(read(PAGE));
  assert.equal(named.length, sizes.length, named.join(', '));
  for (const f of named) {
    assert.match(f, /^logo-1-glass-/);
    assert.ok(files.includes(`_astro/${f}`), `${f} is not in the build`);
  }
});

test('morphing logo: the name is a still picture of its own, outside the box the drivers draw in', { skip }, () => {
  const html = read(PAGE);
  const tags = [...bare(html).matchAll(/<img\b[^>]*>/g)].map((m) => m[0]).filter((t) => t.includes('name-line'));
  assert.equal(tags.length, 1, 'only the large logo has the name');
  assert.match(tags[0], /\balt(=""|[\s>])/, 'the mark says the name already');
  assert.ok(tags[0].includes(`width="${line.width}" height="${line.height}"`), tags[0]);
  for (const [, box] of html.matchAll(/data-box[^>]*>(.*?)<\/div>/gs)) assert.ok(!box.includes('name-line'));
});

test('morphing logo: melt is what it uses unless told otherwise, and flow is gone', { skip }, () => {
  const html = read(PAGE);
  assert.deepEqual([...new Set([...html.matchAll(/data-driver="([^"]*)"/g)].map((m) => m[1]))], ['melt']);
  assert.deepEqual([...html.matchAll(/data-way="([a-z]+)"/g)].map((m) => m[1]), ['melt', 'fade']);
  assert.deepEqual(readdirSync(DRIVERS).sort(), ['fade.js', 'melt.js']);
  assert.ok(!existsSync(join(BRAND, 'flow')));
});

test('morphing logo: every picture is see-through, of one size, and under 200 KB', async () => {
  const names = readdirSync(BRAND).filter((f) => f.endsWith('.webp'));
  assert.deepEqual(sizes, [300, 600, 1200]);
  assert.equal(names.length, 6 * sizes.length + 2, 'six logos in every size, and the name in the two larger');
  for (const f of names) {
    const file = join(BRAND, f);
    assert.ok(statSync(file).size < 200_000, f);
    const { width, height, hasAlpha } = await sharp(file).metadata();
    const whole = f.startsWith('name-line') ? line : mark;
    const size = Number(f.match(/-(\d+)\.webp$/)[1]);
    assert.ok(hasAlpha, f);
    if (size === 300) assert.ok(statSync(file).size < 30_000, `${f} is in every page, so it must be light`);
    assert.deepEqual([width, height], [size, (whole.height * size) / whole.width], f);
    // Nothing touches the edge of the window: no background, and nothing cut off.
    const { data } = await sharp(file).extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    let edge = 0;
    for (let x = 0; x < width; x++) edge = Math.max(edge, data[x], data[(height - 1) * width + x]);
    for (let y = 0; y < height; y++) edge = Math.max(edge, data[y * width], data[y * width + width - 1]);
    assert.ok(edge < 8, `${f}: alpha ${edge} at the edge`);
  }
});

test('morphing logo: its script knows all six, in every size', { skip }, () => {
  const scripts = files.filter((f) => f.endsWith('.js') && picturesIn(read(f)).length);
  assert.equal(scripts.length, 1, scripts.join(', '));
  const named = picturesIn(read(scripts[0]));
  assert.equal(named.length, 6 * sizes.length);
  assert.deepEqual([...new Set(named.map((f) => f.match(/^logo-\d-[a-z]+/)[0]))],
    ['logo-1-glass', 'logo-2-felt', 'logo-3-cartoon', 'logo-4-collage', 'logo-5-geometric', 'logo-7-sunflower']);
  for (const f of named) assert.ok(files.includes(`_astro/${f}`), `${f} is not in the build`);
});

test('morphing logo: the ink sketch is nowhere, in the build or in the sources', { skip }, () => {
  assert.deepEqual(files.filter((f) => /logo-6|ink-sketch|logo[^/]*-ink/.test(f)), []);
  assert.deepEqual(readdirSync(BRAND).filter((f) => /logo-6|ink/.test(f)), []);
  for (const f of files.filter((x) => /\.(html|js|css)$/.test(x))) assert.doesNotMatch(read(f), /logo-6|ink-sketch/, f);
});

test('header logo: every page with the slate carries one, small, without the name, changing every five seconds', { skip }, () => {
  let slates = 0;
  for (const p of files.filter((f) => f.endsWith('.html'))) {
    const html = read(p);
    const header = headerOf(html);
    if (!header) { assert.doesNotMatch(bare(html), /data-morph-logo/, `${p} has no slate, so no logo`); continue; }
    slates++;
    const [logo, ...more] = figures(header);
    assert.ok(logo && !more.length, `${p}: one logo in the header`);
    if (!p.startsWith('lab/')) assert.equal(figures(bare(html)).length, 1, `${p}: and none elsewhere`);
    assert.doesNotMatch(logo, /name-line/, p);
    assert.equal(attr(logo, 'data-every'), '5000', p);
    assert.equal(Number(attr(logo, 'data-hold')) + Number(attr(logo, 'data-duration')), 5000, p);
    assert.equal(attr(logo, 'data-driver'), 'melt', p);
    assert.equal(attr(logo, 'data-start'), 'idle', `${p}: it waits until the page has loaded`);
    assert.match(logo, /\bdata-yields\b/, `${p}: it makes room for a 3D set`);
    // The one picture in the page is the small file, and the large one is not even offered.
    const [img, ...rest] = marksIn(logo);
    assert.ok(img && !rest.length, p);
    assert.match(attr(img, 'src'), /logo-1-glass-300\./, p);
    assert.doesNotMatch(img, /-1200\./, p);
    assert.equal(attr(img, 'alt'), 'ROSW', `${p}: the word is there without the picture`);
    assert.ok(attr(img, 'width') && attr(img, 'height'), p);
  }
  assert.ok(slates > 190, `${slates} pages with a slate`);
});

test('header logo: a link home that says ROSW, with the pause button beside it and not in it', { skip }, () => {
  for (const p of ['index.html', 'tools/index.html', 'credits/index.html', '404.html']) {
    const header = headerOf(read(p));
    const link = header.match(/<a class="slate__home"[\s\S]*?<\/a>/)[0];
    assert.match(link, /href="\/" aria-label="Prod\. ROSW, home"/, p);
    assert.match(link, /data-morph-logo/, p);
    assert.doesNotMatch(link, /<button/, p);
    const button = header.match(/<button\b[^>]*data-morph-pause="([^"]+)"[^>]*>[\s\S]*?<\/button>/);
    assert.ok(button, p);
    assert.equal(button[1], attr(figures(header)[0], 'id'), `${p}: the button is for this logo`);
    assert.match(button[0], /^<button[^>]* hidden/, `${p}: with scripts off there is nothing to pause`);
    assert.match(textIn(button[0]), /^Pause the changing logo$/, p);
  }
});

test('header logo: a page loads only a small script for it, not the clock, a driver or other pictures', { skip }, () => {
  const heavy = files.filter((f) => f.endsWith('.js') && (picturesIn(read(f)).length || /webgl2.*premultipliedAlpha/s.test(read(f))));
  assert.ok(heavy.length >= 2, 'the clock and melt are files of their own');
  for (const p of files.filter((f) => f.endsWith('.html') && !f.startsWith('lab/'))) {
    const html = read(p);
    for (const f of heavy) assert.ok(!html.includes(f), `${p} loads ${f}`);
    assert.ok(picturesIn(html).every((f) => f.startsWith('logo-1-glass-')), p);
  }
});
