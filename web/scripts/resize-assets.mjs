// Resized stills for the asset library: WebP at 320 and 640 px wide, each in its own shape, metadata stripped.
//
//   node web/scripts/resize-assets.mjs [--fetch] [--again] [--jobs <1 to 3>] [--limit <n>] [--media <folder>]
//
// An asset with a cutout (its still on a see-through ground) is made from the cutout, and the see-through ground is kept.
// The others (every HDRI) are made from the still. A download with no see-through part is not taken for a cutout.
//
// It reads web/site/src/data/assets.snapshot.json (take-assets.mjs). With --fetch a still is downloaded from its
// address, in the public stills repositories only, into <media>/_originals/asset-stills. The address of each download is
// written down in a list of its own, so a still that was rendered again and has a new address is downloaded and made
// again; nothing needs deleting by hand. The run names every download whose size is not the one the index states: with
// --fetch --again those are downloaded once more, for a still that was replaced at the same address.
// Where to: <media>/asset-stills/<kind>/<id>-<width>.webp. A file there that belongs to no asset of the snapshot is
// deleted, and so is its original, so nothing of an asset that was taken off the page stays in the media folder.
//
// Safe to stop and to run again: each file is written under a temporary name and then renamed, and
// <media>/assets-manifest.json remembers what is done. A change of WIDTHS or QUALITY makes everything again, one of
// CUTOUT_QUALITY makes the cutouts again.
// At the end it writes web/site/src/data/asset-sizes.json: width, height and bytes of every file that is on disk, and
// "cutouts", the assets whose files there are cutouts. The page goes by that list.
// An asset that is not in it shows as a slate with no picture.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import sharp from 'sharp';
import { DATA, args, exists, fail, mediaDir, readJson, writeJson, writeMap } from './lib/common.mjs';
import { originals } from './lib/originals.mjs';

const WIDTHS = [320, 640];
const QUALITY = 72;
const CUTOUT_QUALITY = 72;
const a = args();
const media = mediaDir(a);
if (!exists(join(DATA, 'assets.snapshot.json'))) fail('STOPPED: no assets.snapshot.json. Run take-assets.mjs first.');
const { assets } = readJson(join(DATA, 'assets.snapshot.json'));
const ROOT = join(media, 'asset-stills');
mkdirSync(ROOT, { recursive: true });

const MANIFEST = join(media, 'assets-manifest.json');
const how = `${WIDTHS.join(' ')} q${QUALITY}`;
let manifest = {};
if (exists(MANIFEST)) { try { const m = readJson(MANIFEST); if (m.how === how) manifest = m.stills; } catch { manifest = {}; } }
const jobs = assets.map((e) => ({ key: `asset-stills/${e.kind}/${e.id}`, url: e.cutout ?? e.still, bytes: e.cutout ? e.cutout_bytes : e.bytes, cut: !!e.cutout }));
const cutKeys = new Set(jobs.filter((j) => j.cut).map((j) => j.key));
// A cutout has a file name of its own, so the dark still it takes the place of belongs to no asset and is deleted.
const origin = originals({ media, bytesOf: new Map(), list: '_addresses-assets.json', endOf: (key) => (cutKeys.has(key) ? '.webp' : '.jpg') });
let dirty = 0;
const save = () => { writeJson(MANIFEST, { version: 1, how, stills: manifest }); origin.save(); dirty = 0; };

const outFile = (key, w) => join(media, ...`${key}-${w}.webp`.split('/'));
const onDisk = (key, m) => m.sizes.every(([w, , bytes]) => existsSync(outFile(key, w)) && statSync(outFile(key, w)).size === bytes);

const sizeOff = (job) => !!job.bytes && existsSync(origin.fileOf(job.key)) && statSync(origin.fileOf(job.key)).size !== job.bytes;
const todo = a.limit ? jobs.slice(0, Number(a.limit)) : jobs;
const stat = { made: 0, skipped: 0, files: 0, bytes: 0, stale: [], missing: [], failed: [] };

