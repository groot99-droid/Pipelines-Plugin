// Tests over the built site for the loading screen: the cover on the first page of a visit, and the mark over a 3D
// set that loads. They read web/site/dist, so build first (npm run build in web/site). With no build they are skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { runInNewContext } from 'node:vm';
import { WEB } from '../lib/common.mjs';
import { BEAT, COVER, SEEN } from '../../site/src/components/brand/loading/times.js';

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const skip = existsSync(join(DIST, 'index.html')) ? false : 'no built site: run "npm run build" in web/site first';
const read = (p) => readFileSync(join(DIST, p), 'utf8');
const count = (text, part) => text.split(part).length - 1;

const pages = [];
if (!skip) (function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.html')) pages.push(relative(DIST, p).split(sep).join('/'));
  }
})(DIST);
// Every page made with Base.astro has the slate.
const framed = pages.filter((p) => read(p).includes('<header class="slate'));

const headOf = (html) => html.slice(0, html.indexOf('</head>'));
const cssOf = (html) => headOf(html).match(/<style>(#loading-cover[\s\S]*?)<\/style>/)?.[1] ?? '';
const scriptOf = (html) => headOf(html).match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
const TEMPLATE = /<template id="loading-cover-source">([\s\S]*?)<\/template>/;

test('loading screen: the numbers', () => {
  assert.deepEqual(COVER, { least: 1800, most: 6000, fade: 300 });
  assert.deepEqual(BEAT, { hold: 350, duration: 1100 });
  assert.ok(BEAT.hold + BEAT.duration < COVER.least, 'one whole change fits');
});

test('loading screen: every page of the site has it exactly once, before anything else', { skip }, () => {
  assert.ok(framed.length > 190, `${framed.length} pages`);
  for (const p of framed) {
    const html = read(p);
    assert.equal(count(html, '<template id="loading-cover-source">'), 1, p);
    assert.equal(count(html, 'window.__cover = '), 1, `${p}: one switch`);
    assert.equal(count(html, 'window.__cover?.place()'), 1, p);
    const head = headOf(html);
    assert.ok(head.includes('window.__cover = '), `${p}: the switch is in the head`);
    for (const sheet of ['rel="stylesheet"', '<script type="module"']) {
      const at = head.indexOf(sheet);
      assert.ok(at < 0 || head.indexOf('window.__cover = ') < at, `${p}: and waits for no file`);
    }
    assert.ok(html.indexOf('window.__cover?.place()') < html.indexOf('class="skip"'), `${p}: it goes in before the content`);
    assert.ok(cssOf(html), `${p}: its rules are in the page`);
    assert.ok(scriptOf(html).includes(`"least":${COVER.least},"most":${COVER.most},"fade":${COVER.fade}`), `${p}: the numbers`);
  }
  for (const p of pages.filter((x) => !framed.includes(x))) assert.doesNotMatch(read(p), /loading-cover/, p);
});

test('loading screen: what it shows', { skip }, () => {
  const [, inside] = read('index.html').match(TEMPLATE);
  assert.equal(count(inside, 'data-morph-logo'), 1);
  assert.match(inside, new RegExp(`data-hold="${BEAT.hold}" data-duration="${BEAT.duration}"`));
  assert.match(inside, /data-driver="melt"/);
  assert.match(inside, /data-start="near"/, 'it starts at once');
  assert.match(inside, /name-line/);
  assert.match(inside, /role="status"/);
  assert.doesNotMatch(inside, /<script|<button|data-yields|autofocus/);
});

test('loading screen: with scripts off nothing covers the page', { skip }, () => {
  for (const p of framed) {
    const html = read(p);
    // The markup lies in a template, which a browser never shows, and nowhere else.
    assert.doesNotMatch(html.replace(TEMPLATE, ''), /id="loading-cover"/, p);
    // And it would be hidden even if it were in the page: only the switch shows it, and the page does not come with it on.
    assert.doesNotMatch(html.match(/<html[^>]*>/)[0], /data-cover|data-quiet/, p);
    const css = cssOf(html);
    assert.match(css, /^#loading-cover\{display:none\}/, p);
    for (const [, who] of css.matchAll(/([^{}]*#loading-cover)\{(?!display:none)/g)) assert.match(who, /^html\[data-cover/, `${p}: ${who}`);
  }
});

test('loading screen: the rules alone take it away in the end', { skip }, () => {
  const css = cssOf(read('index.html'));
  assert.match(css, new RegExp(`animation:cover-out ${COVER.fade / 1000}s linear ${(COVER.most - COVER.fade) / 1000}s forwards`));
  assert.match(css, /@keyframes cover-out\{98%,to\{opacity:0;visibility:hidden\}\}/);
});

// The switch itself, run against a stand-in for the page.
function open({ search = '', stored = {}, refuses = false, now = 100 } = {}) {
  const dataset = {};
  const storage = refuses
    ? { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } }
    : { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } };
  const hints = [];
  const waits = [];
  const window = {};
  runInNewContext(scriptOf(read('index.html')), {
    window, URLSearchParams, performance: { now: () => now }, sessionStorage: storage, location: { search },
    document: { documentElement: { dataset }, readyState: 'loading', createElement: () => ({}), head: { append: (l) => hints.push(l) } },
    matchMedia: () => ({ matches: false }), addEventListener() {}, setTimeout: (_, ms) => waits.push(ms),
  });
  return { up: dataset.cover === 'up', quiet: dataset.quiet, hints, stored, waits };
}

test('loading screen: the first page of a visit shows it, the next ones do not', { skip }, () => {
  const first = open();
  assert.ok(first.up);
  assert.equal(first.quiet, 'cover', 'the logo in the header waits');
  assert.equal(first.hints.length, 2, 'the mark and the name are asked for early');
  assert.equal(first.stored[SEEN], 'yes');
  const second = open({ stored: first.stored });
  assert.ok(!second.up);
  assert.equal(second.quiet, undefined);
  assert.equal(second.hints.length, 0, 'and nothing is fetched for it');
  assert.ok(open({ stored: first.stored, search: '?loading=show' }).up);
  assert.ok(!open({ search: '?loading=off' }).up);
  assert.ok(!open({ refuses: true }).up, 'a browser that stores nothing would see it on every page');
  assert.ok(open({ refuses: true, search: '?loading=show' }).up);
});

test('loading screen: it is gone in time counted from the click, however late the page begins to arrive', { skip }, () => {
  assert.deepEqual(open({ now: 500 }).waits, [COVER.most - COVER.fade - 500]);
  assert.ok(open({ now: COVER.most - COVER.least - 1 }).up);
  assert.ok(!open({ now: COVER.most - COVER.least + 1 }).up, 'too late for one whole change: no cover');
});

test('loading screen: the hint names the same files as the picture, so none is fetched twice', { skip }, () => {
  const [, inside] = read('index.html').match(TEMPLATE);
  const wanted = [...inside.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  const { hints } = open();
  wanted.forEach((tag, i) => {
    assert.equal(tag.match(/srcset="([^"]+)"/)[1], hints[i].imageSrcset);
    assert.equal(tag.match(/sizes="([^"]+)"/)[1], hints[i].imageSizes);
  });
});

test('set loaders: the mark lies over the still, with the words under it as text', { skip }, () => {
  for (const [p, id, words, waits] of [
    ['index.html', 'set-wait', 'Loading the live set', true],
    ['lab/set/index.html', 'wait', 'Loading the set', false],
    ['lab/set/embed/index.html', 'wait', 'Loading the set', true],
  ]) {
    const html = read(p).replace(TEMPLATE, '');
    const [tag, ...more] = [...html.matchAll(/<div\b[^>]*data-loading-mark[^>]*>[\s\S]*?<\/figure>\s*(?:<script\b[^>]*><\/script>)?\s*<p\b[^>]*data-words[^>]*>([^<]*)<\/p>/g)];
    assert.ok(tag && !more.length, `${p}: one`);
    assert.match(tag[0], new RegExp(`id="${id}"`), p);
    assert.match(tag[0], /class="lmark lmark--set"/, p);
    assert.equal(tag[1], words, p);
    assert.equal(/^<div\b[^>]*\shidden/.test(tag[0]), waits, `${p}: hidden until the set begins to load`);
    assert.equal(/data-run="no"/.test(tag[0]), waits, p);
    assert.doesNotMatch(tag[0], /name-line|data-yields/, p);
  }
});
