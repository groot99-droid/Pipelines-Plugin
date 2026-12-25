// The scroll movement (web/site/src/styles/fx.css), as far as it can be tested without a browser.
// What it looks like in one is the work of web/mockups/motion-check.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'site');
const SRC = join(SITE, 'src');
const DIST = join(SITE, 'dist');
const skip = existsSync(join(DIST, 'index.html')) ? false : 'the site is not built';

function walk(dir, want, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, want, out);
    else if (want.test(name)) out.push(p);
  }
  return out;
}

/** Every block of a stylesheet: what stands before its brace, the blocks it lies in, and its own declarations. */
function blocks(css) {
  const out = [];
  const open = [];
  let text = '';
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (ch === '{') {
      const at = Math.max(text.lastIndexOf(';'), -1);
      if (open.length) open.at(-1).body += text.slice(0, at + 1);
      const b = { head: text.slice(at + 1).trim().replace(/\s+/g, ' '), within: open.map((o) => o.head), body: '' };
      out.push(b); open.push(b); text = '';
    } else if (ch === '}') {
      open.pop().body += text; text = '';
    } else text += ch;
  }
  assert.equal(open.length, 0, 'the braces do not match');
  return out;
}
const props = (b) => b.body.split(';').map((d) => d.split(':')[0].trim()).filter(Boolean);

const css = readFileSync(join(SRC, 'styles', 'fx.css'), 'utf8');
const all = blocks(css);
const rules = all.filter((b) => !b.head.startsWith('@') && !b.within.some((w) => w.startsWith('@keyframes')));
const frames = all.filter((b) => b.within.some((w) => w.startsWith('@keyframes')));
const defined = new Set(rules.flatMap((b) => [...b.head.matchAll(/\.(fx-[a-z-]+)/g)].map((m) => m[1])));

test('motion: every rule lies inside the reduced-motion and the @supports guard', () => {
  assert.ok(rules.length > 15, `${rules.length} rules`);
  for (const b of [...rules, ...frames]) {
    assert.ok(b.within.includes('@media screen and (prefers-reduced-motion: no-preference)'), `${b.head}: not under the reduced-motion guard`);
    assert.ok(b.within.includes('@supports (animation-timeline: view())'), `${b.head}: not under the @supports guard`);
  }
});

test('motion: a timeline is in a ":root ..." rule of its own, apart from the animation shorthand', () => {
  const timed = rules.filter((b) => props(b).includes('animation-timeline'));
  assert.ok(timed.length >= 8, `${timed.length} timelines`);
  for (const b of timed) {
    assert.ok(b.head.startsWith(':root '), b.head);
    assert.ok(!props(b).includes('animation'), `${b.head}: the minifier folds the two into one, and browsers drop it`);
    assert.ok(props(b).includes('animation-range'), `${b.head}: no range`);
  }
  // Each animation that is started has keyframes.
  const named = new Set(all.filter((b) => b.head.startsWith('@keyframes')).map((b) => b.head.split(' ')[1]));
  for (const b of rules) for (const m of b.body.matchAll(/animation(?:-name)?:([^;]+)/g)) {
    for (const n of m[1].match(/fx-[a-z-]+/g) ?? []) assert.ok(named.has(n), `${b.head}: no keyframes ${n}`);
  }
});

test('motion: only what costs no layout moves, and nothing can rest blurred or faint', () => {
  const MAY = ['transform', 'font-weight', 'font-stretch', '--fx-s', '--fx-e'];
  for (const b of frames) for (const p of props(b)) assert.ok(MAY.includes(p), `${b.within.at(-1)} moves ${p}`);
  // The page rests wherever the visitor stops, so a blur or a fade that follows the page would rest there too.
  for (const b of all) for (const p of props(b)) assert.ok(!/filter|opacity/.test(p), `${b.head}: ${p}`);
  for (const p of walk(SRC, /\.astro$/)) assert.doesNotMatch(readFileSync(p, 'utf8'), /--rack/, `${p}: the blur it set is gone`);
});

test('motion: headings and names slide, by a quarter of their height and never past the margin of the page', () => {
  const far = 'min(max(0.25em, 10px), var(--margin))';
  const come = rules.filter((b) => b.head.includes('.fx-rack-in') && props(b).includes('transform'));
  assert.equal(come.length, 1);
  for (const c of ['.fx-rack,', '.fx-rack-in,', '.t-block > .t-h', '.b-end .t-h']) assert.ok(come[0].head.includes(c), c);
  assert.ok(come[0].body.includes(`translateX(calc(var(--fx-k) * ${far}))`), come[0].body);
  const go = frames.find((b) => b.within.at(-1) === '@keyframes fx-rack-out');
  assert.ok(go.body.includes(`translateX(${far})`), go.body);
  // A line that fills a phone's screen must not make the page wider while it is on its way.
  assert.ok(rules.some((b) => b.head === 'main' && /overflow-x:\s*clip/.test(b.body)));
});

