// The browser search of the ui-design catalogue must answer exactly as the Python tool does.
//
//   node --test web/scripts/tests/ui-design-parity.test.mjs
//
// For every query below, the Python tool (plugins/ui-design/catalog/scripts/core.py, called
// through ui_design_parity_helper.py) and the JavaScript port (web/site/src/tools/ui-design)
// are run on the same input. They must return the same rows in the same order, the same count,
// the same decision to abstain and the same reason, the same near words offered when nothing
// is found, and scores equal to six decimal places.
//
// Queries: the tool's own 68 domain and stack cases (relevance-cases.json), then a generated
// set (single words, phrases, misspellings, empty and nonsense text, accents, non-Latin
// scripts, odd white space), each run in all 12 domains and all 22 stacks, then every style
// and landing pattern asked for by each of its names, and identifiers taken from the stack data.
//
// Without Python 3 the comparisons are skipped with a message; the data check still runs.
// UI_DESIGN_PYTHON=<command> names the interpreter to use.
// UPDATE_CASEFOLD=1 rewrites casefold-table.js from the Python on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import {
  DOMAINS, DOMAIN_KEYS, STACKS, STACK_COLS, STACK_CURRENT_VERSIONS, STACK_QUERY_NAMES, LEGACY_ONLY_STACKS,
  SEARCH_THRESHOLDS, STACK_THRESHOLD, STOPWORDS, SYNONYMS, DOMAIN_QUERY_REWRITES, DOMAIN_KEYWORDS, MAX_RESULTS,
  keptColumns,
} from '../../site/src/tools/ui-design/config.js';
import { makeTable } from '../../site/src/tools/ui-design/table.js';
import { searchDomain, searchStack } from '../../site/src/tools/ui-design/search.js';
import { tokenize } from '../../site/src/tools/ui-design/bm25.js';
import { W, S, casefold, pyLower } from '../../site/src/tools/ui-design/pytext.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const TOOL = join(REPO, 'plugins', 'ui-design', 'catalog', 'scripts');
const DATA = join(REPO, 'web', 'site', 'src', 'data', 'tools', 'ui-design');
const PORT = join(REPO, 'web', 'site', 'src', 'tools', 'ui-design');
const HELPER = join(HERE, 'ui_design_parity_helper.py');

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const payloads = new Map();
const tables = new Map();
function payload(name) {
  if (!payloads.has(name)) payloads.set(name, readJson(join(DATA, `${name}.json`)));
  return payloads.get(name);
}
function table(name) {
  if (!tables.has(name)) tables.set(name, makeTable(payload(name)));
  return tables.get(name);
}

// ---- find Python 3 ----
function findPython() {
  // UI_DESIGN_PYTHON names the one interpreter to try, for example to test the skip.
  const tries = process.env.UI_DESIGN_PYTHON ? [[process.env.UI_DESIGN_PYTHON, []]] : [['python', []], ['python3', []], ['py', ['-3']]];
  for (const [cmd, pre] of tries) {
    const r = spawnSync(cmd, [...pre, '--version'], { encoding: 'utf8', timeout: 20000 });
    if (r.status === 0 && /Python 3\./.test(`${r.stdout}${r.stderr}`)) return { cmd, pre, version: `${r.stdout}${r.stderr}`.trim() };
  }
  return null;
}
const python = findPython();
const SKIP = python ? false : 'Python 3 was not found on this machine: the comparison with the Python tool did not run';

// ---- the queries ----
const fixture = readJson(join(TOOL, 'tests', 'fixtures', 'relevance-cases.json'));
const fixtureCases = fixture.cases.filter((c) => c.mode === 'domain' || c.mode === 'stack');

