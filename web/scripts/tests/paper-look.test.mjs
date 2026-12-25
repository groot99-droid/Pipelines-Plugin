// One look: ink on paper. These tests fail when the dark "stage" comes back, in the built pages or in the stylesheets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'site');
const DIST = join(SITE, 'dist');
const SRC = join(SITE, 'src');
const PAPER = '#efeadd';
const skip = existsSync(join(DIST, 'index.html')) ? false : 'the site is not built';

function walk(dir, want, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, want, out);
    else if (want.test(name)) out.push(p);
  }
  return out;
}
const rel = (root, p) => relative(root, p).split(sep).join('/');
const pages = skip ? [] : walk(DIST, /\.html$/);
const tokens = readFileSync(join(SRC, 'styles', 'tokens.css'), 'utf8');

const channel = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const light = ([r, g, b]) => 0.2126 * channel(r / 255) + 0.7152 * channel(g / 255) + 0.0722 * channel(b / 255);
const rgb = (hex) => {
  const h = hex.length < 6 ? [...hex.slice(0, 3)].map((c) => c + c).join('') : hex;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
};

test('paper look: no built page is on the dark theme', { skip }, () => {
  assert.ok(pages.length > 100, `${pages.length} pages`);
  for (const p of pages) assert.doesNotMatch(readFileSync(p, 'utf8'), /data-theme/, rel(DIST, p));
});

