// Builds what the live brush on /tools/brushes/search/ draws with: each of the owner's own brushes as a shape, a
// grain and the settings the engine reads.
//
//   node web/scripts/build-brush-engine.mjs                 # engine.json, and the images into the media folder
//   node web/scripts/build-brush-engine.mjs --check         # writes nothing; exit 1 if engine.json or an image is out of date
//   node web/scripts/build-brush-engine.mjs --pack monoliners    # look at one pack only; writes no engine.json
//
// Options: --media <folder> (or HUB_MEDIA_DIR, default ../hub-media-local), --library <brushes/library>, and for the
// tests --index, --catalog, --no-catalog and --out. It needs Python 3 for the brush files (build-brush-engine.py, standard
// library only); HUB_PYTHON names another one.
//
// ONLY packs of kind "own" in the brush index are read. The others are not the owner's to publish: a pack of any other
// kind is refused here and again in the Python reader. Two more cases are never published either, and get an image
// made by this script in their place, with "standin" in the manifest saying which:
//   - a shape or grain that ships inside Procreate, which the brush file only names;
//   - a shape or grain that a pack of another kind holds too.
//
// It writes
//   web/site/src/data/tools/brushes/engine.json   { version, folder, brushes: { id: { shape, grain, stamp, params } } }
//   <media>/brushes/engine/<hash>.webp            grey images, one file for each different image
// A shape is stored as coverage (white is paint, already turned over where the brush says so), at most 256 px. A grain
// is at most 512 px. params.fit* are measured from the brush's
// own stroke picture: see lib/brush-raster.mjs.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { REPO, DATA, args, fail, mediaDir, readJson, writeText } from './lib/common.mjs';
import { fitBrush, mips } from './lib/brush-raster.mjs';
import { NEUTRAL } from '../site/src/tools/brushes/engine/model.js';
import { mulberry32 } from '../site/src/tools/brushes/engine/rng.js';

const a = args();
const SHAPE_MAX = 256;
const GRAIN_MAX = 512;
const FIT = { w: 530, h: 162 };
const FOLDER = 'brushes/engine';
const library = resolve(a.library || join(REPO, 'brushes', 'library'));
const OUT = a.out ? resolve(a.out) : join(DATA, 'tools', 'brushes', 'engine.json');
const index = readJson(a.index || join(DATA, 'tools', 'brushes', 'index.json'));
const catalogFile = a.catalog || join(REPO, 'brushes', 'catalog', 'catalog.json');

// Brushes the engine cannot draw so that anyone would know them, judged by eye beside their pictures. They get no entry,
// and the page shows their picture.
const AS_PICTURE = new Set([
  'b_9b6b0e40d5a6', // Charcoal Light Smudged: a faint shape under a very dark grain, it comes out with a seventh of its ink
  'b_28173b68bdc5', // Wet Filbert: its shape ships inside Procreate, and without it the bristles are gone
  'b_a59c7d7b9b03', // Filbert: the same
  'b_8b553f1a586f', // Dry Streaky: the same, a smooth smear with no streaks
  'b_1818f529fc77', // Jackson Pollock: the same, a pale cloud and no splashes
  'b_a48866ca1ece', // AN Splattering: the same, a few round spots
  'b_096eec0fb3c5', // Dry Brush Smudge: a soft grey band where the picture has scratches
  'b_ca664d8fe2e8', // Toner ink: a net of dots where the picture has a soft cloud
  'b_fa6e22c05ed0', // AN Blunt Dry: a made grain, full of white holes
  'b_29ae861995b6', // AN Japanese Watercolour: the same
  'b_931bf575a88c', // Ink stamp: a made grain, an even grey where the picture is all blots
]);

