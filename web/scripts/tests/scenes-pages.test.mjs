// The stills a page shows, the names of the scenes, the Scenes pages, the clips and the models on paper.
// The parts marked "built" read web/site/dist and are skipped when there is no build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA, readJson, cameraLabel } from '../lib/common.mjs';
import { FALLBACK, joinScenes } from '../lib/scenes.mjs';
import { madeWith, plainTitle } from '../lib/assets.mjs';
import { oldFamilyLink } from '../../site/src/components/scenes/old-links.js';
import { findKey, finds } from '../../site/src/components/scenes/find.js';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = join(WEB, 'site', 'dist');
const skip = existsSync(join(DIST, 'index.html')) ? false : 'no build: run npm run build in web/site first';
const read = (p) => readFileSync(join(DIST, p), 'utf8');
const plain = (h) => h.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const scenes = readJson(join(DATA, 'scenes.json')).scenes;
const keep = readJson(join(DATA, 'stills-keep.json')).scenes;
const sets = readJson(join(DATA, 'film-sets.json')).sets;
const catalogue = readJson(join(DATA, 'scene-catalogue.json')).scenes;
const names = readJson(join(DATA, 'scene-names.json'));
const codes = [...new Set(scenes.map((s) => s.project))];
const famId = (s) => `${s.project}-${s.family.replace(/_/g, '-')}`;

// ---------- What is kept ----------

