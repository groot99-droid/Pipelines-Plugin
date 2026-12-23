// Tests over the built site for the morphing logo: its lab page, and that no other page carries it.
// They read web/site/dist, so build first (npm run build in web/site). With no build they are skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { WEB } from '../lib/common.mjs';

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
  assert.equal(tags.length, 2, 'one large and one small copy');
  for (const tag of tags) {
    assert.ok(tag.includes(`alt="${ALT}"`), tag);
    assert.match(tag, /srcset="[^"]+ 600w, [^"]+ 1200w"/);
    assert.match(tag, /width="1200" height="800"/);
  }
});

test('morphing logo: the page itself names one logo only, in its two sizes', { skip }, () => {
  const named = picturesIn(read(PAGE));
  assert.equal(named.length, 2, named.join(', '));
  assert.match(named[0], /^logo-1-glass-1200\./);
  assert.match(named[1], /^logo-1-glass-600\./);
  for (const f of named) assert.ok(files.includes(`_astro/${f}`), `${f} is not in the build`);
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
