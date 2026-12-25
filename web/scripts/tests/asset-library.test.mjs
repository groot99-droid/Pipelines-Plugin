// Tests for the asset library: the search logic, the packed index, and the built page (build first, or those are
// skipped). The last test reads the real index of the scenes session when it is on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DATA, WEB, mediaDir, readJson, room3dDir } from '../lib/common.mjs';
import { ofHeldProject } from '../lib/assets.mjs';
import { PER_PAGE, cardText, emptyState, forms, frameClass, fromQuery, openIndex, packIndex, page, picture, search, toQuery } from '../../site/src/components/scenes/library.js';

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const PAGE = join(DIST, 'scenes', 'library', 'index.html');
const skip = existsSync(PAGE) ? false : 'no built site: run "npm run build" in web/site first';
const { assets } = readJson(join(DATA, 'assets.snapshot.json'));
const { stills: sizes, cutouts } = readJson(join(DATA, 'asset-sizes.json'));

const own = (id, title, more = {}) => ({ kind: 'model', id, title, project: 'Who-Did-It', group: 'kit', licence: "owner's own", ...more });
const made = openIndex(JSON.parse(JSON.stringify(packIndex([
  own('oak_door', 'Oak Door', { tags: ['wood', 'entrance'], triangles: 1200, size_m: [0.9, 0.0061, 2], size_basis: 'as stored' }),
  own('head', 'Head (oak door room)', { group: 'statue' }),
  own('prop/door-frame', 'Frame of a door', { group: 'building' }),
  own('clock--prop', 'Clock', { project: 'SCP-049 sets', group: 'sets', listed: 'clock' }),
  { kind: 'model', id: 'clock', title: 'Clock', project: 'Poly Haven', group: 'Decor & Art', licence: 'CC0 1.0', authors: ['Gabriel Radić'], link: 'https://polyhaven.com/a/clock' },
  { kind: 'model', id: 'ph/clock', title: 'Clock', project: 'shared', group: 'Poly Haven', licence: 'CC0 1.0', authors: ['Gabriel Radić'], link: 'https://polyhaven.com/a/clock' },
  { kind: 'model', id: 'bust', title: 'Bust', project: 'Look Over There', group: 'museum', licence: 'CC0, Smithsonian Open Access' },
  { kind: 'hdri', id: 'old_hall', title: 'Old Hall', project: 'Poly Haven', group: 'Interiors', licence: 'CC0 1.0', authors: ['B'], tags: ['door'], link: 'https://polyhaven.com/a/old_hall' },
], { 'model/oak_door': [[320, 320, 1], [640, 640, 2]], 'model/bust': [[320, 533, 1], [640, 1067, 2]] }, new Map([['clock', 'clock']])))));
const ask = (o) => search(made, { ...emptyState(), ...o });
const ids = (o) => ask(o).found.map((it) => it.id);

test('library search: words are looked for in name, tag and group, and the best match comes first', () => {
  assert.deepEqual(ids({ q: 'door' }), ['oak_door', 'prop/door-frame', 'old_hall', 'head'], 'brackets count for less');
  assert.deepEqual(ids({ q: 'DOOR oak' }), ['oak_door', 'head']);
  assert.deepEqual(ids({ q: 'interiors' }), ['old_hall']);
  assert.deepEqual(ids({ q: 'who did it kit' }), ['oak_door']);
  assert.deepEqual(ids({ q: 'radic' }), ['clock', 'ph/clock'], 'accents do not matter');
  assert.deepEqual(ids({ q: 'zebra' }), []);
  assert.equal(ids({ q: '   ' }).length, 8);
});

test('library search: colour and color are one word, and so are grey and gray', () => {
  const few = openIndex(packIndex([own('a', 'Colour Chart'), own('b', 'Rack', { tags: ['color'] }), own('c', 'Coloured Glass'), own('d', 'Grey Door'), own('e', 'Wall', { tags: ['gray'] }), own('f', 'Colonnade')]));
  const found = (q) => search(few, { ...emptyState(), q }).found.map((it) => it.id).sort();
  for (const [a, b] of [['colour', 'color'], ['grey', 'gray'], ['coloured', 'colored']]) assert.deepEqual(found(a), found(b), a);
  assert.deepEqual(found('colour'), ['a', 'b', 'c']);
  assert.deepEqual(found('grey'), ['d', 'e']);
  assert.deepEqual(found('colou'), found('colo'), 'while the word is typed');
  assert.equal(few.items.find((it) => it.id === 'a').title, 'Colour Chart', 'the card keeps its own spelling');
});