const GENERATED = [
  // single words
  'minimal', 'dashboard', 'glassmorphism', 'serif', 'button', 'animation', 'accessibility', 'ecommerce', 'dark',
  'contrast', 'loading', 'form', 'navigation', 'chart', 'healthcare', 'fintech', 'monospace', 'handwriting',
  'icon', 'hydration', 'react', 'state', 'image',
  // phrases
  'dark mode dashboard for fintech', 'landing page with testimonials and pricing',
  'font pairing for a luxury brand', 'bar chart comparing categories', 'scroll reveal animation',
  'keyboard focus visible', 'e-commerce checkout sign-up', 'colour palette for a wellness spa',
  'Q&A support page', 'UX/UI a11y nav', 'UPPER CASE MINIMALISM', 'Swiss Style', 'list rendering performance',
  'server components data fetching', 'the and for', 'time series trend over months',
  // words that route or are rewritten in one domain
  'ux for forms', 'wcag contrast', 'usability', 'typography for headings', 'testimonial section',
  'gsap timeline', 'scrolltrigger pin', 'nextjs image', 'usecallback deps', 'useeffect cleanup', 'aria label',
  'outline focus ring', 'autocomplete field', 'lucide home icon', 'phosphor arrow', 'semantic html',
  // versions, migration and legacy wording for the stacks
  'react 17 class components', 'next.js 12 pages router', 'three r150 geometry', 'threejs r190',
  'upgrade to react 19', 'migrate from vue 2', 'legacy lifecycle', 'deprecated api instead',
  'angular v14 modules', 'tailwind css 3 config', 'flutter 2 null safety', 'ios 15 navigation',
  'compose 1.2 state', 'nuxt ui 2 forms', 'react-native 0.60 bridge', 'laravel (9) routes', 'svelte@4 stores',
  'radix asChild trigger', 'base ui dialog', 'react aria button', 'brand new app', 'new project setup',
  // misspellings
  'glasmorphism', 'accesibility', 'dashbord', 'typografy', 'neumorfism', 'animaton', 'navgation',
  // empty and nonsense
  '', ' ', '   \t ', 'zzzzqqqq', 'xkcd plugh xyzzy', '!!!', 'a', '12345', '#ff5a1f', '-', '()[]{}.*+?^$|\\',
  // accents, other scripts, unusual characters
  'café menu', 'Straße', 'naïve résumé', 'glaßmorphism', 'MINIMALIſM', '日本語 フォント', '汉字 字体',
  'кириллица шрифт', 'العربية خط', 'ελληνικά', '한국어 글꼴', 'devanagari देवनागरी', 'İstanbul', 'ΣΊΣΥΦΟΣ',
  'ﬁne ﬂow', 'e\u0301cole', '１２３ ｆｕｌｌｗｉｄｔｈ', 'emoji 🎨 palette', 'tab\tseparated\nlines', 'nbsp\u00a0space',
  'zero\u200bwidth', '\ufeffbom start', 'x\u001fy unit', 'cyrillic кириллица font', 'arabic font', 'thai ไทย',
  'react １７', 'vue ٢',
];

/** Every name a style or a landing pattern answers to, plus a few changed forms of it. */
function identityQueries() {
  const out = [];
  for (const [domain, fields] of [['style', ['Style ID', 'Style Category', 'Aliases']], ['landing', ['Pattern ID', 'Pattern Name', 'Aliases']]]) {
    const t = table(domain);
    t.rows.forEach((_, id) => {
      for (const f of fields) {
        for (const v of (f === 'Aliases' ? t.cell(id, f).split('|') : [t.cell(id, f)])) {
          const name = v.trim();
          if (!name) continue;
          out.push({ op: 'domain', domain, query: name });
          if (id % 4 === 0) out.push({ op: 'domain', domain, query: `  ${name.toUpperCase()} ` });
          if (id % 5 === 0) out.push({ op: 'domain', domain, query: `a ${name} style for a banking app` });
        }
      }
    });
  }
  return out;
}

/** Long identifiers found in the stack data, asked for on their own. */
function identifierQueries() {
  const out = [];
  for (const stack of STACKS) {
    const t = table(`stack-${stack}`);
    const seen = new Set();
    t.rows.forEach((_, id) => {
      for (const f of ['Guideline', 'Code Good', 'Code Bad']) {
        for (const m of t.cell(id, f).matchAll(/[A-Za-z_][A-Za-z0-9_]{6,}/g)) {
          if (seen.size < 8 && !seen.has(m[0])) {
            seen.add(m[0]);
            out.push({ op: 'stack', stack, query: m[0] });
          }
        }
      }
    });
  }
  return out;
}

