// The tools pages: the groups, what each tool needs, the examples, the copy buttons, and the three small
// tools' first steps (the preflight example, the brush starters, the weak matches of the catalogue search).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DATA, WEB, readJson } from '../lib/common.mjs';
import { PER_PAGE_PHONE, START_WITH, page, prepare, search } from '../../site/src/tools/brushes/search.js';
import { CHECKS, buildSpec, report, verdict } from '../../site/src/tools/preflight/report.js';
import { EXAMPLE } from '../../site/src/tools/preflight/example.js';
import { goodElsewhere, searchDomain, searchStack, weakMatches } from '../../site/src/tools/ui-design/search.js';
import { DOMAINS, DOMAIN_KEYS } from '../../site/src/tools/ui-design/config.js';
import { makeTable } from '../../site/src/tools/ui-design/table.js';
import { wireCopy } from '../../site/src/tools/copy.js';

const ROOT = join(WEB, '..');
const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const skip = existsSync(join(DIST, 'index.html')) ? false : 'the site is not built';
const { tools, groups } = readJson(join(DATA, 'tools', 'tools.json'));
const examples = readJson(join(DATA, 'tools', 'examples.json'));
const html = (...p) => readFileSync(join(DIST, 'tools', ...p, 'index.html'), 'utf8');
const text = (h) => h.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const python = ['python', 'python3', 'py'].find((exe) => spawnSync(exe, ['--version']).status === 0);

test('tools: every tool is in one group and says what it needs', () => {
  const ids = groups.map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const t of tools) {
    assert.ok(ids.includes(t.group), t.slug);
    assert.ok(t.needs && t.needs.length < 80, `${t.slug}: a short line on what it needs`);
  }
  for (const id of ids) assert.ok(tools.some((t) => t.group === id), `${id} is not empty`);
});

test('tools: the list page shows each tool once, under its group', { skip }, () => {
  const page_ = html();
  const sheet = page_.slice(page_.indexOf('<table'), page_.lastIndexOf('</table>'));
  const at = (s) => { const i = sheet.indexOf(s); assert.ok(i >= 0, s); return i; };
  const starts = groups.map((g) => at(`>${g.name.replace('&', '&amp;')}<`));
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b));
  for (const t of tools) {
    const link = `href="/tools/${t.slug}/"`;
    const g = groups.findIndex((x) => x.id === t.group);
    const i = at(link);
    assert.ok(i > starts[g] && (g === groups.length - 1 || i < starts[g + 1]), `${t.slug} sits under ${t.group}`);
    assert.equal(sheet.split(link).length, 2, `${t.slug} once`);
    assert.ok(text(sheet).includes(t.needs), `${t.slug}: needs`);
  }
});