test('keep list: order and captions, a lost camera with a warning, a new scene with its first five, a held scene as a slate', () => {
  const st = (...c) => c.map((camera) => ({ camera, url: `https://example.com/${camera}.png` }));
  const scene = (id, project, family) => ({ id, project, family, slug: id.replace(/\//g, '--'), title: id, n: 1 });
  const catalogue = { scenes: [scene('lot/a', 'lot', 'city'), scene('lot/b', 'lot', 'city'), scene('lot/c', 'lot', 'city'), scene('esc/man-eater/x', 'esc', 'man-eater')] };
  const seven = st('RF_1', 'RF_2', 'RF_3', 'RF_4', 'RF_5', 'RF_6', 'RF_7');
  const snapshot = { scenes: catalogue.scenes.map((s) => ({ id: s.id, status: 'ready', stills: seven })) };
  const list = { scenes: { 'lot/a': [['RF_6', 'The gate'], ['RF_gone', 'Lost'], ['RF_2', 'The yard']], 'lot/b': [['RF_gone', 'Lost']], 'esc/man-eater/x': [['RF_1', 'Never']] } };
  const said = [];
  const by = Object.fromEntries(joinScenes({ catalogue, snapshot, keep: list, warn: (w) => said.push(w) }).map((s) => [s.id, s]));
  assert.deepEqual(by['lot/a'].stills.map((x) => [x.camera, x.label]), [['RF_6', 'The gate'], ['RF_2', 'The yard']]);
  assert.equal(by['lot/a'].cover.camera, 'RF_6', 'the first kept is the cover');
  for (const id of ['lot/b', 'lot/c']) assert.deepEqual(by[id].stills.map((x) => x.camera), seven.slice(0, FALLBACK).map((x) => x.camera), id);
  assert.equal(by['esc/man-eater/x'].state, 'in-production-slate');
  assert.deepEqual(by['esc/man-eater/x'].stills, []);
  assert.ok(said.some((w) => /lot\/a: .*RF_gone/.test(w)) && said.some((w) => /lot\/b/.test(w)) && said.some((w) => /lot\/c: not in the keep list/.test(w)));
  assert.ok(!said.some((w) => /man-eater/.test(w)));
});

test('committed data: every ready scene shows one to five kept stills, in the order and words of the list', () => {
  const ready = scenes.filter((s) => s.state === 'ready');
  for (const s of ready) {
    assert.ok(keep[s.id], `${s.id} is not in the keep list`);
    assert.deepEqual(s.stills.map((x) => [x.camera, x.label]), keep[s.id], s.id);
    assert.ok(s.stills.length <= 5, s.id);
    assert.equal(s.cover.camera, keep[s.id][0][0]);
    const words = s.stills.map((x) => x.label);
    assert.equal(new Set(words).size, words.length, `${s.id}: a caption twice`);
    for (const w of words) assert.doesNotMatch(w, /\b(RF|HM|WDI|DV|Cam|StillCam|Fix ?\d*)\b|_/, `${s.id}: ${w}`);
  }
  assert.equal(scenes.filter((s) => s.state !== 'ready').length, 15);
});

test('committed data: a film set shows its kept stills in visit order, and the rest is only listed', () => {
  const want = readJson(join(DATA, 'sets-keep.json')).sets;
  for (const s of sets) {
    assert.deepEqual(s.images.map((x) => [x.name, x.label]), want[s.slug] ?? want[s.id], s.slug);
    const shown = new Set(s.images.map((x) => x.media));
    assert.ok(!s.unshown.some((x) => shown.has(x.media)), s.slug);
  }
});

test('camera labels: what is not in a list never shows a code', () => {
  for (const s of readJson(join(DATA, 'delivery.snapshot.json')).scenes) for (const x of s.stills ?? []) assert.doesNotMatch(cameraLabel(x.camera), /\b(RF|HM|WDI|DV|Cam|StillCam)\b|_/, x.camera);
});

test('names: the map only changes title and sub, and every id in it is a scene', () => {
  const by = new Map(catalogue.map((s) => [s.id, s]));
  assert.equal(typeof names.on, 'boolean');
  for (const [id, n] of Object.entries(names.names)) {
    assert.ok(by.has(id), id);
    assert.deepEqual(Object.keys(n).filter((k) => !['title', 'sub'].includes(k)), [], id);
    if (names.on) { assert.equal(by.get(id).title, n.title, id); assert.equal(by.get(id).sub, n.sub, id); }
  }
  assert.equal(new Set(catalogue.map((s) => s.number)).size, catalogue.length);
});

// ---------- The library ----------

test('library titles: no build note, a capital in front, and what made the model kept as a field', () => {
  assert.equal(plainTitle('x', 'the Baker (procedural toon look)'), 'The Baker');
  assert.equal(plainTitle('x', 'Sinew of the Abyss (Meshy source, 8K textures)'), 'Sinew of the Abyss');
  assert.equal(plainTitle('x', 'Dragon (animated miniature)'), 'Dragon (animated miniature)');
  assert.equal(madeWith({ id: 'x', title: 'Goat (Meshy)' }), 'Meshy');
  assert.equal(madeWith({ id: 'x', title: 'Goat', tags: ['meshy'] }), 'Meshy');
  assert.equal(madeWith({ id: 'x', title: 'Goat' }), '');
  const assets = readJson(join(DATA, 'assets.snapshot.json')).assets;
  for (const a of assets) {
    assert.doesNotMatch(a.title, /\((?:Meshy|Higgsfield|procedural)|^Unnamed/i, a.id);
    assert.equal(a.title[0], a.title[0].toUpperCase(), a.title);
  }
  assert.ok(assets.filter((a) => a.made_with === 'Meshy').length > 20);
});

// ---------- The find field ----------

test('find field: accents and apostrophes do not matter, every word counts, in any order', () => {
  const words = findKey("Don't look LOT 082 Right Door Wrong Exit interior");
  for (const q of ['dont look', "DON'T", 'don’t', 'exit 082', '  look ', '']) assert.ok(finds(words, q), q);
  for (const q of ['look over', 'attic']) assert.ok(!finds(words, q), q);
  for (const q of ['colou', 'colour', 'color', 'coloured gray']) assert.ok(finds(findKey('The coloured rooms, grey'), q), q);
  assert.ok(finds(findKey('The Abbey of the Crust L\'Abbaye de la Croûte'), 'labbaye croute'));
});

test('find field: the words are kept with the page in the history, and again after a jump to a family', () => {
  const page = readFileSync(join(WEB, 'site', 'src', 'pages', 'scenes', '[project]', 'index.astro'), 'utf8');
  assert.match(page, /history\.replaceState\(\{ \.\.\.history\.state, find: typed \}/);
  assert.match(page, /addEventListener\('hashchange', run\)/, 'a family link makes a new step, and Back returns to that one');
});

test('captions keep to one spelling', () => {
  const said = [...Object.values(keep), ...Object.values(readJson(join(DATA, 'sets-keep.json')).sets)].flat().map(([, caption]) => caption);
  for (const c of said) assert.doesNotMatch(c, /\b(gray|checkered|checkerboard|color(ed)?|recital program)\b/i, c);
});

test('film sets: a clip that does not load gives the browser controls back', () => {
  const page = readFileSync(join(DATA, '..', 'pages', 'scenes', 'sets', '[slug].astro'), 'utf8');
  assert.match(page, /querySelector\('source:last-of-type'\)/, 'a failed source tells itself, not the video');
  assert.match(page, /for \(const el of \[video, last\]\) el\?\.addEventListener\('error', fail\)/);
});

// ---------- Old links ----------

test('old links: a family on the long page leads to its project, everything else stays', () => {
  assert.equal(oldFamilyLink('#esc-dr-tox-rise', codes), '/scenes/esc/#esc-dr-tox-rise');
  assert.equal(oldFamilyLink('#lot-going-back-in', codes), '/scenes/lot/#lot-going-back-in');
  for (const h of ['', '#', '#esc', '#sets', '#library', '#main', '#zzz-family', '#esc-', '#esc-a/../b', '#esc-"x']) assert.equal(oldFamilyLink(h, codes), '', h);
});

test('built: every family of the old long page has its place on the page its link goes to', { skip }, () => {
  const front = read('scenes/index.html');
  for (const id of new Set(scenes.map(famId))) {
    const to = oldFamilyLink(`#${id}`, codes);
    assert.ok(to, id);
    assert.ok(read(`${to.slice(1).split('#')[0]}index.html`).includes(`id="${id}"`), to);
    assert.ok(!front.includes(`id="${id}"`), `${id} is on the front too`);
  }
  for (const c of codes) assert.ok(front.includes(`id="${c}"`), `#${c} stays on the front`);
});

// ---------- The pages ----------

test('built: the front shows four to six ready scenes of each project and the way to all of them', { skip }, () => {
  const html = read('scenes/index.html');
  for (const c of codes) {
    const part = html.split(`id="${c}"`)[1].split('</section>')[0];
    const mine = scenes.filter((s) => s.project === c);
    const cells = [...part.matchAll(/<li class="sc-cell sc-cell--lead"[\s\S]*?<\/li>/g)].map((m) => m[0]);
    assert.ok(cells.length >= 4 && cells.length <= 6, `${c}: ${cells.length}`);
    for (const x of cells) { assert.match(x, /<img /); assert.doesNotMatch(x, /class="stamp/); }
    assert.match(part, new RegExp(`<a class="sc-more" href="/scenes/${c}/"`));
    assert.ok(plain(part).includes(`All ${mine.length} scenes`));
  }
  assert.doesNotMatch(plain(html), /With a cover/);
  const leads = readJson(join(DATA, 'scene-leads.json')).leads;
  for (const id of Object.values(leads).flat()) assert.equal(scenes.find((s) => s.id === id)?.state, 'ready', id);
});

test('built: a project page holds every scene without scripts, its families, and a find field that waits for the script', { skip }, () => {
  for (const c of codes) {
    const html = read(`scenes/${c}/index.html`);
    const mine = scenes.filter((s) => s.project === c);
    assert.doesNotMatch(html, /http-equiv="refresh"/);
    const cells = [...html.matchAll(/<li class="sc-cell"[\s\S]*?<\/li>/g)].map((m) => m[0]);
    assert.equal(cells.length, mine.length, c);
    mine.sort((a, b) => a.n - b.n);
    for (const s of mine) {
      const cell = cells.find((x) => x.includes(`>${s.number}<`));
      assert.ok(cell, s.id);
      const seen = [...cell.replace(/<b class="vh">[^<]*<\/b>/g, '').matchAll(new RegExp(`>${s.number}<`, 'g'))].length;
      assert.equal(seen, 1, `${s.id}: its number is printed ${seen} times`);
      assert.equal(/class="stamp/.test(cell), s.state !== 'ready', `${s.id}: only a slate is stamped`);
      assert.equal(cell.includes(`href="/scenes/${c}/${s.slug}/"`), s.state === 'ready', s.id);
    }
    for (const id of new Set(mine.map(famId))) assert.ok(html.includes(`href="#${id}"`) && html.includes(`id="${id}"`), id);
    // Each family's count stands twice, in the bar and beside its name, and the script finds both.
    assert.equal((html.match(/ data-count[ >]/g) || []).length, 2 * new Set(mine.map(famId)).size, c);
    assert.match(html, /<form class="sc-find" role="search" hidden/);
    for (const [, words] of html.matchAll(/data-find="([^"]*)"/g)) assert.doesNotMatch(words, /[A-Z'’é]|&#39;/, words);
  }
});

test('built: a scene page shows its cover once and then its other stills', { skip }, () => {
  for (const s of scenes.filter((x) => x.state === 'ready')) {
    const html = read(`scenes/${s.project}/${s.slug}/index.html`);
    const frames = [...html.matchAll(/<li class="contact__frame"[\s\S]*?<\/li>/g)].map((m) => m[0]);
    assert.equal(frames.length, s.stills.length - 1, s.id);
    assert.ok(!frames.some((f) => f.includes(`${s.cover.media}-`)), `${s.id}: the cover is on the sheet again`);
    s.stills.slice(1).forEach((x, i) => assert.ok(frames[i].includes(`${x.media}-`), `${s.id}: frame ${i + 2}`));
  }
});

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.(html|js|json)$/.test(e.name) ? [join(dir, e.name)] : []));
test('built: no page asks for a still that is not kept', { skip }, () => {
  const shown = new Set([...scenes.flatMap((s) => s.stills), ...sets.flatMap((s) => s.images)].map((x) => x.media));
  const hidden = new Set(sets.flatMap((s) => s.unshown).map((x) => x.media));
  const wrong = new Set();
  for (const f of walk(DIST)) {
    // The share cards are drawn from these pages once; nothing links to them and their pictures are baked.
    if (relative(DIST, f).replaceAll('\\', '/').startsWith('lab/cards/')) continue;
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(stills\/(?:esc|lot|wdi|itn)\/[\w.-]+\/[\w.-]+?)-\d+\.webp/g)) if (!shown.has(m[1])) wrong.add(`${relative(DIST, f)}: ${m[1]}`);
    for (const h of hidden) if (text.includes(`${h}-`)) wrong.add(`${relative(DIST, f)}: ${h}`);
  }
  assert.deepEqual([...wrong], []);
});

test('built: a clip lies right under the title, is silent, waits to load, and has a phone file', { skip }, () => {
  for (const s of sets) {
    const html = read(`scenes/sets/${s.slug}/index.html`);
    const clips = (s.clips ?? []).filter((c) => c.web);
    assert.equal([...html.matchAll(/<video\b/g)].length, clips.length, s.slug);
    if (!clips.length) { assert.ok(plain(html).includes('No clip yet.'), s.slug); continue; }
    assert.ok(html.indexOf('</h1>') < html.indexOf('<video') && html.indexOf('<video') < html.indexOf('<table'), s.slug);
    assert.doesNotMatch(html.slice(html.indexOf('</h1>'), html.indexOf('<video')), /<p\b|<img\b/, `${s.slug}: something stands between the title and the clip`);
    const tag = html.match(/<video\b[^>]*>/)[0];
    for (const a of ['controls', 'muted', 'loop', 'playsinline', 'preload="none"']) assert.ok(tag.includes(a), `${s.slug}: ${a}`);
    assert.doesNotMatch(tag, /autoplay/);
    const [small, large] = [...html.matchAll(/<source\b[^>]*>/g)].filter((m) => m[0].includes('.mp4')).map((m) => m[0]);
    assert.match(small, /-phone\.mp4"[^>]*media="\(max-width: 620px\)"/, s.slug);
    assert.doesNotMatch(large, /phone|media=/, s.slug);
    assert.ok(clips[0].phone.bytes < 1.5 * 1048576 && clips[0].phone.bytes < clips[0].web.bytes, s.slug);
  }
  assert.equal(sets.filter((s) => (s.clips ?? []).some((c) => c.web)).length, 9, 'all but the Underground Laboratory');
  assert.match(read('scenes/sets/ten-bells/index.html'), /<p class="sc-live"><a href="\/"/);
});

test('built: every model stands cut out on paper, with its own file or the library cutout', { skip }, () => {
  const models = readJson(join(DATA, 'models.json')).models;
  const cuts = readJson(join(DATA, 'model-cuts.json')).cuts;
  const sizes = readJson(join(DATA, 'asset-sizes.json'));
  const html = read('scenes/models/index.html');
  let bytes = 0;
  for (const m of models) {
    const c = cuts[m.slug];
    assert.ok(c, m.slug);
    if (c.file) { const f = join(DIST, c.file); assert.ok(existsSync(f), c.file); bytes += statSync(f).size; }
    else assert.ok(sizes.cutouts.includes(c.media.replace('asset-stills/', '')), c.media);
    assert.ok(html.includes(c.file ?? `${c.media}-`), m.slug);
  }
  assert.doesNotMatch(html, /model-thumbs\//);
  assert.ok(bytes < 1.5 * 1048576, `${bytes} bytes`);
});
