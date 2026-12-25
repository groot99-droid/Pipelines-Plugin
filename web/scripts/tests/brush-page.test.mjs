// The brush library: what its data says, what the built page holds, and the one door to the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DATA, WEB, readJson } from '../lib/common.mjs';
import { CODED_GROUPS, PER_PAGE, cardHtml, cardsHead, chipCounts, chipLabel, fromLine, markMade, markStill, page, prepare, search, split, splitLine, tally } from '../../site/src/tools/brushes/search.js';

const SRC = join(WEB, 'site', 'src');
const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const skip = existsSync(join(DIST, 'index.html')) ? false : 'the site is not built';
const index = readJson(join(DATA, 'tools', 'brushes', 'index.json'));
const engine = readJson(join(DATA, 'tools', 'brushes', 'engine.json'));
const packOf = (b) => index.packs[index.sets[b.s].pack];
const walk = (dir, want) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p, want) : want.test(n) ? [p] : [];
});
const html = skip ? '' : readFileSync(join(DIST, 'tools', 'brushes', 'search', 'index.html'), 'utf8');
const css = readFileSync(join(SRC, 'styles', 'tools.css'), 'utf8').replace(/\r\n/g, '\n');

test('brush data: the owner\'s packs are live, every other pack is shown by name', () => {
  assert.equal(index.counts.withPicture, 353);
  assert.equal(index.counts.packsWithPictures, 9);
  assert.equal(index.counts.packsByNameOnly, 18);
  assert.equal(index.brushes.filter((b) => b.p).length, 353);
  for (const p of index.packs) {
    assert.equal(p.shown, p.kind === 'own' ? 'live' : 'name', p.id);
    assert.equal(p.pictures, p.kind === 'own', p.id);
  }
  for (const b of index.brushes) if (packOf(b).kind !== 'own') assert.equal(b.p, 0, b.i);
  assert.deepEqual(split(index, index.brushes), { own: 353, live: 353, procreate: 393, seller: 244 });
});

test('brush search: live brushes first, with or without words', () => {
  const ix = prepare(structuredClone(index));
  for (const q of ['', 'charcoal', 'ink', 'stamp']) {
    const kinds = search(ix, { q }).map((b) => (packOf(b).shown === 'live' ? 0 : 1));
    assert.ok(kinds.length > 0, q);
    assert.deepEqual(kinds, [...kinds].sort(), `"${q}"`);
  }
  const bundle = search(ix, { kind: 'procreate' });
  assert.equal(bundle.length, 393);
  assert.equal(page(bundle, 99).at, Math.ceil(393 / PER_PAGE));
  const f = index.facets.findIndex((x) => x.word === 'stamp');
  assert.equal(tally(ix, search(ix, { facets: [f] }))[f], index.facets[f].count);
  assert.equal(splitLine({ own: 2, live: 2, procreate: 0, seller: 1 }), '2 live, 1 from sellers');
});

test('brush search: British and American spelling find the same brushes', () => {
  const ix = prepare(structuredClone(index));
  const ids = (q) => search(ix, { q }).map((b) => b.i);
  for (const [british, american] of [['watercolour', 'watercolor'], ['Watercolour Wash', 'watercolor wash'], ['colour', 'color'], ['coloured', 'colored'], ['grey', 'gray'], ['watercolou', 'watercolo']]) {
    assert.ok(ids(american).length > 0, american);
    assert.deepEqual(ids(british), ids(american), `${british} / ${american}`);
  }
  // Whatever is written on a brush, a set or a pack finds it, as it is written.
  const either = index.brushes.filter((b) => /watercolou?r/i.test(`${b.n} ${index.sets[b.s].title} ${packOf(b).name}`));
  assert.ok(either.every((b) => ids('watercolour').includes(b.i)));
  assert.ok(either.some((b) => /watercolour/i.test(b.n + index.sets[b.s].title)) && either.some((b) => /watercolor/i.test(b.n + index.sets[b.s].title)));
  // The names on the cards stay the makers' own.
  assert.deepEqual(ix.brushes.map((b) => b.n), index.brushes.map((b) => b.n));
  assert.equal(chipLabel(index.facets.find((f) => f.word === 'color-dynamics')), 'colour dynamics');
});

