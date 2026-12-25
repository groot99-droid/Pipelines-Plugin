// Builds the slim brush index the site's brush search reads, and the stroke previews.
//
//   node web/scripts/build-brush-data.mjs                 # the index only
//   node web/scripts/build-brush-data.mjs --previews      # the index, and WebP previews into the media folder
//   node web/scripts/build-brush-data.mjs --check         # exit 1 if the committed index is out of date
//
// It reads brushes/catalog/catalog.json and brushes/library/sources.json, and the stroke
// pictures under brushes/vault/_Previews. It writes web/site/src/data/tools/brushes/index.json
// and, with --previews, <media>/brushes/previews/<brush id>.webp (the media folder is
// --media, HUB_MEDIA_DIR or ../hub-media-local, never inside git). It never writes into brushes/.
//
// How a pack is shown ("shown" in the index) is worked out here from sources.json, never from a typed list:
//   - a pack under "packs" of kind "mine" is the owner's own: "live", a live brush and its stroke picture;
//   - a pack under "official" is Procreate's own: "name", so name, set and pack only, and no picture;
//   - any other pack under "packs" is a seller's: "name" too, with the seller, or
//     "Seller not recorded" where it names none.
// A pack the catalogue holds but sources.json does not is treated as a seller's pack with no
// name, so nothing is shown by mistake.
import { readFileSync, existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, DATA, readJson, writeText, mediaDir, args, fail } from './lib/common.mjs';

const a = args();
const flag = (name) => process.argv.includes('--' + name);
const BRUSHES = join(REPO, 'brushes');
const OUT = join(DATA, 'tools', 'brushes', 'index.json');
const PREVIEW_WIDTH = 530;

const catalog = readJson(join(BRUSHES, 'catalog', 'catalog.json'));
const sources = readJson(join(BRUSHES, 'library', 'sources.json'));

// ---- The preview rule, from sources.json ----------------------------------------------
const rule = new Map();
for (const p of sources.official?.packs ?? []) rule.set(p.id, { kind: 'procreate', seller: null });
for (const p of sources.packs ?? []) {
  const seller = typeof p.vendor === 'string' && p.vendor.trim() ? p.vendor.trim() : null;
  rule.set(p.id, p.kind === 'mine' ? { kind: 'own', seller: null } : { kind: 'seller', seller });
}
const CREDIT = {
  procreate: { credit: 'Procreate', licence: null }, // sources.json records none
  own: { credit: "The studio's own pack", licence: 'CC0' },
  seller: { credit: null, licence: null },
};

const unknownPacks = [];
const packs = catalog.packs.map((p) => {
  let r = rule.get(p.id);
  if (!r) { unknownPacks.push(p.id); r = { kind: 'seller', seller: null }; }
  return {
    id: p.id,
    name: p.product,
    kind: r.kind,
    seller: r.seller,
    credit: r.kind === 'seller' ? (r.seller ? `Sold by ${r.seller}` : 'Seller not recorded') : CREDIT[r.kind].credit,
    licence: CREDIT[r.kind].licence,
    shown: r.kind === 'own' ? 'live' : 'name',
    pictures: r.kind === 'own',
    brushes: 0,
    sets: 0,
  };
});
const packIndex = new Map(packs.map((p, i) => [p.id, i]));

const sets = catalog.sets.map((s) => ({ slug: s.set_slug, title: s.title, pack: packIndex.get(s.pack) }));
const setIndex = new Map(sets.map((s, i) => [s.slug, i]));
const missingPack = sets.filter((s) => s.pack === undefined).map((s) => s.slug);
if (missingPack.length) fail([`sets with a pack the catalogue does not list: ${missingPack.join(', ')}`]);

// ---- Facet words ----------------------------------------------------------------------
const GROUPS = [
  ['Kind', (w) => w === 'stroke' || w === 'stamp' || w === 'dual'],
  ['Size', (w) => w.startsWith('size-')],
  ['Spacing', (w) => w.startsWith('spacing-')],
  ['Shape', (w) => w.startsWith('shape-')],
  ['Grain', (w) => w.startsWith('grain-')],
  ['Pressure', (w) => w.startsWith('pressure-')],
  ['Taper', (w) => w.startsWith('taper-')],
  ['File version', (w) => w.startsWith('era-') || w === 'no-thumbnail'],
  ['Blend mode', (w) => w.startsWith('blend-')],
  ['Behaviour', () => true],
];
const counts = new Map();
for (const b of catalog.brushes) for (const w of b.facet_words) counts.set(w, (counts.get(w) ?? 0) + 1);
const facets = [...counts.keys()]
  .map((word) => ({ word, group: GROUPS.find(([, test]) => test(word))[0], count: counts.get(word) }))
  .sort((x, y) => GROUPS.findIndex(([g]) => g === x.group) - GROUPS.findIndex(([g]) => g === y.group) || y.count - x.count || x.word.localeCompare(y.word));
const facetIndex = new Map(facets.map((f, i) => [f.word, i]));

// ---- Pictures: real images only -------------------------------------------------------
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pictureState(file) {
  if (!existsSync(file)) return 'missing';
  const head = Buffer.alloc(40);
  const fd = openSync(file, 'r');
  readSync(fd, head, 0, 40, 0);
  closeSync(fd);
  if (head.subarray(0, 8).equals(PNG)) return 'image';
  if (head.toString('utf8').startsWith('version https://git-lfs')) return 'pointer';
  return 'other';
}