test('motion: titles start from the finished title', () => {
  // The first keyframe is left out on purpose: then it is whatever the page says, and the first view is unchanged.
  for (const n of ['fx-squeeze', 'fx-squeeze-lens', 'fx-rack-out', 'fx-pan', 'fx-jump', 'fx-pull', 'fx-push', 'fx-door-leaf', 'fx-door-knob']) {
    const steps = frames.filter((b) => b.within.at(-1) === `@keyframes ${n}`).map((b) => b.head);
    assert.equal(steps.length, 1, n);
    assert.ok(['to', '50%'].includes(steps[0]), `${n}: ${steps}`);
  }
});

test('motion: the number and the name of a row share the timeline of the row', () => {
  const named = rules.find((b) => props(b).includes('view-timeline-name'));
  assert.ok(named, 'no rule names the timeline of a row');
  const name = /view-timeline-name:\s*(--[\w-]+)/.exec(named.body)[1];
  const users = rules.filter((b) => b.body.includes(`scroll(root), ${name}`));
  assert.equal(users.length, 1);
  for (const c of ['works-row__no', 'works-row__name', 'esc-row__no', 'esc-row__name']) assert.ok(users[0].head.includes(`.${c}`), c);
});

test('motion: the skip link lands on a title in its place, and a title that clips has room for the slide', () => {
  assert.ok(rules.some((b) => b.head.includes(':target .fx-rack-out') && /animation:\s*none/.test(b.body)));
  assert.ok(rules.some((b) => b.head === '.fx-late' && props(b).includes('overflow-clip-margin')));
});

test('motion: every section heading of the brush page slides in, and its bench, bar, filters and cards do not move', () => {
  const page = readFileSync(join(SRC, 'pages', 'tools', 'brushes', 'search.astro'), 'utf8');
  // The headings stand in the sections that fx.css names, in each of the rules that make the move.
  for (const m of page.matchAll(/<section class="([^"]*)"[^>]*>([\s\S]*?)<\/section>/g)) {
    if (/class="t-h"/.test(m[2])) assert.match(m[1], /\bt-block\b/);
    if (/<div>\s*<h2[^>]*class="t-h"/.test(m[2])) assert.match(m[1], /\bb-end\b/);
  }
  const heads = rules.filter((b) => b.head.includes('.t-block > .t-h'));
  assert.equal(heads.length, 3);
  for (const b of heads) assert.ok(b.head.includes('.b-end .t-h'), b.head);
  // One movement class on the page, on the title; and no rule of fx.css reaches another part of the page.
  assert.deepEqual([...page.matchAll(/(?<![\w-])fx-[a-z-]+/g)].map((m) => m[0]), ['fx-pull']);
  for (const b of rules) assert.doesNotMatch(b.head.replaceAll('.b-end .t-h', ''), /\.b-/);
});

test('motion: no page and no stylesheet uses an fx class that fx.css does not define', () => {
  let used = 0;
  for (const p of walk(SRC, /\.(astro|ts|js)$/)) {
    for (const m of readFileSync(p, 'utf8').matchAll(/class(?::list)?=(?:"([^"]*)"|\{([^\n]*?)\}(?=[ >]))/g)) {
      for (const c of (m[1] ?? m[2]).match(/(?<![\w-])fx-[a-z-]+/g) ?? []) { used += 1; assert.ok(defined.has(c), `${p}: ${c}`); }
    }
  }
  assert.ok(used > 20, `${used} uses`);
  for (const p of walk(join(SRC, 'styles'), /\.css$/)) {
    if (p.endsWith('fx.css')) continue;
    for (const m of readFileSync(p, 'utf8').matchAll(/\.(fx-[a-z-]+)/g)) assert.ok(defined.has(m[1]), `${p}: ${m[1]}`);
  }
});

test('motion: the build keeps the timelines, and the pages carry the moves', { skip }, () => {
  const built = walk(join(DIST, '_astro'), /\.css$/).map((p) => readFileSync(p, 'utf8')).join('\n');
  const want = rules.filter((b) => props(b).includes('animation-timeline')).length;
  assert.equal([...built.matchAll(/animation-timeline:(?!view\(\)\))/g)].length, want);
  for (const [page, classes] of Object.entries({
    'index.html': ['fx-rack', 'fx-cut'],
    'scenes/index.html': ['fx-squeeze', 'fx-rack-in', 'fx-cut'],
    'scenes/models/index.html': ['fx-squeeze', 'fx-rack-in'],
    'scenes/library/index.html': ['fx-squeeze', 'fx-rack-in'],
    'scenes/sets/ten-bells/index.html': ['fx-rack-out', 'fx-late', 'fx-push'],
    'esc-zine99/index.html': ['fx-pan', 'fx-rack-in', 'fx-cut'],
    'games/index.html': ['fx-jump', 'fx-rack-in', 'fx-cut'],
    'work/index.html': ['fx-pan', 'fx-rack-in', 'fx-cut'],
    'tools/index.html': ['fx-pull', 'fx-rack-in'],
    'tools/brushes/search/index.html': ['fx-pull', 'b-end', 't-h'],
    '404.html': ['fx-pull'],
  })) {
    const html = readFileSync(join(DIST, page), 'utf8');
    const has = new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)));
    for (const c of classes) assert.ok(has.has(c), `${page}: no ${c}`);
  }
});
