// Tests for the browser port of the print preflight (web/site/src/tools/preflight/check.js).
//
//   node --test web/scripts/tests/preflight.test.mjs
//
// The first group ports the cases of the graphic-design tool's own tests, one for one.
// The second runs the Python original on the same layouts and compares every finding,
// message included. It is skipped when Python is not on the path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, ppiAt } from '../../site/src/tools/preflight/check.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, '..', '..', '..', 'plugins', 'graphic-design', 'catalog', 'scripts');

const codes = (spec, level = null) =>
  new Set(check(spec).filter((f) => level === null || f.level === level).map((f) => f.code));
const sorted = (set) => [...set].sort();

const CLEAN = {
  trim_mm: [210, 297], bleed_mm: 3, safe_mm: 5, colour_mode: 'CMYK', total_ink_pct: 280,
  min_text_pt: 8, min_stroke_pt: 0.5, fonts: [{ name: 'A', embedded: true }],
  images: [{ name: 'h.jpg', px: [2480, 3508], placed_mm: [210, 297] }], pdf_standard: 'PDF/X-4',
};
const EVERY_RULE = {
  bleed_mm: 0, safe_mm: 1, colour_mode: 'RGB', total_ink_pct: 340, min_text_pt: 4,
  min_stroke_pt: 0.1, fonts: [{ name: 'X', embedded: false }],
  images: [{ name: 'low.jpg', px: [600, 400], placed_mm: [210, 140] }], pdf_standard: 'PDF/A',
};

// ---- The tool's own cases -------------------------------------------------------------

test('a clean layout has no errors or warnings', () => {
  const levels = new Set(check(CLEAN).map((f) => f.level));
  assert.equal(levels.has('error'), false);
  assert.equal(levels.has('warn'), false);
});

test('each rule fires', () => {
  assert.deepEqual(sorted(codes(EVERY_RULE, 'error')), ['bleed', 'fonts', 'hairline', 'image-resolution']);
  assert.deepEqual(sorted(codes(EVERY_RULE, 'warn')), ['colour-mode', 'ink-limit', 'pdf-standard', 'safe-zone', 'text-size']);
});

test('missing keys are not checked, not passed', () => {
  const findings = check({});
  assert.ok(findings.length > 0);
  assert.ok(findings.every((f) => f.level === 'info'));
});

test('image resolution is measured at placed size', () => {
  const low = { images: [{ name: 'a', px: [1000, 1000], placed_mm: [254, 254] }] }; // 100 ppi
  assert.ok(codes(low, 'error').has('image-resolution'));
  const ok = { images: [{ name: 'a', px: [3000, 3000], placed_mm: [254, 254] }] }; // about 300 ppi
  assert.equal(codes(ok).has('image-resolution'), false);
});

test('large format accepts lower ppi', () => {
  const spec = { target: 'large-format', images: [{ name: 'a', px: [1500, 1500], placed_mm: [254, 254] }] }; // 150 ppi
  assert.equal(codes(spec, 'error').has('image-resolution'), false);
});

test('a bad target is an input error', () => {
  assert.throws(() => check({ target: 'web' }), /target must be one of \['large-format', 'print'\]/);
});

// ---- Cases of this port ---------------------------------------------------------------

test('the measured resolution is the smaller of the two directions', () => {
  assert.equal(Math.round(ppiAt([3000, 1000], [254, 254])), 100);
});

test('an image without sizes is a warning, not a crash', () => {
  for (const image of [{ name: 'a' }, { name: 'a', px: [10, 10] }, { name: 'a', px: [10], placed_mm: [1, 1] }, { name: 'a', px: [10, 10], placed_mm: [0, 10] }, { px: ['x', 1], placed_mm: [1, 1] }]) {
    const f = check({ images: [image] }).filter((x) => x.code === 'images');
    assert.equal(f.length, 1);
    assert.equal(f[0].level, 'warn');
  }
});

test('nothing in a message says the file is ready for print', () => {
  for (const spec of [CLEAN, EVERY_RULE, {}]) {
    for (const f of check(spec)) assert.doesNotMatch(f.message, /print-?ready|ready (to|for) print/i);
  }
});

// ---- The Python original, finding for finding -----------------------------------------

const LAYOUTS = [
  {},
  CLEAN,
  EVERY_RULE,
  { target: 'large-format', bleed_mm: 2.5, safe_mm: 9, images: [{ name: 'banner.png', px: [3000, 900], placed_mm: [2000, 600] }] },
  { target: 'large-format', safe_mm: 10, images: [{ name: 'a', px: [1500, 1500], placed_mm: [254, 254] }, { name: 'b', px: [900, 900], placed_mm: [254, 254] }] },
  { bleed_mm: 3, safe_mm: 3, colour_mode: 'rgb', total_ink_pct: 300, min_text_pt: 6, min_stroke_pt: 0.25 },
  { bleed_mm: 2.99, safe_mm: 2.5, colour_mode: 'cmyk', total_ink_pct: 300.5, min_text_pt: 5.5, min_stroke_pt: 0.2 },
  { fonts: [], images: [] },
  { fonts: [{ name: 'Inter', embedded: true }, { embedded: false }, { name: 'Lora' }, { name: 'Zero', embedded: 0 }, { name: 'One', embedded: 1 }] },
  { images: [{ name: 'half.jpg', px: [1505, 1505], placed_mm: [254, 254] }, { name: 'half2.jpg', px: [1515, 1515], placed_mm: [254, 254] }, { name: 'warn.jpg', px: [2000, 2000], placed_mm: [254, 254] }] },
  { images: [{ name: 'nosize' }, { px: [10, 10] }, { name: 'zero', px: [10, 10], placed_mm: [0, 10] }, { name: 'short', px: [10], placed_mm: [10, 10] }, { name: 'text', px: ['a', 10], placed_mm: [10, 10] }] },
  { pdf_standard: 'pdf/x-1a' },
  { pdf_standard: 'PDF / X-4' },
  { pdf_standard: 'PDF 1.7' },
  { pdf_standard: 4 },
  { colour_mode: 'Greyscale', total_ink_pct: 0, min_text_pt: 0, min_stroke_pt: 0 },
];

function pythonFindings() {
  const program = [
    'import json, sys',
    'sys.path.insert(0, sys.argv[1])',
    'import preflight',
    'print(json.dumps([preflight.check(s) for s in json.load(sys.stdin)]))',
  ].join('\n');
  for (const exe of ['python', 'python3', 'py']) {
    const run = spawnSync(exe, ['-I', '-c', program, SCRIPTS], { input: JSON.stringify(LAYOUTS), encoding: 'utf8', timeout: 30000 });
    if (run.status === 0 && run.stdout.trim().startsWith('[')) return JSON.parse(run.stdout);
  }
  return null;
}

test('the port gives the same findings as the Python original', (t) => {
  if (!existsSync(join(SCRIPTS, 'preflight.py'))) return t.skip('the Python original is not in this checkout');
  const expected = pythonFindings();
  if (!expected) return t.skip('Python is not on the path');
  assert.equal(expected.length, LAYOUTS.length);
  LAYOUTS.forEach((spec, i) => {
    assert.deepEqual(check(spec), expected[i], `layout ${i}: ${JSON.stringify(spec)}`);
  });
});