const states = { image: 0, missing: 0, pointer: 0, other: 0 };
const toMake = [];
const brushes = [];
const order = new Map(catalog.sets.map((s, i) => [s.set_slug, i]));
// The live brushes come first, so the first page of the search draws. They open with four packs
// picked by eye for their strokes; the others follow from small to large, so the 162 stamps come
// last. Packs shown by name follow, Procreate's before the sellers', the largest first.
const size = new Map(catalog.packs.map((p) => [p.id, p.counts?.brushes ?? 0]));
const KIND_ORDER = { own: 0, procreate: 1, seller: 2 };
const LEAD = ['sargents-oils', 'starter-kit', 'urban-sketching', 'painterly-pack'];
const lead = (p) => (LEAD.includes(p.id) ? LEAD.indexOf(p.id) : LEAD.length);
const bySize = (p, q) => (p.kind === 'own' ? lead(p) - lead(q) || size.get(p.id) - size.get(q.id) : size.get(q.id) - size.get(p.id));
const packOf = (b) => packs[packIndex.get(catalog.sets[order.get(b.home_set)].pack)];
const sorted = [...catalog.brushes].sort((x, y) =>
  KIND_ORDER[packOf(x).kind] - KIND_ORDER[packOf(y).kind]
  || bySize(packOf(x), packOf(y))
  || packIndex.get(packOf(x).id) - packIndex.get(packOf(y).id)
  || order.get(x.home_set) - order.get(y.home_set) || x.position - y.position);
for (const b of sorted) {
  const s = setIndex.get(b.home_set);
  if (s === undefined) fail([`brush ${b.id}: its home set ${b.home_set} is not in the catalogue`]);
  const pack = packs[sets[s].pack];
  pack.brushes += 1;
  let picture = 0;
  // A brush with no thumbnail of its own has a placeholder tile, which shows nothing.
  if (pack.pictures && b.preview?.stroke && b.preview.stroke_source !== 'none') {
    const file = join(BRUSHES, 'vault', ...b.preview.stroke.split('/'));
    const state = pictureState(file);
    states[state] += 1;
    if (state === 'image') { picture = 1; toMake.push({ id: b.id, file }); }
  }
  brushes.push({ i: b.id, n: b.display_name || b.name, s, f: b.facet_words.map((w) => facetIndex.get(w)), p: picture });
}
for (const s of sets) packs[s.pack].sets += 1;

const index = {
  note: 'Generated by web/scripts/build-brush-data.mjs from the brush catalogue. Do not edit by hand.',
  counts: {
    brushes: brushes.length,
    sets: sets.length,
    packs: packs.length,
    facets: facets.length,
    withPicture: brushes.filter((b) => b.p).length,
    packsWithPictures: packs.filter((p) => p.pictures).length,
    packsByNameOnly: packs.filter((p) => !p.pictures).length,
  },
  preview: { folder: 'brushes/previews', file: '{id}.webp', width: PREVIEW_WIDTH, height: 162 },
  packs,
  sets,
  facets,
  brushes,
};

// ---- Previews -------------------------------------------------------------------------
if (flag('previews') && toMake.length) {
  const { default: sharp } = await import('sharp');
  const dir = join(mediaDir(a), 'brushes', 'previews');
  mkdirSync(dir, { recursive: true });
  let made = 0;
  let bytes = 0;
  const sizes = new Set();
  const QUEUE = 8;
  for (let at = 0; at < toMake.length; at += QUEUE) {
    await Promise.all(toMake.slice(at, at + QUEUE).map(async ({ id, file }) => {
      const info = await sharp(file).resize({ width: PREVIEW_WIDTH, withoutEnlargement: true }).webp({ quality: 78, effort: 5 }).toFile(join(dir, `${id}.webp`));
      made += 1;
      bytes += info.size;
      sizes.add(`${info.width}x${info.height}`);
    }));
  }
  if (sizes.size === 1) {
    const [w, h] = [...sizes][0].split('x').map(Number);
    index.preview.width = w;
    index.preview.height = h;
  }
  // A picture of a pack that may not show one must never sit in the media folder.
  const allowed = new Set(toMake.map((t) => `${t.id}.webp`));
  const strays = readdirSync(dir).filter((f) => !allowed.has(f));
  console.log(`previews: ${made} written, ${(bytes / 1048576).toFixed(1)} MB, sizes ${[...sizes].join(' ')}`);
  if (strays.length) fail([`${strays.length} file(s) in the previews folder belong to no brush that may show a picture: ${strays.slice(0, 5).join(', ')}`]);
}

const text = JSON.stringify(index) + '\n';
if (flag('check')) {
  const now = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
  if (now !== text) fail(['the committed brush index is out of date: run node web/scripts/build-brush-data.mjs']);
  console.log('brush index is up to date');
} else {
  writeText(OUT, text);
}

const by = (kind) => packs.filter((p) => p.kind === kind);
console.log(`brushes ${index.counts.brushes}, sets ${index.counts.sets}, packs ${index.counts.packs}, facet words ${index.counts.facets}`);
console.log(`packs: ${by('procreate').length} Procreate, ${by('own').length} the owner's own, ${by('seller').length} from sellers`);
console.log(`pictures: ${index.counts.withPicture} brushes may show one (${states.image} real images, ${states.pointer} Git LFS pointers, ${states.missing} missing, ${states.other} not PNG)`);
console.log(`index: ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB`);
if (unknownPacks.length) console.log(`WARNING: packs not in sources.json, shown by name only: ${unknownPacks.join(', ')}`);
if (states.pointer) console.log('WARNING: some stroke pictures are Git LFS pointers, not images. Those brushes ship without a picture.');