const ops = [];
const groups = []; // { name, from, to } over ops
function group(name, list) {
  groups.push({ name, from: ops.length, to: ops.length + list.length });
  ops.push(...list);
}
for (const c of fixtureCases) {
  const base = c.mode === 'stack' ? { op: 'stack', stack: c.stack, query: c.query } : { op: 'domain', domain: c.domain, query: c.query };
  group(`fixture ${c.id}`, [{ ...base, n: MAX_RESULTS }, { ...base, n: 20 }]);
}
for (const q of GENERATED) {
  group(`generated ${JSON.stringify(q)}`, [
    ...DOMAIN_KEYS.map((domain) => ({ op: 'domain', domain, query: q, n: 5 })),
    ...STACKS.map((stack) => ({ op: 'stack', stack, query: q, n: 5 })),
  ]);
}
group('every style and landing name', identityQueries().map((o) => ({ ...o, n: 3 })));
group('identifiers from the stack data', identifierQueries().map((o) => ({ ...o, n: 3 })));

const STRINGS = [...GENERATED, 'Q&A e-commerce Dark-Mode SIGN-UP colours behaviour', 'ΟΔΟΣ ΌΣΟΣ Σ', 'ǅ ǈ ǋ ß ẞ ŉ', 'İI ıi', 'x_y 3d ui a b'];