test('brush search: two filters of one group give either, and filters of two groups give both', () => {
  const ix = prepare(structuredClone(index));
  const f = (word) => index.facets.findIndex((x) => x.word === word);
  const has = (b, word) => b.f.includes(f(word));
  const either = search(ix, { facets: [f('size-fine'), f('size-medium')] });
  assert.deepEqual(new Set(either.map((b) => b.i)), new Set(ix.brushes.filter((b) => has(b, 'size-fine') || has(b, 'size-medium')).map((b) => b.i)));
  const both = search(ix, { facets: [f('size-fine'), f('tilt')] });
  assert.ok(both.length > 0 && both.every((b) => has(b, 'size-fine') && has(b, 'tilt')));
  // The number on a chip of the same group is what that chip alone would give.
  const n = chipCounts(ix, { facets: [f('size-fine')] });
  assert.equal(n[f('size-medium')], index.facets[f('size-medium')].count);
  assert.equal(n[f('tilt')], both.length);
  const one = index.packs.findIndex((p) => p.kind === 'procreate');
  assert.equal(search(ix, { pack: one }).length, index.packs[one].brushes);
  for (const x of index.facets.filter((f) => !CODED_GROUPS.includes(f.group))) assert.doesNotMatch(chipLabel(x), /azimuth|thumbnail|^era|^blend|\d/);
});

test('brush data: Procreate\'s packs carry no licence, because the library records none', () => {
  const sources = readJson(join(WEB, '..', 'brushes', 'library', 'sources.json'));
  for (const p of sources.official.packs) assert.match(p.licence_note, /^none recorded/, p.id);
  for (const p of index.packs) assert.equal(p.licence, p.kind === 'own' ? 'CC0' : null, p.id);
});

test('brush cards: a made shape or grain is named on the card, and a pack that repeats its set is left out', () => {
  const [id, e] = Object.entries(engine.brushes).find(([, x]) => x.standin);
  const ix = markMade(structuredClone(index), `${id}:${e.standin.join('+')}`);
  assert.match(cardHtml(ix, ix.brushes.find((b) => b.i === id), 1, ''), new RegExp(`Live brush, made ${e.standin.join(' and ')}<`));
  assert.match(cardHtml(ix, ix.brushes.find((b) => b.p && b.i !== id), 1, ''), />Live brush</);
  assert.deepEqual(fromLine({ title: "Sargent's Oils" }, { name: 'Sargent\u2019s Oils Procreate Brushes' }), ["Sargent's Oils"]);
  assert.deepEqual(fromLine({ title: 'Ink' }, { name: 'Starter Kit' }), ['Ink', 'Starter Kit']);
});