test('tool pages: no empty film frame, and a copy button on every command', { skip }, () => {
  for (const t of tools) {
    const h = html(t.slug);
    assert.ok(!/video to come|class="t-video|<video/i.test(h), `${t.slug}: no empty video`);
    const boxes = (h.match(/class="t-cmd"/g) || []).length;
    const buttons = h.match(/<button(?:[^>"]|"[^"]*")*data-copy(?:[^>"]|"[^"]*")*>/g) || [];
    assert.equal(buttons.length, boxes, t.slug);
    for (const b of buttons) assert.match(b, /\shidden/, 'hidden until the script runs');
    assert.equal(/id="example-h"/.test(h), Boolean(examples[t.slug]), `${t.slug}: an example, or nothing`);
  }
});

test('tool pages: a command is printed word by word and copies as it was written', { skip }, () => {
  const plain = (h) => h.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&(quot|#34);/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const t of tools) {
    const want = [...t.install.code, ...t.jobs.map((j) => j.code), examples[t.slug]?.code].filter(Boolean);
    const boxes = [...html(t.slug).matchAll(/class="t-cmd"[\s\S]*?<code[^>]*>([\s\S]*?)<\/code>/g)].map((m) => m[1]);
    assert.deepEqual(boxes.map(plain), want, t.slug);
    boxes.forEach((b, i) => assert.equal((b.match(/<span/g) || []).length, want[i].split(' ').length, want[i]));
  }
});

test('the museum page speaks only of the museum a visitor opens', { skip }, () => {
  const manifest = readJson(join(ROOT, 'writing-museum', 'data', 'museum-manifest.json'));
  const rooms = manifest.rooms.filter((r) => r.kind === 'gallery');
  const h = html('writing-museum');
  const t = text(h);
  const [, works, passages] = t.match(/(\d+) works, with (\d+) passages/);
  assert.equal(Number(works), rooms.length);
  assert.equal(Number(passages), rooms.reduce((n, r) => n + Number(r.intro.summary.match(/(\d+) passages?/)[1]), 0));
  assert.ok(!/\b138\b/.test(t));
  assert.match(h, /<a[^>]*href="https:\/\/groot99-droid\.github\.io\/Pipelines-Plugin\/museum\/web\/index\.html"[^>]*>\s*Walk the museum/);
  assert.match(t, /opens on another site/i);
});

/** Every shown line is in the real output, in order; "[...]" is where lines are left out. */
function inOrder(shown, real, name) {
  const lines = real.split(/\r?\n/).map((l) => l.trimEnd());
  let at = 0;
  let cut = false;
  for (const want of shown) {
    if (want === '[...]') { cut = true; continue; }
    const i = lines.indexOf(want.trimEnd(), at);
    assert.ok(i >= 0, `${name}: not in the real output: ${want}`);
    if (!cut && at > 0) assert.equal(i, at, `${name}: lines left out before "${want}" with no mark`);
    at = i + 1;
    cut = false;
  }
}

test('examples: the commands give the output the pages print', { skip: python ? false : 'no Python' }, () => {
  const BRUSHES = join(ROOT, 'brushes', 'library', 'user', 'sargents-oils', 'Sargent_s_Oils.brushset');
  for (const slug of ['ui-design', 'graphic-design', 'video-editor', 'sound-library', 'creative-writing', 'brushes']) {
    if (slug === 'brushes' && !(existsSync(BRUSHES) && statSync(BRUSHES).size > 1e6)) continue; // the file is in Git LFS
    const { code, out } = examples[slug];
    const args = [...code.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    assert.equal(args.shift(), 'python');
    const run = spawnSync(python, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(run.status, 0, `${slug}: ${run.stderr}`);
    inOrder(out, run.stdout, slug);
  }
});

test('examples: a model measured with the studio tool', { skip: python && process.env.HUB_MEDIA_DIR ? false : 'no Python or no media folder' }, () => {
  const dir = join(process.env.HUB_MEDIA_DIR, 'sets', 'millers_court');
  if (!existsSync(join(dir, 'millers_court-orig.glb'))) return;
  const run = spawnSync(python, [join(ROOT, 'studio', 'pipeline', 'glb_inspect.py'), 'millers_court-orig.glb', '--budget', 'tris=400000,mb=20,tex=4096'],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' } });
  inOrder(examples.studio.out, run.stdout, 'studio');
});

test('copy: the button copies the command, and selects it when there is no clipboard', async () => {
  const make = () => {
    const button = { hidden: true, textContent: 'Copy', parentElement: { querySelector: () => ({ textContent: 'python x.py' }) }, addEventListener(_, f) { this.click = f; } };
    return { button, status: { textContent: '' }, root: { querySelectorAll: () => [button] } };
  };
  const good = make();
  let copied = '';
  wireCopy(good.root, good.status, { writeText: async (s) => { copied = s; } });
  assert.equal(good.button.hidden, false);
  await good.button.click();
  assert.equal(copied, 'python x.py');
  assert.equal(good.status.textContent, 'Copied');

  const bad = make();
  let selected = false;
  globalThis.getSelection = () => ({ selectAllChildren: () => { selected = true; } });
  wireCopy(bad.root, bad.status, undefined);
  await bad.button.click();
  delete globalThis.getSelection;
  assert.ok(selected);
  assert.match(bad.status.textContent, /^Not copied/);
});

test('preflight: the example has the six faults the page speaks of, and the Python tool agrees', () => {
  const spec = buildSpec(EXAMPLE);
  for (const c of CHECKS) assert.ok(c.key in spec, `${c.key} is set by the example`);
  assert.match(JSON.stringify(verdict(report(spec))), /2 errors?.*4 warnings?/i);
  if (!python) return;
  const dir = mkdtempSync(join(tmpdir(), 'pf-'));
  try {
    writeFileSync(join(dir, 'layout.json'), JSON.stringify(spec));
    const run = spawnSync(python, [join(ROOT, 'plugins', 'graphic-design', 'catalog', 'scripts', 'preflight.py'), join(dir, 'layout.json')], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' } });
    assert.match(run.stdout + run.stderr, /2 error\(s\), 4 warning\(s\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('preflight page: nothing is set at first, and nothing looks filled in', { skip }, () => {
  const h = html('graphic-design', 'preflight');
  assert.equal((h.match(/data-check="/g) || []).length, 9);
  assert.equal((h.match(/<b[^>]*>Not set<\/b>/g) || []).length, 9);
  assert.ok(!/placeholder="(210|297)"/.test(h));
  assert.match(h, /<button[^>]*id="pf-example"[^>]*>Try an example/);
});

test('brushes: the starters find brushes, and a phone page holds twelve', () => {
  const ix = prepare(readJson(join(DATA, 'tools', 'brushes', 'index.json')));
  for (const word of START_WITH) assert.ok(search(ix, { q: word }).length >= 12, word);
  const all = search(ix, { q: '' });
  assert.equal(PER_PAGE_PHONE, 12);
  const first = page(all, 1, PER_PAGE_PHONE);
  const second = page(all, 2, PER_PAGE_PHONE);
  assert.equal(first.items.length, 12);
  assert.deepEqual(second.items, all.slice(12, 24));
  assert.equal(first.pages, Math.ceil(all.length / 12));
});

test('brush page: starters, one pack picker with one Procreate bundle, and a folded pack table', { skip }, () => {
  const h = html('brushes', 'search');
  assert.deepEqual([...h.matchAll(/class="b-chip" data-start="([^"]+)"/g)].map((m) => m[1]), START_WITH);
  const picker = h.match(/<select[^>]*id="b-pack"[\s\S]*?<\/select>/)[0];
  assert.equal((picker.match(/procreate/gi) || []).length >= 1, true);
  assert.equal((picker.match(/<option[^>]*value="procreate"/g) || []).length, 1);
  assert.ok(h.indexOf('id="b-pack"') < h.indexOf('class="b-card"'), 'the picker comes before the cards');
  assert.match(h, /<details class="b-fold"(?![^>]*\sopen)/);
});

const tables = Object.fromEntries(DOMAIN_KEYS.map((d) => [d, makeTable(readJson(join(DATA, 'tools', 'ui-design', `${d}.json`)))]));

test('catalogue: weak matches add to an answer and never change it', () => {
  for (const [q, d] of [['portfolio', 'style'], ['arrow', 'icons'], ['coffee shop', 'product']]) {
    const before = JSON.stringify(searchDomain(tables[d], q, d, 10));
    const weak = weakMatches(tables[d], q, d, null, 3);
    assert.ok(weak.length > 0 && weak.length <= 3, `${q} in ${d}`);
    assert.equal(JSON.parse(before).count, 0, 'the tool itself still gives none');
    assert.equal(JSON.stringify(searchDomain(tables[d], q, d, 10)), before);
  }
  assert.deepEqual(weakMatches(tables.style, 'zzzzqqqq', 'style', null, 3), []);
  // Where the search does find rows, the weak ones are those same rows: one ranking, two labels.
  const good = searchDomain(tables.ux, 'keyboard focus', 'ux', 3);
  assert.deepEqual(weakMatches(tables.ux, 'keyboard focus', 'ux', null, 3), good.results);
  const react = makeTable(readJson(join(DATA, 'tools', 'ui-design', 'stack-react.json')));
  assert.equal(searchStack(react, 'button', 'react', 3).count === 0, searchStack(react, 'button', 'react', 3).abstained);
  assert.ok(Array.isArray(weakMatches(react, 'button', 'stack', 'react', 3)));
});

test('catalogue: other lists are offered only when a row of theirs holds the words', () => {
  const offers = (q, from) => DOMAIN_KEYS.filter((d) => d !== from && goodElsewhere(tables[d], q, d) !== null);
  assert.ok(offers('portfolio', 'style').includes('landing'));
  assert.ok(offers('bakery', 'style').includes('color'));
  assert.deepEqual(offers('zzzzqqqq', 'style'), []);
  assert.deepEqual(offers('coffee shop', 'style'), []); // rows with "shop" alone are weak, and the page says so
  const id = goodElsewhere(tables.color, 'bakery', 'color');
  assert.match(tables.color.cell(id, DOMAINS.color.show[0]), /bakery/i);
});

test('catalogue: no message quotes a score or a share of words', () => {
  const src = readFileSync(join(WEB, 'site', 'src', 'tools', 'ui-design', 'page.js'), 'utf8');
  const none = src.slice(src.indexOf('function none('), src.indexOf('// ---- events'));
  assert.ok(none.includes('Weak'));
  assert.ok(!/topScore\)|minScore|coverage \*|%/.test(none));
});