async function one(job) {
  const had = manifest[job.key];
  const again = !!a.fetch && !!a.again && sizeOff(job);
  if (!again && had && had.url === job.url && (!job.cut || had.cut === CUTOUT_QUALITY) && onDisk(job.key, had)) { stat.skipped++; return; }
  const source = a.fetch ? await origin.get(job, { again }) : null;
  if (!source) {
    // An older picture of the same asset stays until the new one can be had; the end of the run says so.
    if (had && onDisk(job.key, had)) stat.stale.push(job.key); else { delete manifest[job.key]; stat.missing.push(job.key); }
    return;
  }
  try {
    const meta = await sharp(source).metadata();
    if (job.cut && (await sharp(source).stats()).isOpaque) throw new Error('the cutout has no see-through part');
    const sizes = [];
    for (const target of [...new Set(WIDTHS.map((w) => Math.min(w, meta.width)))]) {
      const out = outFile(job.key, target);
      mkdirSync(dirname(out), { recursive: true });
      const info = await sharp(source).resize({ width: target, withoutEnlargement: true }).webp({ quality: job.cut ? CUTOUT_QUALITY : QUALITY, effort: 5 }).toFile(out + '.tmp');
      renameSync(out + '.tmp', out);
      sizes.push([info.width, info.height, info.size]);
      stat.files++; stat.bytes += info.size;
    }
    manifest[job.key] = { url: job.url, from: statSync(source).size, w: meta.width, h: meta.height, ...(job.cut && { cut: CUTOUT_QUALITY }), sizes };
    stat.made++;
    if (++dirty >= 40) save();
  } catch (e) {
    delete manifest[job.key];
    stat.failed.push(`${job.key}: ${String(e.message).split('\n')[0].slice(0, 80)}`);
  }
}

let stopping = false;
process.on('SIGINT', () => { stopping = true; console.log('\nstopping after the stills in hand ...'); });
const t0 = Date.now();
sharp.concurrency(1);
let next = 0;
await Promise.all(Array.from({ length: Math.max(1, Math.min(3, Number(a.jobs) || 3)) }, async () => {
  while (!stopping && next < todo.length) {
    await one(todo[next++]);
    if (next % 250 === 0) console.log(`  ${next} of ${todo.length} ...`);
  }
}));

// ---- what no asset of the snapshot owns goes, here and in the notes
const wanted = new Set(jobs.map((j) => j.key));
for (const key of Object.keys(manifest)) if (!wanted.has(key)) delete manifest[key];
const keep = new Set(Object.entries(manifest).flatMap(([key, m]) => m.sizes.map(([w]) => outFile(key, w))));
let removed = stopping ? 0 : origin.prune('asset-stills', wanted);
if (!stopping) (function walk(dir) {
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) walk(p);
    else if (!keep.has(p) && /\.webp(\.tmp)?$/.test(d.name) && !relative(ROOT, p).split(sep).includes('..')) { rmSync(p); removed++; }
  }
})(ROOT);
save();

const table = {}, cutouts = [];
for (const { key } of jobs) {
  const m = manifest[key], name = key.slice('asset-stills/'.length);
  if (!m || !onDisk(key, m)) continue;
  table[name] = m.sizes;
  if (m.cut) cutouts.push(name);
}
writeMap(join(DATA, 'asset-sizes.json'), { version: 1, format: 'webp', pattern: 'asset-stills/<key>-<width>.webp', sizes: 'width, height, bytes', cutouts }, 'stills', table);

const MB = (n) => `${(n / 1e6).toFixed(1)} MB`;
const shown = Object.keys(table).map((k) => manifest[`asset-stills/${k}`]);
const per = WIDTHS.map((w, i) => `${w} px ${MB(shown.reduce((t, m) => t + (m.sizes[i]?.[2] ?? 0), 0))}`).join(', ');
console.log(`made ${stat.made} stills into ${stat.files} files, ${MB(stat.bytes)}, in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${stat.skipped} already done; ${origin.stat.fetched} downloaded${origin.stat.again ? ` (${origin.stat.again} again: their address had changed)` : ''}`);
console.log(`on disk for the snapshot: ${shown.length} of ${jobs.length} stills (${cutouts.length} of ${cutKeys.size} cutouts), in ${MB(shown.reduce((t, m) => t + m.from, 0))}, out ${MB(shown.reduce((t, m) => t + m.sizes.reduce((x, s) => x + s[2], 0), 0))} (${per})`);
const off = jobs.filter(sizeOff).map((j) => j.key);
if (removed) console.log(`deleted ${removed} file(s) that belong to no asset of the snapshot`);
const some = (list) => `${list.slice(0, 8).join(', ')}${list.length > 8 ? ', ...' : ''}`;
if (off.length) console.log(`NOT THE SIZE THE INDEX STATES (${off.length}): ${some(off)}  (--fetch --again downloads them once more)`);
if (stat.missing.length) console.log(`NOT HAD (${stat.missing.length}): ${some(stat.missing)}${a.fetch ? '' : '  (try --fetch)'}`);
if (stat.stale.length) console.log(`OLDER PICTURE KEPT (${stat.stale.length}): ${some(stat.stale)}${a.fetch ? '' : '  (try --fetch)'}`);
if (stat.failed.length) { console.log(`FAILED (${stat.failed.length}):`); for (const f of stat.failed.slice(0, 10)) console.log('  ' + f); }
if (stopping) console.log('stopped early: run the same command again to carry on');
console.log('written: web/site/src/data/asset-sizes.json');
process.exit(stat.failed.length || (a.fetch && stat.missing.length) ? 1 : 0);