test('credits page: it says how many brushes are live and how many use a made part', { skip }, () => {
  const text = readFileSync(join(DIST, 'credits', 'index.html'), 'utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replaceAll('&#39;', "'");
  const live = Object.values(engine.brushes);
  assert.ok(text.includes(`${live.length} of their 353 brushes draw live there. ${live.filter((b) => b.standin).length} of those use a made shape or grain`));
  assert.ok(html.match(/data-made="([^"]*)"/)[1].split(' ').length === live.filter((b) => b.standin).length);
  assert.doesNotMatch(text, /Procreate's own and are CC0/);
  for (const p of index.packs.filter((x) => x.kind === 'own')) {
    const mine = index.brushes.filter((b) => packOf(b).id === p.id);
    const n = mine.filter((b) => engine.brushes[b.i]).length;
    assert.ok(text.includes(`${p.licence}. ${n} live${n < mine.length ? `, ${mine.length - n} as a picture` : ''} `), p.id);
  }
  assert.doesNotMatch(html, /ship with Procreate/);
});

test('brush cards: a brush shown by name has no frame and no picture, and names are made safe', () => {
  for (const kind of ['procreate', 'seller']) {
    const b = index.brushes.find((x) => packOf(x).kind === kind);
    const card = cardHtml(index, b, 1, 'https://media.test/x.webp');
    assert.match(card, /class="b-name"/);
    assert.doesNotMatch(card, /<img|frame|<button|canvas|https:/);
    assert.ok(!card.includes(b.i));
  }
  const own = index.brushes.find((x) => x.p);
  const card = cardHtml(index, { ...own, n: '<b>"&' }, 1, 'https://media.test/x.webp');
  assert.match(card, /<img src="https:\/\/media\.test\/x\.webp"/);
  assert.ok(card.includes('&lt;b&gt;&quot;&amp;') && !card.includes('<b>"&'));
});

test('brush page: a brush the engine cannot draw shows its picture and is not counted as live', { skip }, () => {
  const own = index.brushes.filter((b) => packOf(b).kind === 'own');
  const without = own.filter((b) => !engine.brushes[b.i]).map((b) => b.i);
  const n = own.length - without.length;
  assert.equal(html.match(/id="b-sheet"[^>]*data-still="([^"]*)"/)[1], without.join(' '));
  assert.match(html, new RegExp(`<dt>Live</dt><dd>${n}</dd>`));
  assert.match(html, new RegExp(`${n} of them draw live in this page`));
  assert.ok(readFileSync(join(DATA, 'tools', 'tools.json'), 'utf8').includes(`${n} of the ${own.length} brushes`));
  const ix = markStill(structuredClone(index), [own[0].i]);
  assert.equal(splitLine(split(ix, own.slice(0, 3).map((b) => ix.brushes.find((x) => x.i === b.i)))), '2 live, 1 as a picture');
  const card = cardHtml(ix, ix.brushes.find((b) => b.i === own[0].i), 1, 'https://media.test/x.webp');
  assert.match(card, /<img /);
  assert.doesNotMatch(card, /Live brush|<button/);
});

test('brush page: the heading over the cards is true for what is under it', { skip }, () => {
  const live = { still: false }, picture = { still: true };
  assert.match(cardsHead([live]).join(' / '), /^Live brushes \/ Move across a stroke/);
  assert.match(cardsHead([live, picture]).join(' / '), /^Live brushes and stroke pictures \/ Move across a live brush/);
  assert.doesNotMatch(cardsHead([picture]).join(' / '), /live|draws|erases/i);
  const without = index.brushes.slice(0, PER_PAGE).map((b) => ({ still: !engine.brushes[b.i] }));
  const [, title, hint] = html.match(/<b data-title[^>]*>([^<]+)<\/b>\s*<span data-hint[^>]*>([^<]+)</);
  assert.deepEqual([title, hint], cardsHead(without));
  assert.match(readFileSync(join(SRC, 'tools', 'brushes', 'page.js'), 'utf8'), /cardsHead\(cards\)/);
});

test('brush page: no filter shows a code of the brush file, and the facet count is what is offered', { skip }, () => {
  const offered = index.facets.map((f, i) => ({ ...f, i })).filter((f) => !CODED_GROUPS.includes(f.group));
  const chips = [...html.matchAll(/class="b-chip" data-f="(\d+)"[^>]*>([^<]+)</g)];
  assert.deepEqual(chips.map((m) => Number(m[1])).sort((a, b) => a - b), offered.map((f) => f.i));
  for (const [, , label] of chips) assert.doesNotMatch(label, /\d/);
  for (const g of CODED_GROUPS) assert.ok(!html.toLowerCase().includes(g.toLowerCase()), g);
  assert.match(html, new RegExp(`<dt>Facets</dt><dd>${offered.length}</dd>`));
  assert.ok(readFileSync(join(DATA, 'tools', 'tools.json'), 'utf8').includes(`${offered.length} computed facets`));
});

test('brush page: with scripts off nothing is called a live brush on the sheet', { skip }, () => {
  assert.match(html, /<h3 class="b-part b-js"><b data-title[^>]*>Live brushes/);
  assert.match(html, /<noscript><h3 class="b-part">Stroke pictures/);
  assert.match(html, /<noscript><style>[^<]*\.b-card__edge span \{ display: none; \}/);
});

test('brush page: the engine is fetched when it is needed, not with the page', { skip }, () => {
  const door = readFileSync(join(SRC, 'tools', 'brushes', 'surface.js'), 'utf8');
  assert.match(door, /import\('\.\/engine\/index\.js'\)/);
  assert.doesNotMatch(door, /from '\.\/engine\//);
  assert.doesNotMatch(html, /engine\.[\w-]+\.(?:js|json)/);
});

test('brush page: no built page points at a picture of a brush that is shown by name', { skip }, () => {
  const byName = new Set(index.brushes.filter((b) => packOf(b).kind !== 'own').map((b) => b.i));
  for (const p of walk(DIST, /\.html$/)) {
    const text = readFileSync(p, 'utf8');
    for (const [, id] of text.matchAll(/brushes\/(?:previews|engine)\/(b_[0-9a-f]+)/g)) assert.ok(!byName.has(id), `${relative(DIST, p)}: ${id}`);
  }
  for (const id of byName) assert.ok(!html.includes(id), id);
});

test('brush page: the bench, its slider, the pause button and the library switch are there', { skip }, () => {
  const id = html.match(/id="bench"[^>]*data-id="([^"]+)"/)[1];
  assert.equal(packOf(index.brushes.find((b) => b.i === id)).shown, 'live');
  assert.match(html, /<label for="bench-t"[^>]*>Draw \/ erase<\/label>/);
  assert.match(html, /<input type="range" id="bench-t"/);
  assert.match(html, /id="b-pause"[\s\S]{0,400}Pause<\/span>[\s\S]{0,60}strokes/);
  assert.match(html, /role="status" aria-live="polite" id="b-say"/);
  for (const v of ['own', 'procreate', 'seller']) assert.match(html, new RegExp(`name="b-library" value="${v}"`));
  assert.equal(html.match(/<nav class="b-pager/g).length, 2);
  assert.match(html, /<span class="fx-pull"[^>]*>Brush library<\/span>/);
  assert.match(html, /It is not Procreate, and some strokes look different from what the same brush draws there\. No brush file is offered here/);
});

test('brush page: with scripts off it has brushes and rows, and shows no control', { skip }, () => {
  assert.match(html, /<noscript><style>\.b-js \{ display: none !important; \}/);
  assert.equal(html.match(/<li class="b-card(?: is-picture)?"/g).length, PER_PAGE);
  assert.equal(html.match(/<li class="b-name"/g).length, PER_PAGE);
  // Every control outside the site's own header lies in something that is hidden with scripts off.
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  const open = [];
  for (const [, close, tag, attrs] of main.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/g)) {
    if (['input', 'img', 'br', 'path'].includes(tag) && !close) {
      if (tag === 'input') assert.ok(open.some((o) => o.js), attrs);
      continue;
    }
    if (close) { while (open.length && open.pop().tag !== tag); continue; }
    open.push({ tag, js: /class="[^"]*\bb-js\b/.test(attrs) || /\shidden\b/.test(attrs) });
    if (tag === 'button') assert.ok(open.some((o) => o.js), attrs);
  }
});

test('brush page: nothing plays or moves for a visitor who asked for less motion', () => {
  const at = css.indexOf('@keyframes b-settle');
  const block = css.lastIndexOf('@media (prefers-reduced-motion: no-preference) {', at);
  assert.ok(block > 0 && !css.slice(block, at).includes('\n}\n'), 'b-settle lies in the no-preference block');
  const code = readFileSync(join(SRC, 'tools', 'brushes', 'page.js'), 'utf8');
  assert.match(code, /let paused = kept \? kept === 'paused' : less\.matches;/);
  assert.match(code, /settle && !less\.matches/);
});

test('brush page: page code reaches the engine through surface.js only', () => {
  const engine = join(SRC, 'tools', 'brushes', 'engine') + sep;
  const door = join(SRC, 'tools', 'brushes', 'surface.js');
  const lab = join(SRC, 'pages', 'lab', 'brush-engine.astro'); // the engine's own test page
  for (const p of walk(SRC, /\.(js|ts|astro)$/)) {
    if (p.startsWith(engine) || p === door || p === lab) continue;
    const text = readFileSync(p, 'utf8');
    assert.doesNotMatch(text, /(?:from|import)\s*\(?\s*['"][^'"]*(?:brushes|\.)\/engine\//, relative(SRC, p));
  }
  assert.match(readFileSync(join(SRC, 'tools', 'brushes', 'page.js'), 'utf8'), /from '\.\/surface\.js'/);
});