// ---- one run of the Python tool for everything ----
let answers = null;
let extra = null;
let pythonError = null;
if (python) {
  const request = {
    ops: [
      ...ops,
      {
        op: 'tables',
        domains: Object.fromEntries(DOMAIN_KEYS.map((d) => [d, keptColumns(DOMAINS[d]).filter((c) => c !== 'Licence')])),
        stacks: STACKS,
        stack_columns: keptColumns(STACK_COLS),
      },
      { op: 'text' },
      { op: 'strings', strings: STRINGS },
    ],
  };
  const r = spawnSync(python.cmd, [...python.pre, HELPER, TOOL], {
    input: JSON.stringify(request),
    timeout: 540000,
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (r.status !== 0 || r.error) {
    pythonError = `the Python helper failed (${r.error ? r.error.message : `exit ${r.status}`}): ${String(r.stderr || '').slice(-2000)}`;
  } else {
    const all = JSON.parse(r.stdout.toString('utf8')).answers;
    answers = all.slice(0, ops.length);
    extra = { tables: all[ops.length], text: all[ops.length + 1], strings: all[ops.length + 2] };
  }
}

const sixDp = (x) => (x === null || x === undefined ? null : Number(x).toFixed(6));

function runJs(op) {
  return op.op === 'stack'
    ? searchStack(table(`stack-${op.stack}`), op.query, op.stack, op.n)
    : searchDomain(table(op.domain), op.query, op.domain, op.n);
}

/** Differences between the tool's answer and the port's, as short lines; empty when they agree. */
function differences(op, py) {
  const js = runJs(op);
  const where = `${op.op === 'stack' ? `stack ${op.stack}` : `domain ${op.domain}`}, n=${op.n}`;
  if (py.error) return [`${where}: Python: ${py.error}`];
  if (js.error) return [`${where}: JavaScript: ${js.error}`];
  const out = [];
  const same = (label, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${where}: ${label}: Python ${JSON.stringify(a)}, JavaScript ${JSON.stringify(b)}`);
  };
  same('count', py.count, js.count);
  same('row ids', py.ids, js.results.map((r) => r.id));
  same('scores', py.scores.map(sixDp), js.results.map((r) => sixDp(r.score)));
  same('abstained', py.abstained, js.abstained);
  same('reason', py.reason, js.reason);
  same('redirect', py.redirect ?? null, js.redirect ?? null);
  same('suggestions', py.suggestions ?? [], js.suggestions ?? []);
  if (py.reason !== 'empty-data') {
    same('search query', py.search_query, js.searchQuery);
    same('rewrites', py.rewrites, js.rewrites);
    if (py.top_score !== undefined && py.top_score !== null) same('top score', sixDp(py.top_score), sixDp(js.topScore));
    if (py.coverage !== undefined && py.coverage !== null) same('coverage', sixDp(py.coverage), sixDp(js.coverage));
    same('rows matched', py.matched, js.matched);
  }
  return out;
}

// ---- tests ----
test('the data files are what the build script writes today', () => {
  const r = spawnSync(process.execPath, [join(REPO, 'web', 'scripts', 'build-ui-design-data.mjs'), '--check'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('Python 3 is present', { skip: SKIP }, () => {
  assert.equal(pythonError, null, pythonError || '');
  assert.equal(answers.length, ops.length);
});

const needPython = { skip: SKIP || (pythonError ? 'the Python helper failed, see the test above' : false) };

test('the data files hold the same cells as the CSV files Python reads', needPython, () => {
  const digest = (name, columns) => {
    const p = payload(name);
    const t = table(name);
    const h = createHash('sha256');
    p.rows.forEach((_, id) => {
      h.update(columns.map((c) => t.cell(id, c)).join('\u001f'), 'utf8');
      h.update('\u001e');
    });
    return { rows: p.rows.length, sha256: h.digest('hex') };
  };
  for (const d of DOMAIN_KEYS) {
    assert.deepEqual(digest(d, keptColumns(DOMAINS[d]).filter((c) => c !== 'Licence')), extra.tables.domains[d], `domain ${d}`);
  }
  for (const s of STACKS) assert.deepEqual(digest(`stack-${s}`, keptColumns(STACK_COLS)), extra.tables.stacks[s], `stack ${s}`);
});

test('the tables in config.js equal the tool\'s', needPython, () => {
  const t = extra.tables;
  assert.deepEqual([...DOMAIN_KEYS].sort(), [...t.domain_list].sort());
  assert.deepEqual(STACKS, t.stack_list);
  assert.equal(MAX_RESULTS, t.max_results);
  for (const d of DOMAIN_KEYS) {
    assert.deepEqual(DOMAINS[d].searchCols, t.search_cols[d], `search columns of ${d}`);
    assert.deepEqual(
      [SEARCH_THRESHOLDS[d].minScore, SEARCH_THRESHOLDS[d].minMargin, SEARCH_THRESHOLDS[d].minCoverage],
      [t.floors[d].min_score, t.floors[d].min_margin, t.floors[d].min_coverage], `floors of ${d}`,
    );
  }
  assert.deepEqual(STACK_COLS.searchCols, t.stack_search_cols);
  assert.deepEqual([STACK_THRESHOLD.minScore, STACK_THRESHOLD.minMargin, STACK_THRESHOLD.minCoverage],
    [t.stack_threshold.min_score, t.stack_threshold.min_margin, t.stack_threshold.min_coverage]);
  assert.deepEqual([...STOPWORDS].sort(), t.stopwords);
  assert.deepEqual(SYNONYMS, t.synonyms);
  assert.deepEqual(Object.keys(SYNONYMS), Object.keys(t.synonyms), 'the order of the synonyms');
  assert.deepEqual(DOMAIN_QUERY_REWRITES, t.rewrites);
  const { product, ...keywords } = DOMAIN_KEYWORDS;
  assert.deepEqual(product, []);
  assert.deepEqual(keywords, t.keywords);
  assert.deepEqual(STACK_CURRENT_VERSIONS, t.stack_versions);
  assert.deepEqual(LEGACY_ONLY_STACKS, t.legacy_only);
  // The names are regular expressions; the port writes "[\s-]" as "(?:\s|-)".
  const names = Object.fromEntries(Object.entries(STACK_QUERY_NAMES).map(([k, v]) => [k, v.replace('(?:\\s|-)', '[\\s-]')]));
  assert.deepEqual(names, t.stack_names);
});

test('word characters, white space and case folding follow Python', needPython, () => {
  const inRanges = (ranges) => {
    const set = new Uint8Array(0x110000);
    for (const [a, b] of ranges) set.fill(1, a, b + 1);
    return set;
  };
  const pyWord = inRanges(extra.text.word);
  const pySpace = inRanges(extra.text.space);
  const unassigned = inRanges(extra.text.unassigned);
  const reWord = new RegExp(`^[${W}]$`, 'u');
  const reSpace = new RegExp(`^[${S}]$`, 'u');
  const fold = new Map(Object.entries(extra.text.casefold).map(([k, v]) => [parseInt(k, 16), v]));

  if (process.env.UPDATE_CASEFOLD === '1') {
    const body = [...fold].sort((a, b) => a[0] - b[0])
      .filter(([cp, v]) => String.fromCodePoint(cp).toLowerCase() !== v)
      .map(([cp, v]) => `${cp.toString(16)}=${[...v].map((c) => c.codePointAt(0).toString(16)).join('+')}`).join(' ');
    writeFileSync(join(PORT, 'casefold-table.js'),
      `// Generated from Python str.casefold() (Unicode ${extra.text.unicode}) by web/scripts/tests/ui-design-parity.test.mjs\n` +
      '// (run it with UPDATE_CASEFOLD=1). Do not edit by hand.\n//\n' +
      '// One entry per character whose Python case folding differs from its lower case:\n' +
      '// "<code point>=<folded code points joined by +>", all in hexadecimal.\n' +
      `export const CASEFOLD_SOURCE =\n  '${body}';\n`);
  }

  const bad = { word: [], space: [], fold: [] };
  let later = 0; // characters this JavaScript knows and this Python does not
  for (let cp = 0; cp < 0x110000; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const ch = String.fromCodePoint(cp);
    if (unassigned[cp]) { if (reWord.test(ch)) later++; continue; }
    if (reWord.test(ch) !== Boolean(pyWord[cp])) bad.word.push(cp.toString(16));
    if (reSpace.test(ch) !== Boolean(pySpace[cp])) bad.space.push(cp.toString(16));
    const want = fold.has(cp) ? fold.get(cp) : null;
    if (want !== null && casefold(ch) !== want) bad.fold.push(cp.toString(16));
  }
  assert.deepEqual(bad.space, [], 'white space');
  assert.deepEqual(bad.fold, [], 'case folding');
  assert.deepEqual(bad.word, [], 'word characters');
  if (later) console.log(`note: ${later} word characters are newer than this Python's Unicode ${extra.text.unicode}; they were not compared`);
});