// ---- Whose brushes --------------------------------------------------------------------
const kinds = new Map(index.packs.map((p) => [p.id, p.kind]));
if (a.check === true && a.pack) fail(['--check looks at every pack: leave --pack out']);
const wanted = a.pack ? String(a.pack).split(',') : index.packs.filter((p) => p.kind === 'own').map((p) => p.id);
const refused = wanted.filter((id) => kinds.get(id) !== 'own');
if (refused.length) fail(refused.map((id) => `REFUSED: ${id} is of kind "${kinds.get(id) ?? 'unknown'}". Only the owner's own packs may be read.`));
const packOf = new Map(index.brushes.map((b) => [b.i, index.packs[index.sets[b.s].pack].id]));
const names = new Map(index.brushes.map((b) => [b.i, b.n]));

// The images that packs of another kind hold, by the catalogue's own image ids. No file of theirs is opened.
// Without the catalogue nobody can tell, so nothing is built. A test that has none says so with --no-catalog.
const theirs = new Set();
if (a['no-catalog'] !== true) {
  if (!existsSync(catalogFile)) fail([`${catalogFile} is missing. It says which images packs of another kind hold, and those may not be published.`]);
  for (const b of readJson(catalogFile).brushes) {
    if (kinds.get(packOf.get(b.id)) === 'own') continue;
    for (const p of [b.preview?.shape, b.preview?.grain]) if (p) theirs.add(p.split('/').pop().split('.')[0]);
  }
}

// ---- Images made here, for the ones that are not published ----------------------------
const disc = (size, squash, edge) => {
  const h = Math.round(size * squash);
  const data = new Uint8Array(size * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < size; x += 1) data[y * size + x] = Math.round(255 * edge(Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / h * 2 - 1)));
  return { data, w: size, h };
};
const feather = (f) => (r) => { const t = Math.min(1, Math.max(0, (1 - r) / f)); return t * t * (3 - 2 * t); };
const soft = (sigma) => (r) => (r >= 1 ? 0 : Math.exp(-0.5 * (r / sigma) ** 2) * (1 - r ** 4));
function noise(size, cells, seed) {
  const next = mulberry32(seed);
  const out = new Float32Array(size * size);
  let amp = 1; let total = 0;
  for (const n of cells) {
    const grid = Float32Array.from({ length: n * n }, () => next());
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
      const gx = x / size * n; const gy = y / size * n;
      const ix = Math.floor(gx); const iy = Math.floor(gy);
      const s = (t) => t * t * (3 - 2 * t);
      const at = (i, j) => grid[(j % n) * n + (i % n)];
      const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * s(gx - ix);
      const low = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * s(gx - ix);
      out[y * size + x] += amp * (top + (low - top) * s(gy - iy));
    }
    total += amp; amp *= 0.6;
  }
  return out.map((v) => v / total);
}
function blotch() {
  const n = noise(SHAPE_MAX, [5, 11, 23, 47], 11);
  const round = disc(SHAPE_MAX, 1, (r) => Math.min(1, r)); // no more than 1: a byte that runs over would ink the corners
  return { blotch: true, w: SHAPE_MAX, h: SHAPE_MAX, data: round.data.map((r, i) => (r === 255 ? 0 : Math.round(255 * Math.min(1, Math.max(0, (0.98 - r / 255 - (n[i] - 0.35) * 0.9) * 5)) * (0.55 + 0.45 * n[i])))) };
}
function madeShape(name) {
  const n = name || '';
  if (/preset-ultra-soft/i.test(n)) return disc(SHAPE_MAX, 1, soft(0.4));
  if (/preset-medium-hard/i.test(n)) return disc(SHAPE_MAX, 1, feather(0.15));
  if (/preset-hard|round-dots/i.test(n)) return disc(SHAPE_MAX, 1, feather(0.03));
  if (/preset-medium/i.test(n)) return disc(SHAPE_MAX, 1, feather(0.5));
  if (/preset-soft/i.test(n)) return disc(SHAPE_MAX, 1, soft(0.3));
  if (/preset-oval/i.test(n)) return disc(SHAPE_MAX, 0.5, feather(0.12));
  return blotch();
}
function madeGrain(stamp) {
  // Fine and faint: a strong one gives every brush that needs it the same blotches. On a stamp it is fainter still,
  // because one press shows it as it is, where a stroke evens it out.
  const [much, level] = stamp ? [0.25, 0.9] : [0.9, 0.78];
  const n = noise(GRAIN_MAX, [128, 256], 7);
  return { w: GRAIN_MAX, h: GRAIN_MAX, data: Uint8Array.from(n, (v) => Math.round(255 * Math.min(1, Math.max(0, (v - 0.5) * much + level)))) };
}

