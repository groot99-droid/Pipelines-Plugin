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

// The same script with a clock and a page that answer, to see the cover leave.
function visit({ calm = false, logo = { index: 1, state: 'hold' } } = {}) {
  let now = 0;
  let queue = [];
  const heard = { keydown: new Set(), wheel: new Set(), load: new Set() };
  const said = [];
  const mark = { dataset: {}, __morph: logo };
  const word = { dataset: { say: 'Loading' } };
  let cover = null;
  const made = { addEventListener() {}, querySelector: (s) => (s === '[role=status]' ? word : mark), remove() { cover = null; } };
  const dataset = {};
  const window = {};
  runInNewContext(scriptOf(read('index.html')), {
    window, URLSearchParams, performance: { now: () => now }, location: { search: '' },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: {
      documentElement: { dataset }, readyState: 'loading', createElement: () => ({}), head: { append() {} },
      getElementById: (id) => (id === 'loading-cover' ? cover : { content: null, after() { cover = made; } }),
      importNode: () => null, querySelector: () => cover && mark, dispatchEvent: (e) => said.push(e.type),
    },
    Event: class { constructor(type) { this.type = type; } },
    matchMedia: () => ({ matches: calm }),
    addEventListener: (type, f) => heard[type].add(f), removeEventListener: (type, f) => heard[type].delete(f),
    setTimeout: (f, ms = 0) => { queue.push({ at: now + ms, f }); },
  });
  window.__cover.place();
  const to = (end) => {
    for (;;) {
      const next = queue.filter((q) => q.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      queue = queue.filter((q) => q !== next);
      now = next.at;
      next.f();
    }
    now = end;
  };
  const press = (key, more = {}) => {
    const e = { type: 'keydown', key, preventDefault() { e.held = true; }, stopImmediatePropagation() { e.stopped = true; }, ...more };
    for (const f of heard.keydown) f(e);
    return { held: !!e.held, stopped: !!e.stopped };
  };
  return { dataset, mark, said, to, press, load: () => { for (const f of heard.load) f(); }, get there() { return !!cover; } };
}

test('loading screen: it leaves when the page has loaded and its time is over, and leaves nothing behind', { skip }, () => {
  const v = visit();
  v.to(500);
  v.load();
  v.to(COVER.least - 1);
  assert.equal(v.dataset.cover, 'up', 'not before its time');
  v.to(COVER.least);
  assert.equal(v.dataset.cover, 'leaving');
  assert.deepEqual([v.dataset.quiet, v.mark.dataset.run], ['cover', undefined], 'the header waits, and the mark melts on in the fade');
  v.to(COVER.least + COVER.fade);
  assert.equal(v.mark.dataset.run, 'no', 'the mark gives its WebGL context back');
  assert.ok(!v.there, 'it is out of the page');
  assert.deepEqual({ ...v.dataset }, {}, 'nothing holds the header logo any more');
  assert.deepEqual(v.said, ['cover:gone'], 'and the page is told once');
  v.to(COVER.most * 2);
  assert.deepEqual(v.said, ['cover:gone']);
});

test('loading screen: it lets a first change end, but never stays past the end of its time', { skip }, () => {
  const logo = { index: 0, state: 'transition' };
  const v = visit({ logo });
  v.load();
  v.to(COVER.least + 400);
  assert.equal(v.dataset.cover, 'up');
  Object.assign(logo, { index: 1, state: 'hold' });
  v.to(COVER.least + 500);
  assert.equal(v.dataset.cover, 'leaving');
  const endless = visit({ logo: { index: 0, state: 'transition' } });
  endless.load();
  for (const never of [endless, visit()]) { // the first change never ends; the page never loads
    never.to(COVER.most - COVER.fade - 1);
    assert.equal(never.dataset.cover, 'up');
    never.to(COVER.most);
    assert.ok(!never.there && !never.dataset.cover && !never.dataset.quiet);
  }
});

test('loading screen: with reduced motion it leaves as soon as the page has loaded', { skip }, () => {
  const v = visit({ calm: true });
  v.to(40);
  assert.ok(v.there);
  v.load();
  v.to(40);
  assert.ok(!v.there && !v.dataset.cover);
});

test('loading screen: no key works the page behind it, and every key works again when it leaves', { skip }, () => {
  const v = visit();
  for (const key of ['Tab', 'Enter', ' ', 'PageDown', 'End', 'ArrowRight']) assert.deepEqual(v.press(key), { held: true, stopped: true }, key);
  for (const key of ['1', '5', 'Escape']) assert.ok(v.press(key).stopped, `${key} does not reach the home page's set`);
  assert.deepEqual(v.press('r', { ctrlKey: true }), { held: false, stopped: false }, "the browser's own keys are left alone");
  v.load();
  v.to(COVER.least);
  assert.deepEqual(v.press('Tab'), { held: false, stopped: false });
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

test('set loaders: the logo runs only while the set loads, and not behind the loading screen', async (t) => {
  const page = { dataset: {} };
  const heard = [];
  globalThis.document = { documentElement: page, addEventListener: (type, f) => { if (type === 'cover:gone') heard.push(f); } };
  t.after(() => { delete globalThis.document; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { setWait } = await import('../../site/src/components/brand/loading/set-wait.js');
  const logo = { dataset: {} };
  const words = {};
  const root = { hidden: true, dataset: {}, querySelector: (s) => (s === '[data-words]' ? words : logo) };
  page.dataset.cover = 'up';
  const wait = setWait(root);
  assert.equal(logo.dataset.run, 'no');
  wait.show('Loading the set');
  assert.deepEqual([root.hidden, words.textContent, logo.dataset.run], [false, 'Loading the set', 'no'], 'behind the cover it holds still');
  delete page.dataset.cover;
  for (const f of heard) f();
  assert.equal(logo.dataset.run, 'yes');
  wait.say('Loading the set, 100%');
  wait.rest();
  assert.deepEqual([root.hidden, words.textContent, logo.dataset.run], [false, 'Loading the set, 100%', 'no'], 'the file is here: the context goes back');
  wait.hide();
  t.mock.timers.tick(300);
  assert.ok(root.hidden);
  wait.show('Again');
  wait.hide(); // a failure, with no rest() before it
  t.mock.timers.tick(300);
  assert.deepEqual([root.hidden, logo.dataset.run], [true, 'no']);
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