test('lower case, case folding and tokens of sample strings', needPython, () => {
  STRINGS.forEach((s, i) => {
    assert.equal(pyLower(s), extra.strings.lower[i], `lower of ${JSON.stringify(s)}`);
    assert.equal(casefold(s), extra.strings.casefold[i], `casefold of ${JSON.stringify(s)}`);
    assert.deepEqual(tokenize(s), extra.strings.tokens[i], `tokens of ${JSON.stringify(s)}`);
  });
});

let compared = 0;
let agreed = 0;
for (const g of groups) {
  test(g.name, needPython, () => {
    const diffs = [];
    for (let i = g.from; i < g.to; i++) {
      compared++;
      const d = differences(ops[i], answers[i]);
      if (d.length) diffs.push(...d.map((line) => `${JSON.stringify(ops[i].query)} ${line}`));
      else agreed++;
    }
    assert.equal(diffs.length, 0, `\n${diffs.slice(0, 12).join('\n')}${diffs.length > 12 ? `\n... and ${diffs.length - 12} more` : ''}`);
  });
}

test('summary', needPython, () => {
  const fx = groups.filter((g) => g.name.startsWith('fixture ')).length;
  console.log(`${python.version}: ${fx} fixture cases, ${GENERATED.length} generated queries; ${agreed} of ${compared} searches agree`);
  assert.equal(fx, 68, 'the tool ships 68 domain and stack cases');
  assert.equal(agreed, compared);
});