// ---- Images ---------------------------------------------------------------------------
async function grey(file, max) {
  const { data, info } = await sharp(file).flatten({ background: '#000' }).resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true })
    .toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
  const one = info.channels === 1 ? data : data.filter((_, i) => i % info.channels === 0);
  return { data: new Uint8Array(one), w: info.width, h: info.height };
}
const dir = join(mediaDir(a), ...FOLDER.split('/'));
const files = new Map();          // file name -> {image, lossless}
function keep(image, lossless) {
  const name = createHash('sha256').update(`${image.w}x${image.h}:`).update(image.data).digest('hex').slice(0, 16) + '.webp';
  if (!files.has(name)) files.set(name, { image, lossless });
  return name;
}
// Mostly black and white, like a screen or a hatch: lossy squeezing would leave grey dirt round its edges.
const crisp = ({ data }) => data.reduce((n, v) => n + (v < 8 || v > 247 ? 1 : 0), 0) > data.length * 0.6;
const flat = ({ data }) => { let lo = 255; let hi = 0; for (const v of data) { if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo < 6; };

// ---- Settings -------------------------------------------------------------------------
const short = (v) => (typeof v === 'number' ? Number(v.toPrecision(4)) : v);
function settings(p) {
  const out = {};
  for (const [key, neutral] of Object.entries(NEUTRAL)) {
    let v = p[key];
    if (v === undefined || v === null) continue;
    if (v.points) {
      // A curve that is the plain diagonal says nothing.
      const pts = v.points.map((t) => t.match(/-?[\d.]+(?:e-?\d+)?/gi).map(Number));
      if (pts.every(([x, y]) => Math.abs(x - y) < 1e-3)) continue;
      v = { points: pts.map(([x, y]) => `{${short(x)}, ${short(y)}}`) };
    } else v = short(v);
    if (v !== neutral) out[key] = v;
  }
  return out;
}
// A brush holds a taper for the finger and, in the newer files, one for the pen. The picture shows one of them.
const TAPER = ['StartLength', 'EndLength', 'Size', 'Opacity'];
function tapers(raw) {
  const pen = Object.fromEntries(TAPER.map((t) => ['taper' + t, raw['pencilTaper' + t] ?? 0]));
  const both = TAPER.some((t) => typeof raw['pencilTaper' + t] === 'number') ? [settings({ ...raw, ...pen }), settings(raw)] : [settings(raw)];
  // Some pictures end square although the file asks for a taper to nothing. So each taper is tried without its size, too.
  for (const o of [...both]) if (o.taperSize > 0) both.push(Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'taperSize')));
  const seen = new Set();
  return both.filter((o) => { const t = JSON.stringify(o); return !seen.has(t) && seen.add(t); });
}
// Orientation 1 to 4 turns an image by nothing, a half, a quarter and three quarters (read off the pictures).
const TURNS = { 2: 2, 3: 1, 4: 3 };
function turn({ data, w, h }, quarters) {
  let img = { data, w, h };
  for (let n = 0; n < quarters; n += 1) {
    const out = new Uint8Array(img.w * img.h);
    for (let y = 0; y < img.h; y += 1) for (let x = 0; x < img.w; x += 1) out[x * img.h + (img.h - 1 - y)] = img.data[y * img.w + x];
    img = { data: out, w: img.h, h: img.w };
  }
  return img;
}

// The stroke pictures on the site are stretched so that a faint stroke can be seen: the 99.5th percentile of the ink
// becomes full ink (brushes/pipeline/png_io.py, stretch). The brush is fitted to what people see there.
function stretched(alpha) {
  const ink = alpha.filter((v) => v > 0).sort();
  const full = Math.max(16, ink[Math.ceil(0.995 * ink.length) - 1] ?? 16);
  return Float32Array.from(alpha, (v) => Math.min(1, v / full));
}

