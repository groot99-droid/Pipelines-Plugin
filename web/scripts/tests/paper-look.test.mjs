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
  '.stamp--ready', '.esc-tag--2d', '.works-kind--play', '.works-kind--download', '.t-level--error', // stamps and tags
  '.door__knob', '.t-list li::before', '.doors .sig-work', '.os-marks .is-here .os-mark__tag::before', // small marks and rules
  '.t-radios input:checked', ".t-btn[aria-pressed='true']", ".b-chip[aria-pressed='true']", '.ts-rows input:checked + label', ".ts-morebtn[aria-expanded='true']", // chosen
];

/** [selector, declarations] of every rule in the stylesheets and in the style blocks of the components. */
function rules() {
  const out = [];
  for (const p of walk(SRC, /\.(css|astro)$/)) {
    const text = readFileSync(p, 'utf8');
    const css = p.endsWith('.css') ? text : [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
    for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push([rel(SRC, p), m[1].trim(), m[2]]);
  }
  return out;
}

test('paper look: no stylesheet fills anything bigger than a button with a dark colour', () => {
  const all = rules();
  assert.ok(all.length > 400, `${all.length} rules read`);
  let inked = 0;
  for (const [file, selector, body] of all) {
    for (const [, value] of body.matchAll(/(?:^|[;\s])background(?:-color)?:\s*([^;]+)/g)) {
      const at = `${file}: ${selector} { background: ${value.trim()} }`;
      assert.doesNotMatch(value, /\bblack\b/, at);
      for (const [, hex] of value.matchAll(/#([0-9a-f]{3,8})\b/gi)) assert.ok(light(rgb(hex)) > 0.2, at);
      for (const [, r, g, b] of value.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)) assert.ok(light([+r, +g, +b]) > 0.2, at);
      // Stripes are drawn with a gradient of ink and paper. A plain fill is one token.
      if (!/^var\(--(fg|fg-2|ink|ink-2|line|sig-[a-z]+-ink|sig-text)\)/.test(value.trim())) continue;
      inked += 1;
      for (const s of selector.split(',').map((x) => x.trim())) {
        assert.ok(/:hover\b|:focus-visible\b/.test(s) || INKED.includes(s), `${at}: is "${s}" smaller than a button?`);
      }
    }
    assert.doesNotMatch(body, /text-shadow/, `${file}: ${selector} counts on a shadow to be read. Put the words on paper: var(--slip)`);
  }
  assert.ok(inked > 10, 'the check found the inked marks it knows');
});

test('paper look: the header lies above the page, not over it, and brings no plate', { skip }, () => {
  for (const p of pages) assert.doesNotMatch(readFileSync(p, 'utf8'), /slate--over|mlogo--plate/, rel(DIST, p));
});