test('library search: many of a thing finds the thing, and a whole word comes before the start of one', () => {
  for (const [many, one] of [['chairs', 'chair'], ['lamps', 'lamp'], ['doors', 'door'], ['shelves', 'shelf'], ['knives', 'knife'], ['boxes', 'box'], ['benches', 'bench'], ['bodies', 'body'], ['trees', 'tree'], ['sky', 'skies']]) assert.ok(forms(many).includes(one), many);
  for (const w of ['glass', 'cactus', 'bus', 'gas']) assert.deepEqual(forms(w), [w]);
  assert.ok(!forms('trees').includes('tre'), 'which would find a trestle');
  const few = openIndex(packIndex([own('a', 'Card Table'), own('b', 'Rail Car'), own('c', 'Wagon', { tags: ['car'] }), own('d', 'Scarf'), own('e', 'Garage', { group: 'Pure Skies' }), own('f', 'Skylit Hall')]));
  const find = (q) => search(few, { ...emptyState(), q }).found.map((it) => it.id);
  assert.deepEqual(find('car'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(find('cars'), ['b', 'c', 'a', 'd']);
  assert.deepEqual(find('sky'), ['e', 'f']);
  // On the real snapshot a plural finds no less than its singular.
  const all = openIndex(packIndex(assets));
  const n = (q) => search(all, { ...emptyState(), q }).found.length;
  for (const w of ['chair', 'lamp', 'door', 'table', 'tree', 'brick']) assert.ok(n(w) > 10 && n(`${w}s`) >= n(w), w);
});

test('library address: a search, a kind, filters and a page go into the address and come back', () => {
  const state = { ...emptyState(), q: ' oak door ', kind: 0, source: new Set([0]), project: new Set([0, 1]), group: new Set([4]), licence: new Set([1]) };
  const query = toQuery(made, state, 3, new URLSearchParams('loading=off&page=9'));
  assert.equal(query.get('loading'), 'off', 'what is not ours stays');
  assert.match(String(query), /source=own/);
  const back = fromQuery(made, new URLSearchParams(String(query)));
  assert.deepEqual(back, { state: { ...state, q: 'oak door' }, at: 3 });
  assert.equal(String(toQuery(made, emptyState(), 1)), '');
  assert.deepEqual(fromQuery(made, new URLSearchParams('kind=sound&source=nobody&group=x&page=-2')), { state: emptyState(), at: 1 });
});

test('library search: one answer of each filter used, any answer within a filter, and true counts', () => {
  assert.deepEqual(ids({ source: new Set([2]) }), ['bust']);
  assert.deepEqual(ids({ source: new Set([0, 2]) }), ['oak_door', 'head', 'prop/door-frame', 'clock--prop', 'bust']);
  assert.deepEqual(ids({ source: new Set([1]), kind: 1 }), ['old_hall']);
  const { found, counts } = ask({ source: new Set([1]) });
  assert.equal(found.length, 3);
  assert.deepEqual(counts.kind, [2, 1, 0]);
  assert.equal(counts.any, 3);
  assert.deepEqual(counts.source, [4, 3, 1], 'a filter does not count itself out');
  for (const f of ['source', 'project', 'group', 'licence']) counts[f].forEach((n, v) => {
    assert.equal(ask({ source: new Set([1]), [f]: new Set([v]) }).found.length, n, `${f} ${v}`);
  });
});

test('library cards: ids, links, sizes and the link to the models page survive the packing', () => {
  const at = (id) => made.items.find((it) => it.id === id);
  assert.equal(at('ph/clock').link, 'https://polyhaven.com/a/clock');
  assert.equal(at('clock').link, 'https://polyhaven.com/a/clock');
  assert.equal(at('clock--prop').model, 'clock');
  assert.equal(at('clock').model, '', 'only the film-set model of that name is on the models page');
  assert.deepEqual(cardText(at('oak_door')).facts, ['1,200 triangles', '0.90 × 0.0061 × 2.00 m, as stored']);
  assert.equal(cardText(at('clock')).by, 'By Gabriel Radić');
  assert.deepEqual([cardText(at('clock')).from, cardText(at('clock')).licence], ['Poly Haven', 'CC0 1.0']);
  assert.deepEqual([cardText(at('oak_door')).from, cardText(at('oak_door')).licence], ['Made by the studio', '']);
  assert.equal(cardText(at('old_hall')).alt, 'Old Hall, an HDRI.');
  assert.equal(picture(at('clock'), '/media'), null);
  assert.equal(picture(at('bust'), '/media').whole, true);
  assert.deepEqual(picture(at('oak_door'), '/media'), { src: '/media/asset-stills/model/oak_door-320.webp', srcset: '/media/asset-stills/model/oak_door-320.webp 320w, /media/asset-stills/model/oak_door-640.webp 640w', width: 320, height: 320, whole: false });
});

test('library cards: a cutout is marked, and a still on its own ground, an HDRI and a slate are not', () => {
  const thing = (kind, id) => ({ kind, id, title: id, project: 'P', group: 'g', licence: "owner's own" });
  const sq = [[320, 320, 1], [640, 640, 2]], tall = [[320, 533, 1], [640, 1067, 2]];
  const few = openIndex(JSON.parse(JSON.stringify(packIndex(
    [thing('model', 'a'), thing('model', 'tall'), thing('model', 'print'), thing('model', 'tallprint'), thing('model', 'none'), thing('hdri', 'a')],
    { 'model/a': sq, 'model/tall': tall, 'model/print': sq, 'model/tallprint': tall, 'hdri/a': sq }, new Map(), ['model/a', 'model/tall', 'model/none']))));
  assert.deepEqual(few.items.map(frameClass), ['frame a-cut', 'frame a-cut', 'frame', 'frame a-whole', 'frame frame--slate', 'frame'], 'by kind and id');
  // The card in the HTML and the card of the script ask the same function.
  for (const f of ['components/scenes/AssetCard.astro', 'pages/scenes/library/index.astro']) assert.match(readFileSync(join(WEB, 'site', 'src', f), 'utf8'), /frameClass\(it\)/, f);
  const css = readFileSync(join(WEB, 'site', 'src', 'styles', 'library.css'), 'utf8');
  assert.match(css, /\.a-cut \{ background: var\(--slip\); \}/);
  assert.doesNotMatch(css, /box-shadow|drop-shadow/, 'the shadow is in the picture');
});

test('library stills: the files of every asset with a cutout are cutouts, and no HDRI is one', () => {
  assert.deepEqual([...cutouts].sort(), assets.filter((e) => e.cutout).map((e) => `${e.kind}/${e.id}`).sort());
  assert.ok(cutouts.length > 2000 && !cutouts.some((k) => k.startsWith('hdri/')));
  const open = openIndex(packIndex(assets, sizes, new Map(), cutouts));
  open.items.forEach((it, i) => assert.equal(it.cut, !!assets[i].cutout, it.id));
});

const media = mediaDir();
test('library stills: a cutout in the media folder still has its see-through ground', { skip: existsSync(join(media, 'asset-stills')) ? false : 'no media folder here: give HUB_MEDIA_DIR' }, async () => {
  const { default: sharp } = await import('sharp');
  const some = cutouts.filter((_, i) => i % 97 === 0);
  for (const k of some) for (const w of [320, 640]) {
    const { isOpaque, channels } = await sharp(join(media, 'asset-stills', ...`${k}-${w}.webp`.split('/'))).stats();
    assert.ok(!isOpaque && channels[3].min === 0, `${k} at ${w} px`);
  }
});

test('library pages: 48 to a page, and never past the last', () => {
  const all = Array.from({ length: 100 }, (_, i) => i);
  assert.equal(PER_PAGE, 48);
  assert.deepEqual([page(all, 1).items.length, page(all, 3).items.length, page(all, 9).at, page(all, 0).at, page([], 1).pages], [48, 4, 3, 1, 1]);
  assert.equal(page(all, 2).first, 49);
});

test('library stills: every asset has its files, in the shape of its still', () => {
  const none = assets.filter((e) => !sizes[`${e.kind}/${e.id}`]);
  assert.deepEqual(none.map((e) => e.id), []);
  assert.equal(Object.keys(sizes).length, assets.length, 'a size is left of an asset that is not shown');
  for (const e of assets) {
    const s = sizes[`${e.kind}/${e.id}`];
    assert.deepEqual(s.map((x) => x[0]), [320, 640], e.id);
    for (const [w, h] of s) assert.ok(Math.abs(h - (w * e.height) / e.width) <= 1, `${e.id}: ${w} x ${h}`);
  }
});

const files = [];
if (!skip) (function walk(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (['.html', '.js', '.json', '.xml', '.txt', '.css'].includes(extname(n))) files.push({ p: relative(DIST, p).split(sep).join('/'), text: readFileSync(p, 'utf8') });
  }
})(DIST);
const html = skip ? '' : readFileSync(PAGE, 'utf8');
const plain = (h) => h.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('built library: the first 48 cards, true counts, and a rule for scripts off', { skip }, () => {
  assert.equal([...html.matchAll(/<li class="a-card"/g)].length, 48);
  const text = plain(html);
  const n = (test) => assets.filter(test).length.toLocaleString('en-GB');
  assert.ok(text.includes(`${n(() => true)} assets behind the scenes: ${n((e) => e.kind === 'model')} models, ${n((e) => e.kind === 'hdri')} HDRIs and ${n((e) => e.kind === 'texture')} textures.`));
  assert.ok(text.includes(`${n((e) => e.licence === "owner's own")} were made by the studio. ${n((e) => e.link)} come from Poly Haven: those are CC0 and not the studio's work. ${n((e) => /Smithsonian/.test(e.licence))} are from Smithsonian Open Access, also CC0.`));
  const kindsShown = new Set([...html.matchAll(/class="a-card__kind">(\w+) \//g)].map((m) => m[1]));
  assert.deepEqual([...kindsShown].sort(), ['HDRI', 'Model', 'Texture'], 'the first page shows every kind');
  assert.match(html, /<noscript><style>[^<]*\.a-bar, \.a-rail, \.a-kinds, \.a-pager \{ display: none !important; \}/);
  assert.match(text, /Scripts are off\./);
  assert.match(text, /Nothing here is offered for download\./);
  assert.ok(Buffer.byteLength(html) < 400 * 1024, `the page is ${Buffer.byteLength(html)} bytes`);
  assert.match(text, /Models and textures are shown cut out on the page, and skies are shown as they are\./);
  // With a media address the pictures are in the HTML; without one no card links into a folder that is not there.
  const pics = [...html.matchAll(/<img src="([^"]*asset-stills[^"]*)"[^>]*>/g)];
  assert.ok(pics.length === 48 || pics.length === 0, `${pics.length} pictures`);
  for (const [tag, src] of pics) { assert.match(src, /^https?:/); assert.match(tag, /width="320" height="\d+"/); assert.match(tag, /loading="lazy"/); }
});

test('built library: the index holds every asset, is small, and only this page asks for it', { skip }, () => {
  const raw = readFileSync(join(DIST, 'scenes', 'library', 'index.json'));
  const open = openIndex(JSON.parse(raw));
  assert.deepEqual(open.items.map((it) => it.id), assets.map((e) => e.id));
  assert.deepEqual(open.items.map((it) => it.link), assets.map((e) => e.link ?? ''));
  assert.ok(gzipSync(raw, { level: 9 }).length < 250 * 1000);
  const cut = new Set(cutouts);
  for (const it of open.items) assert.equal(it.cut, cut.has(`${['model', 'hdri', 'texture'][it.kind]}/${it.id}`), it.id);
  assert.deepEqual(files.filter((f) => f.text.includes('library/index.json')).map((f) => f.p), ['scenes/library/index.html']);
});

test('built library: it is linked from the Scenes front, both ways with the models page, and its credits are complete', { skip }, () => {
  const read = (p) => files.find((f) => f.p === p).text;
  assert.match(read('scenes/index.html'), /<a class="sc-lib[^"]*" id="library" href="\/scenes\/library\/"/);
  assert.match(read('scenes/index.html'), /<a href="#library"/);
  assert.doesNotMatch(read('scenes/models/index.html'), /Every asset behind the scenes/, 'the library does not show them all');
  assert.match(read('scenes/models/index.html'), /href="\/scenes\/library\/"/);
  assert.match(html, /href="\/scenes\/models\/"/);
  for (const m of Object.values(JSON.parse(readFileSync(join(DIST, 'scenes', 'library', 'index.json'), 'utf8')).model)) assert.ok(read('scenes/models/index.html').includes(`id="${m}"`), m);
  const credits = plain(read('credits/index.html'));
  assert.match(read('credits/index.html'), /id="asset-library"/);
  for (const a of new Set(assets.flatMap((e) => e.authors ?? []))) assert.ok(credits.includes(a), a);
  assert.match(credits, /models, HDRIs and textures are from Poly Haven/);
  assert.match(credits, /Smithsonian Open Access/);
});

// ---------- What must not be anywhere, tested with the real index ----------
const REAL = join(room3dDir({ room3d: process.env.HUB_ROOM3D || join(WEB, '..', '..', '..', 'room-3d') }), 'refine', 'assets.json');
const noList = skip || (existsSync(REAL) ? false : 'the real assets.json is not on this machine: what is left out was not looked for in the built site');
test('built site: no id, title or reason of a hidden asset, and nothing of the held project', { skip: noList }, () => {
  const real = JSON.parse(readFileSync(REAL, 'utf8')).assets;
  const off = real.filter((e) => e.hide || e.still === null || e.nsfw || e.flag);
  const held = real.filter(ofHeldProject);
  assert.ok(off.length > 0 && held.length > 0, 'the real index has nothing to leave out: is it the right file?');
  const all = [...files, { p: 'assets.snapshot.json', text: readFileSync(join(DATA, 'assets.snapshot.json'), 'utf8') }, { p: 'asset-sizes.json', text: readFileSync(join(DATA, 'asset-sizes.json'), 'utf8') }];
  // The library's own files, with every spelling of a title. The site also has scenes and words of its own.
  const mine = all.filter((f) => /^(scenes\/library\/|asset)/.test(f.p));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wrong = [];
  const look = (where, re, what) => { for (const f of where) if (re.test(f.text)) wrong.push(`${f.p}: ${what}`); };
  const every = (list) => new RegExp(`(?<![\\w/-])(?:${list.map(esc).join('|')})(?![\\w/-])`);
  look(all, every([...off, ...held].map((e) => e.id)), 'an id');
  look(all, every([...off, ...held].map((e) => e.path)), 'a file name');
  // Whatever the reason an entry is not shown, the address of its cutout is nowhere.
  const kept = new Set(assets.map((e) => `${e.kind} ${e.still}`));
  const gone = real.filter((e) => e.cutout && !kept.has(`${e.kind} ${e.still}`)).map((e) => e.cutout);
  assert.ok(gone.length > 0);
  const listed = new Set(all.flatMap((f) => f.text.match(/https:\/\/raw\.githubusercontent\.com\/[\w./-]+/g) ?? []));
  wrong.push(...gone.filter((u) => listed.has(u)));
  look(all, new RegExp(real.filter((e) => e.hide_reason || e.flag).flatMap((e) => [e.hide_reason, e.flag]).filter(Boolean).map((s) => esc(s.includes(': ') ? s.slice(s.indexOf(': ') + 2) : s)).join('|')), 'a reason');
  const shown = new Set(assets.map((e) => e.title));
  const titles = off.map((e) => e.title).filter((t) => !shown.has(t)).flatMap((t) => [t, t.replaceAll("'", '&#39;')]);
  look(mine, new RegExp(`["'>](?:${titles.map(esc).join('|')})["'<]`), 'a title');
  for (const f of mine) if (ofHeldProject(f.text)) wrong.push(`${f.p}: the held project`);
  assert.deepEqual(wrong, []);
});