// ---- Read, resize, fit ----------------------------------------------------------------
const work = mkdtempSync(join(tmpdir(), 'brush-engine-'));
const entries = {};
const scores = [];
let blunt = 0;
const standins = { shape: 0, grain: 0 };
try {
  try {
    execFileSync(process.env.HUB_PYTHON || 'python', ['-I', join(dirname(fileURLToPath(import.meta.url)), 'build-brush-engine.py'),
      '--pipeline', join(REPO, 'brushes', 'pipeline'), '--library', library, '--out', work, ...wanted], { stdio: ['ignore', 'inherit', 'pipe'] });
  } catch (e) { fail([`the brush files could not be read: ${String(e.stderr || e.message).trim()}`]); }
  const read = readJson(join(work, 'brushes.json'));
  const cache = new Map();
  const load = async (file, max) => { const key = file + max; if (!cache.has(key)) cache.set(key, await grey(join(work, file), max)); return cache.get(key); };

  for (const { i: id } of index.brushes) {
    const b = read[id];
    if (!b || AS_PICTURE.has(id) || !wanted.includes(packOf.get(id))) continue;
    const standin = [];
    let options = tapers(b.params);
    const mayUse = (t) => t.file && t.source === 'embedded' && !theirs.has(t.texture);

    let shape;
    let turned = 0;
    if (mayUse(b.shape)) {
      const img = await load(b.shape.file, SHAPE_MAX);
      shape = b.params.shapeInverted === true ? { ...img, data: img.data.map((v) => 255 - v) } : img;
      turned = TURNS[b.params.shapeOrientation] || 0;
    } else { shape = madeShape(b.shape.name); standin.push('shape'); if (shape.blotch) options = options.map((o) => ({ ...o, shapeRandomise: true })); }

    let grain = null;
    if (mayUse(b.grain)) {
      grain = turn(await load(b.grain.file, GRAIN_MAX), TURNS[b.params.textureOrientation] || 0);
    } else if (b.grain.source === 'bundled' || b.grain.file) { grain = madeGrain(b.params.stamp === true); standin.push('grain'); }
    if (grain && flat(grain)) grain = null;
    if (!grain) for (const o of options) for (const k of Object.keys(o)) if (k.startsWith('texture')) delete o[k];

    const stamp = b.params.stamp === true;
    let best = { params: options[0], turned, like: null };
    const seen = b.picture && await sharp(join(work, b.picture)).ensureAlpha().extractChannel(3).stats();
    if (seen && seen.channels[0].mean > 0.5) {                    // one brush has an empty picture: nothing to fit to
      const { data } = await sharp(join(work, b.picture)).ensureAlpha().extractChannel(3).resize(FIT.w, FIT.h, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
      const picture = stretched(data);
      // The settings leave a choice or two open. The picture decides, the first one winning a near draw.
      for (const quarters of turned ? [turned, 0] : [0]) for (const params of options) {
        const { like, ends, ...fit } = fitBrush(params, stamp, mips(turn(shape, quarters)), grain && mips(grain), picture, FIT.w, FIT.h);
        // The ends count as much as the whole: a point where the picture ends square makes it another brush.
        const score = stamp ? like : (like + ends) / 2;
        if (best.like !== null && score < best.score + 0.02) continue;
        best = { like, score, turned: quarters, params: { ...params, ...Object.fromEntries(Object.entries(fit).filter(([k, v]) => v !== NEUTRAL[k])) } };
      }
      if (!stamp && options.some((o) => o.taperSize > 0) && !(best.params.taperSize > 0)) blunt += 1;
      scores.push({ id, score: best.like, standin: standin.join('+'), pack: b.pack });
    }
    for (const s of standin) standins[s] += 1;
    entries[id] = { shape: keep(turn(shape, best.turned), true), grain: grain && keep(grain, crisp(grain)), stamp, params: best.params, ...(standin.length ? { standin } : {}) };
  }
} finally { rmSync(work, { recursive: true, force: true }); }

const missing = index.brushes.filter((b) => wanted.includes(packOf.get(b.i)) && !entries[b.i] && !AS_PICTURE.has(b.i));
if (missing.length) fail([`${missing.length} brush(es) of the index are not in the brush files: ${missing.slice(0, 5).map((b) => b.i).join(', ')}`]);

// ---- Write ----------------------------------------------------------------------------
const rows = Object.entries(entries).map(([id, e]) => `${JSON.stringify(id)}:${JSON.stringify(e)}`).join(',\n');
const text = `{"version":1,"folder":${JSON.stringify(FOLDER)},"brushes":{\n${rows}\n}}\n`;
const check = a.check === true;
if (check) {
  const now = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
  if (now !== text) fail([`${OUT} is out of date: run node web/scripts/build-brush-engine.mjs`]);
  const gone = [...files.keys()].filter((f) => !existsSync(join(dir, f)));
  if (gone.length) fail([`${gone.length} image(s) are not in ${dir}: run node web/scripts/build-brush-engine.mjs with the right --media`]);
  const extra = readdirSync(dir).filter((f) => !files.has(f));
  if (extra.length) fail([`${extra.length} file(s) in ${dir} belong to no brush: ${extra.slice(0, 5).join(', ')}`]);
  const broken = [];
  for (const [f, { image }] of files) {
    const ok = await sharp(join(dir, f)).raw().toBuffer({ resolveWithObject: true }).then(({ info }) => info.width === image.w && info.height === image.h, () => false);
    if (!ok) broken.push(f);
  }
  if (broken.length) fail([`${broken.length} image(s) in ${dir} are damaged: ${broken.slice(0, 5).join(', ')}`]);
  console.log('engine.json and its images are up to date');
} else {
  mkdirSync(dir, { recursive: true });
  for (const [name, { image, lossless }] of files) {
    const at = join(dir, name);
    if (existsSync(at)) continue;
    writeFileSync(at, await sharp(image.data, { raw: { width: image.w, height: image.h, channels: 1 } }).webp(lossless ? { lossless: true, effort: 5 } : { quality: 80, effort: 5 }).toBuffer());
  }
  if (!a.pack) {
    // An image no brush uses any more must not stay in the media folder.
    for (const f of readdirSync(dir)) if (/^[0-9a-f]{16}\.webp$/.test(f) && !files.has(f)) rmSync(join(dir, f));
    writeText(OUT, text);
  }
}
const bytes = [...files.keys()].map((f) => join(dir, f)).filter(existsSync).reduce((n, f) => n + statSync(f).size, 0);
const shapes = new Set(Object.values(entries).map((e) => e.shape)).size;
console.log(`brushes ${Object.keys(entries).length} from ${wanted.length} packs of the owner's own`);
console.log(`images: ${shapes} shapes and ${files.size - shapes} grains, ${(bytes / 1048576).toFixed(1)} MB`);
console.log(`made here in place of an image that is not published: ${standins.shape} shapes, ${standins.grain} grains`);
console.log(`drawn without the size taper of their file, because their picture ends blunt: ${blunt}`);
console.log(`engine.json: ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB, ${(gzipSync(text).length / 1024).toFixed(0)} KB with gzip`);
if (scores.length) {
  scores.sort((x, y) => x.score - y.score);
  const at = (q) => scores[Math.floor(q * (scores.length - 1))].score.toFixed(2);
  console.log(`likeness to the brush's own picture, blurred, 1 is the same: lowest ${at(0)}, a tenth below ${at(0.1)}, middle ${at(0.5)}, a tenth above ${at(0.9)}`);
  if (a.worst) for (const l of scores.slice(0, Number(a.worst) || 20)) console.log(`  ${l.score.toFixed(2)} ${l.id} ${l.pack} ${names.get(l.id)} ${l.standin}`);
}