test('paper look: the browser bar is paper on every page', { skip }, () => {
  assert.match(tokens, new RegExp(`--paper: ${PAPER};`));
  for (const p of pages) {
    const colours = [...readFileSync(p, 'utf8').matchAll(/<meta name="theme-color" content="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(colours, [PAPER], rel(DIST, p));
  }
});

test('paper look: the only dark tokens are inks', () => {
  const colours = [...tokens.matchAll(/--([a-z0-9-]+):\s*#([0-9a-f]{6})\b/gi)];
  assert.ok(colours.length > 10);
  for (const [, name, hex] of colours) {
    if (light(rgb(hex)) < 0.2) assert.match(name, /^ink(-2)?$|-ink$/, `--${name} is dark and is not an ink`);
  }
  assert.doesNotMatch(tokens, /data-theme|--set\b|--bone\b/);
  // The three grounds are paper with the grain, and the grain is off in print.
  for (const g of ['slip: var(--paper)', 'panel: var(--paper-2)', 'well: var(--paper-3)']) assert.ok(tokens.includes(`--${g} var(--grain);`), g);
  assert.match(tokens, /@media print \{ :root \{ --grain: none; \} \}/);
});

// What may be filled with ink: nothing bigger than a button. A new name here is a decision, so look at it first.
const INKED = [
  '::selection', '.skip', // the "skip to content" button
  '.esc-tag--2d', '.works-kind--play', '.works-kind--download', '.t-level--error', // tags
  '.door__knob', '.t-list li::before', '.os-marks .is-here .os-mark__tag::before', // small marks and rules
  '.t-radios input:checked', ".t-btn[aria-pressed='true']", ".b-chip[aria-pressed='true']", '.ts-rows input:checked + label', '.b-seg input:checked + span', ".ts-morebtn[aria-expanded='true']", // chosen
];
// Clapper stripes, ink and paper in turn, a few pixels high; and the small arrow of a select list.
const STRIPED = ['.slate__sticks', '.sc-slate::before', '.card__sticks', '.ts-stackpick select'];
// A bright tape colour used as an edge: a strip of tape, or the focus ring on a chosen cell filled with ink.
const TAPED = ['.sc-index__kind', '.ts-more > td', '.ts-rows input:checked:focus-visible + label', ".ts-morebtn[aria-expanded='true']:focus-visible"];
// Scripts that set a ground: the colour swatch of the catalogue search, whose colour is the thing it shows.
const PAINTERS = ['tools/ui-design/page.js'];

/** The value of a token: the name's declaration in tokens.css. The --tape of each section is checked where it is set. */
const token = (name) => tokens.match(new RegExp(`(?:^|[\\s;{])--${name}:\\s*([^;]+);`))?.[1];
/** A value with every token of tokens.css put in, and pictures from a file taken out. */
function inFull(value, depth = 0) {
  if (depth > 8) return value;
  const out = value.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, '').replace(/var\(--([a-z0-9-]+)(?:,[^()]*)?\)/g, (all, name) => (name === 'tape' ? '' : token(name) ?? all));
  return /var\(--/.test(out) && out !== value ? inFull(out, depth + 1) : out;
}
/** Why a ground is not paper, or ''. */
function darkness(value) {
  const v = inFull(value);
  for (const [, hex] of v.matchAll(/#([0-9a-f]{3,8})\b/gi)) if (light(rgb(hex)) <= 0.2) return `#${hex} is dark`;
  for (const [, r, g, b] of v.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)) if (light([+r, +g, +b]) <= 0.2) return `rgb ${r} ${g} ${b} is dark`;
  // These cannot be worked out here, so a ground is never written this way.
  return v.match(/\b(?:hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(|\b(?:black|navy|maroon|indigo|purple|canvastext|(?:dark|dim|midnight)[a-z]+)\b/i)?.[0] ?? '';
}
const GROUND = /(?:^|[;\s])(background(?:-color|-image)?|--[a-z0-9-]+):\s*([^;]+)/g;

/** [file, selector, declarations] of every rule in the stylesheets and in the style blocks of the components. */
function rules() {
  const out = [];
  for (const p of walk(SRC, /\.(css|astro)$/)) {
    const text = readFileSync(p, 'utf8');
    const css = p.endsWith('.css') ? text : [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push([rel(SRC, p), m[1].trim(), m[2]]);
  }
  return out;
}

/** What is wrong with the grounds of these rules, and which names of the two lists were met. */
function check(all) {
  const wrong = [], met = new Set();
  for (const [file, selector, body] of all) {
    for (const [, prop, value] of body.matchAll(GROUND)) {
      // The inks themselves are named in tokens.css; any other property there or elsewhere may become a ground.
      if (file === 'styles/tokens.css' && /^--(ink(-2)?|fg(-2)?|line|sig-[a-z]+-ink|sig-text|ring-ink)$/.test(prop)) continue;
      const why = darkness(value);
      if (!why) continue;
      for (const s of selector.split(',').map((x) => x.trim())) {
        if (/:hover\b|:focus-visible\b/.test(s) && !prop.startsWith('--')) continue;
        const list = /gradient\(/.test(value) ? STRIPED : INKED;
        if (list.includes(s) && !prop.startsWith('--')) met.add(s);
        else wrong.push(`${file}: ${s} { ${prop}: ${value.trim()} } ${why}`);
      }
    }
  }
  return { wrong, met };
}

test('paper look: no stylesheet fills anything bigger than a button with a dark colour', () => {
  const all = rules();
  assert.ok(all.length > 400, `${all.length} rules read`);
  const { wrong, met } = check(all);
  assert.deepEqual(wrong, [], 'is it smaller than a button?');
  assert.deepEqual([...INKED, ...STRIPED].filter((s) => !met.has(s)), [], 'names in the lists that no rule has any more');
  for (const [file, selector, body] of all) assert.doesNotMatch(body, /text-shadow/, `${file}: ${selector} counts on a shadow to be read. Put the words on paper: var(--slip)`);
});

test('paper look: the check of the stylesheets sees every way the black could come back', () => {
  for (const [selector, body] of [
    ['.x', '--bg: var(--ink); --fg: var(--paper); background: var(--bg)'], // how the dark blocks were made before
    ['.x', '--night: #0c0b09; background: var(--night)'],
    ['.sig-none', '--tape: var(--fg)'], // the thick black bars
    ['.x', 'background: var(--ink)'], ['.x', 'background-color: #14120e'], ['.x', 'background: rgb(0 0 0 / .8)'],
    ['.x', 'background: linear-gradient(var(--ink), var(--paper))'], ['.x', 'background: color-mix(in srgb, var(--ink) 80%, white)'],
    ['.x', 'background: black'], ['.x', 'background: darkslategray'], ['.x', 'background: oklch(20% 0 0)'], ['.x:hover', '--bg: var(--ink)'],
  ]) assert.equal(check([['x.css', selector, body]]).wrong.length, 1, `${selector} { ${body} }`);
  for (const body of ['background: var(--slip)', 'background: var(--panel)', 'background: var(--tape)', 'background: none', '--tape: var(--hair)', '--logo-w: 92px']) assert.deepEqual(check([['x.css', '.x', body]]).wrong, [], body);
});

test('paper look: a tape colour is a ground, never a word, a ring or an edge on paper', () => {
  const met = new Set();
  for (const [file, selector, body] of rules()) {
    for (const [, prop, value] of body.matchAll(/(?:^|[;\s])((?:text-decoration-)?color|outline(?:-color)?|border(?:-[a-z]+)*):\s*([^;]+)/g)) {
      if (!/var\(--(?:tape|sig-(?!text)[a-z]+(?!-ink)\b)\)/.test(value)) continue;
      assert.ok(TAPED.includes(selector), `${file}: ${selector} { ${prop}: ${value.trim()} } is under 3:1 on paper. Use the "-ink" colour`);
      met.add(selector);
    }
  }
  assert.deepEqual(TAPED.filter((s) => !met.has(s)), []);
});

// Every ground of tape. Secondary ink is only 3:1 on some tapes, so words on a tape are full ink.
// Tapes with words: the ground, then the rules that make its words ink (its own colour, and any part that is secondary elsewhere).
const WORDS_ON_TAPE = {
  '.door': ['.door'], // its number is secondary ink, and stays on the paper leaf: the leaf opens by a tenth, at the other side
  '.t-go': ['.t-go'],
  '.ts-go': ['.ts-go'],
  '.t-btn--go': ['.t-btn'],
  '.esc-pick__go': ['.esc-pick__go'],
  '.t-drop.is-over': ['.t-drop.is-over, .t-drop.is-over :is(.t-lab, .t-hint)'],
  '.os-next:hover, .os-back:hover': ['.os-next', '.os-back'],
  '.os-marks .is-here .os-mark__tag': ['.os-marks .is-here .os-mark__tag', '.os-marks .is-here .os-mark__tag b'],
  "#stops button[aria-current='true']": ['#stops button'], // the two lab pages of the set
};
// Strips and marks of tape that hold no words. A ::before or ::after with an empty content is one too.
const BARE_TAPE = ['.slate__tape', '.os-mark__dot', '.sc-board__tape', '.card__tape', '.t-form--browser::before',
  '.sc-blend__bar progress::-webkit-progress-value', '.sc-blend__bar progress::-moz-progress-bar'];

/** What is wrong with the words on the tapes of these rules, and which grounds were met. */
function tapes(all) {
  const wrong = [], met = new Set();
  for (const [file, selector, body] of all) {
    if (!/(?:^|[;\s])background(?:-color|-image)?:[^;]*var\(--(?:tape|sig-(?!text)[a-z]+(?!-ink)\b)\)/.test(body)) continue;
    if (/::(before|after)$/.test(selector) && /content: ''/.test(body)) continue;
    met.add(selector);
    if (BARE_TAPE.includes(selector)) continue;
    const words = WORDS_ON_TAPE[selector];
    if (!words) { wrong.push(`${file}: ${selector} is a new ground of tape. Has it words, and are they all ink?`); continue; }
    for (const w of words) {
      const colours = all.filter(([f, s]) => s === w && (f === file || !w.startsWith('#'))).flatMap(([, , b]) => [...b.matchAll(/(?:^|[;\s])color:\s*([^;]+)/g)].map((m) => m[1].trim()));
      if (!colours.length || colours.some((c) => !/^var\(--(ink|fg)\)$/.test(c))) wrong.push(`${file}: ${w} { color: ${colours.join(', ') || 'none'} } is on tape and is not ink`);
    }
  }
  return { wrong, met };
}

test('paper look: words on a tape are full ink, never secondary ink', () => {
  const { wrong, met } = tapes(rules());
  assert.deepEqual(wrong, []);
  assert.deepEqual([...Object.keys(WORDS_ON_TAPE), ...BARE_TAPE].filter((s) => !met.has(s)), [], 'names in the lists that no rule has any more');
  // The check sees a new ground, a colour that is not ink, and a colour that is missing.
  for (const all of [
    [['x.css', '.new', 'background: var(--tape)']], [['x.css', '.new', 'background: var(--sig-lot); color: var(--fg-2)']],
    [['x.css', '.t-go', 'background: var(--tape); color: var(--fg-2)']], [['x.css', '.t-go', 'background: var(--tape)']],
  ]) assert.equal(tapes(all).wrong.length, 1, JSON.stringify(all));
});

test('paper look: the lab page of the set opens with a file that every set has', () => {
  for (const page of ['index', 'embed']) assert.match(readFileSync(join(SRC, 'pages', 'lab', 'set', `${page}.astro`), 'utf8'), /q\.get\('size'\) : '2048q16';/, page);
});

test('tool pages: a long command cannot push the table of jobs past the window', () => {
  assert.ok(rules().some(([, s, body]) => s === '.t-jobs' && /table-layout: fixed/.test(body)));
});

test('paper look: no dark ground written into a page or set by a script', { skip }, () => {
  for (const p of pages) {
    for (const [, style] of readFileSync(p, 'utf8').matchAll(/\sstyle="([^"]*)"/g)) {
      for (const [, prop, value] of style.matchAll(GROUND)) assert.equal(darkness(value), '', `${rel(DIST, p)}: ${prop}: ${value}`);
    }
  }
  for (const p of walk(SRC, /\.(astro|js|ts)$/)) {
    if (PAINTERS.includes(rel(SRC, p))) continue;
    assert.doesNotMatch(readFileSync(p, 'utf8'), /\.style\.background|setProperty\(\s*['"]--(?:bg|fg|slip|panel|well|paper|tape)/, rel(SRC, p));
  }
});

test('paper look: a focus ring shows on what is chosen or inked', () => {
  const has = (selector, want) => assert.ok(rules().some(([, s, body]) => s === selector && want.test(body)), `${selector} ${want}`);
  // The chosen list has an ink edge of 2 px. The ring, 3 px wide, must leave paper between the two.
  has('.ts-lists input:checked + label', /inset 0 0 0 2px/);
  has('.ts-lists input:checked:focus-visible + label', /outline-offset: -8px/);
  for (const s of ['.ts-go', '.ts-morebtn', '.mpause']) has(`${s}:hover:focus-visible`, /outline-color: var\(--paper\)/);
});

test('paper look: a clip waits without the black fade of the browser, and still plays with scripts off', { skip }, () => {
  const page = readFileSync(join(SRC, 'pages', 'scenes', 'sets', '[slug].astro'), 'utf8');
  assert.match(page, /video\.controls = false;/);
  assert.match(page, /const fail = [^\n]*video\.controls = true;/, 'the controls come back when a clip fails');
  const clips = pages.flatMap((p) => [...readFileSync(p, 'utf8').matchAll(/<figure class="sc-clip[\s\S]*?<video([^>]*)>/g)].map((m) => [rel(DIST, p), m[1]]));
  assert.ok(clips.length > 0);
  for (const [p, attrs] of clips) assert.match(attrs, /\scontrols\b/, p);
});

test('paper look: a table caption keeps the style of its lower edge, for phones draw that edge alone', () => {
  const caption = rules().find(([, s]) => s === '.sheet caption')[2];
  assert.match(caption, /border-bottom-width: 0/);
  assert.doesNotMatch(caption, /border-bottom: 0/);
});

test('paper look: the header lies above the page, not over it, and brings no plate', { skip }, () => {
  for (const p of pages) assert.doesNotMatch(readFileSync(p, 'utf8'), /slate--over|mlogo--plate/, rel(DIST, p));
});
