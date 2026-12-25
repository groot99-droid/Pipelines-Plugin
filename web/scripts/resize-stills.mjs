// Resized stills for the site: WebP at 480, 960 and 1600 px wide, metadata stripped.
//
//   node web/scripts/resize-stills.mjs [--what all|covers|scenes|sets|models] [--fetch] [--limit <n>] [--jobs <n>]
//                                      [--room3d <folder>] [--media <folder>]
//
// What it resizes:
//   scenes   every still scenes.json shows: the cover of a scene in production, all stills of a ready scene
//            (--what covers: covers only);
//   sets     every still and clip poster of the ten film sets in film-sets.json;
//   models   the thumbnail of every model in models.json (640 px sources: 480 and 640 px are made).
// Where from: <room3d>/refine_out/<path> for scenes, <room3d>/site/<src> for film sets. No other folder is read.
// With --fetch, a scene still that is not on this machine is downloaded from its address (the public stills
// repositories only) into <media>/_originals first. A scene rendered again keeps its name but has a new
// address: its original is then downloaded again and its WebP files are made again.
// Where to: <media>/stills/<project>/<slug>/<camera>-<width>.webp, <media>/sets-stills/<set>/<name>-<width>.webp
// and <media>/model-thumbs/<model>-<width>.webp.
//
// Safe to stop and to run again: each file is written under a temporary name and then renamed, and
// <media>/stills-manifest.json remembers the size and time of every source it has done, so finished
// work is skipped. At the end it writes web/site/src/data/still-sizes.json (width, height and bytes of
// every resized file, no paths) and rebuilds scenes.json and film-sets.json so pages can set image sizes.
import { statSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join, resolve, dirname, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import sharp from 'sharp';
import { args, room3dDir, mediaDir, readJson, writeJson, writeMap, fail, exists } from './lib/common.mjs';
import { originals } from './lib/originals.mjs';
import { FILES, joinScenes, loadInputs, writeScenes } from './lib/scenes.mjs';

const WIDTHS = [480, 960, 1600];
const QUALITY = 72;
const a = args();
const what = a.what || 'all';
if (!['all', 'covers', 'scenes', 'sets', 'models'].includes(what)) fail('usage: --what all|covers|scenes|sets|models');
const room = room3dDir(a);
const media = mediaDir(a);
const SCENE_ROOT = resolve(room, 'refine_out', 'night2');
const SET_ROOTS = [resolve(room, 'site', 'img'), resolve(room, 'site', 'video')];
const within = (p, root) => p === root || p.startsWith(root + sep);
if (!exists(room)) fail('STOPPED: the room-3d folder was not found. Set HUB_ROOM3D or --room3d.');
mkdirSync(media, { recursive: true });

// ---- the list of work
const inputs = loadInputs();
const jobs = []; // { key, source?: absolute file, url? }
const wanted = new Set();
const add = (key, source, url) => { if (!wanted.has(key)) { wanted.add(key); jobs.push({ key, source, url }); } };
// Byte counts the delivery gave, by address: used to tell whether a file on this machine is the same file.
const bytesOf = new Map();
for (const doc of [inputs.snapshot, inputs.standin]) {
  for (const sc of doc?.scenes || []) for (const st of sc.stills) if (st.url && st.bytes) bytesOf.set(st.url, st.bytes);
}
const HOSTED = /\/night2\/(\d+)\/out\/(esc|lot|wdi|itn)\/(.+)\/(stills_final|stills_r1)\/([^/]+)$/;
let older = 0;
const sceneSource = (st) => {
  let rel = st.path;
  if (!rel && st.url) {
    // No path given: the stills host mirrors refine_out, so the same file may be on this machine.
    // It is used only when its byte count is the one the delivery states.
    let m = null;
    try { m = HOSTED.exec(decodeURIComponent(new URL(st.url).pathname)); } catch { m = null; }
    if (m) {
      const guess = `night2/${m[1]}/${m[2]}/${m[3]}/${m[4]}/${m[5]}`;
      const p = resolve(room, 'refine_out', guess);
      const want = bytesOf.get(st.url);
      if (within(p, SCENE_ROOT) && want && existsSync(p) && statSync(p).size === want) rel = guess;
    }
  }
  if (!rel) return null;
  const p = resolve(room, 'refine_out', rel);
  if (!within(p, SCENE_ROOT)) throw new Error(`a still path leaves the stills folder: ${st.media}`);
  // A file on this machine from an earlier render is not the still the delivery lists: when the delivery
  // states a byte count and this file has another, it is left alone and the address is used instead.
  const want = st.url && bytesOf.get(st.url);
  if (want && existsSync(p) && statSync(p).size !== want) { older++; return null; }
  return p;
};
// Every still of the delivery is resized, also the ones the keep list leaves out, so a change of that list needs no new files.
const scenes = joinScenes({ ...inputs, keep: null });
if (what !== 'sets' && what !== 'models') {
  for (const sc of scenes) {
    const list = sc.state === 'ready' && what !== 'covers' ? sc.stills : sc.cover ? [sc.cover] : [];
    for (const st of list) add(st.media, sceneSource(st), st.url);
  }
}
// Film-set keys are always known, so the sizes file keeps them when only scenes are resized.
const setKeys = new Set();
if (exists(FILES.filmSets)) {
  for (const set of readJson(FILES.filmSets).sets) {
    const list = [...set.images, ...(set.unshown || []), ...set.clips.map((c) => c.poster).filter(Boolean)];
    for (const im of list) {
      setKeys.add(im.media);
      if (what !== 'all' && what !== 'sets') continue;
      const p = resolve(room, 'site', im.src);
      if (!SET_ROOTS.some((r) => within(p, r))) throw new Error(`a film-set image leaves the old site folder: ${im.media}`);
      add(im.media, p, null);
    }
  }
} else if (what === 'all' || what === 'sets') console.log('note: no film-sets.json yet (run build-film-sets.mjs): film sets skipped');
if (exists(FILES.models)) {
  for (const m of readJson(FILES.models).models) {
    const key = `model-thumbs/${m.slug}`;
    setKeys.add(key);
    if (what !== 'all' && what !== 'models') continue;
    const p = resolve(room, 'site', m.thumb);
    if (!within(p, SET_ROOTS[0])) throw new Error(`a model thumbnail leaves the old site folder: ${m.slug}`);
    add(key, p, null);
  }
}
const todo = a.limit ? jobs.slice(0, Number(a.limit)) : jobs;

// ---- the manifest of finished work
const MANIFEST = join(media, 'stills-manifest.json');
let manifest = {};
if (exists(MANIFEST)) { try { manifest = readJson(MANIFEST).stills || {}; } catch { manifest = {}; } }
let dirty = 0;
const saveManifest = () => { writeJson(MANIFEST, { version: 1, widths: WIDTHS, quality: QUALITY, stills: manifest }); origin.save(); dirty = 0; };

const outFile = (key, w) => join(media, ...`${key}-${w}.webp`.split('/'));
const done = (key, st) => {
  const m = manifest[key];
  if (!m || m.srcSize !== st.size || m.srcMtime !== Math.round(st.mtimeMs)) return false;
  return m.sizes.every(([w, , bytes]) => existsSync(outFile(key, w)) && statSync(outFile(key, w)).size === bytes);
};

const origin = originals({ media, bytesOf });

const stat = { made: 0, skipped: 0, kept: 0, stale: [], missing: [], failed: [], files: 0, bytes: 0 };
async function one(job) {
  let source = job.source && existsSync(job.source) ? job.source : null;
  if (!source && a.fetch) source = await origin.get(job);
  if (!source) {
    // Resized on an earlier run and still on disk: keep it, even if the original is not here now.
    // If it was made from another address it is an older picture of the scene, and the end of the run says so.
    const m = manifest[job.key];
    if (m && m.sizes.every(([w, , bytes]) => existsSync(outFile(job.key, w)) && statSync(outFile(job.key, w)).size === bytes)) {
      if (job.url && m.url && m.url !== job.url) stat.stale.push(job.key); else stat.kept++;
    } else stat.missing.push(job.key);
    return;
  }
  const st = statSync(source);
  if (done(job.key, st)) {
    if (job.url && manifest[job.key].url !== job.url) { manifest[job.key].url = job.url; dirty++; }
    stat.skipped++;
    return;
  }
  try {
    const meta = await sharp(source).metadata();
    const sizes = [];
    for (const target of [...new Set(WIDTHS.map((w) => Math.min(w, meta.width)))]) {
      const out = outFile(job.key, target);
      mkdirSync(dirname(out), { recursive: true });
      const info = await sharp(source).rotate().resize({ width: target, withoutEnlargement: true })
        .webp({ quality: QUALITY, effort: 4 }).toFile(out + '.tmp');
      renameSync(out + '.tmp', out);
      sizes.push([info.width, info.height, info.size]);
      stat.files++; stat.bytes += info.size;
    }
    manifest[job.key] = { srcSize: st.size, srcMtime: Math.round(st.mtimeMs), w: meta.width, h: meta.height, sizes };
    if (job.url) manifest[job.key].url = job.url;
    stat.made++;
    if (++dirty >= 40) saveManifest();
  } catch (e) {
    stat.failed.push(`${job.key}: ${String(e.message).split('\n')[0].slice(0, 80)}`);
  }
}

let stopping = false;
process.on('SIGINT', () => { stopping = true; console.log('\nstopping after the stills in hand ...'); });
const t0 = Date.now();
const lanes = Math.max(1, Math.min(Number(a.jobs) || 4, os.cpus().length));
sharp.concurrency(1);
let next = 0;
await Promise.all(Array.from({ length: lanes }, async () => {
  while (!stopping && next < todo.length) {
    const job = todo[next++];
    await one(job);
    const n = stat.made + stat.skipped + stat.kept + stat.stale.length + stat.missing.length + stat.failed.length;
    if (n % 100 === 0) console.log(`  ${n} of ${todo.length} ...`);
  }
}));
saveManifest();

// ---- sizes for the pages: only what the data shows now, and only what is really on disk
const table = {};
for (const key of [...new Set([...wanted, ...setKeys, ...scenes.flatMap((s) => [s.cover, ...s.stills].filter(Boolean).map((x) => x.media))])].sort()) {
  const m = manifest[key];
  if (m && m.sizes.every(([w]) => existsSync(outFile(key, w)))) table[key] = { w: m.w, h: m.h, sizes: m.sizes };
}
writeMap(FILES.sizes, { version: 1, format: 'webp', pattern: '<key>-<width>.webp', sizes: 'width, height, bytes' }, 'stills', table);

const secs = ((Date.now() - t0) / 1000).toFixed(1);
const totalBytes = Object.values(table).reduce((n, m) => n + m.sizes.reduce((x, s) => x + s[2], 0), 0);
console.log(`resized ${stat.made} stills into ${stat.files} files, ${(stat.bytes / 1048576).toFixed(1)} MB, in ${secs} s; ${stat.skipped} already done${stat.kept ? `; ${stat.kept} kept from an earlier run (original not on this machine)` : ''}${origin.stat.fetched ? `; ${origin.stat.fetched} downloaded first${origin.stat.again ? ` (${origin.stat.again} of them again: their address had changed)` : ''}` : ''}`);
if (older) console.log(`${older} still(s) on this machine are from an earlier render (not the byte count the delivery states): their address was used instead`);
console.log(`on disk for the data as it stands: ${Object.keys(table).length} stills, ${(totalBytes / 1048576).toFixed(1)} MB in all`);
if (stat.missing.length) console.log(`NOT FOUND on this machine (${stat.missing.length}): ${stat.missing.slice(0, 8).join(', ')}${stat.missing.length > 8 ? ', ...' : ''}${a.fetch ? '' : '  (try --fetch)'}`);
if (stat.stale.length) console.log(`OLDER PICTURE KEPT (${stat.stale.length}): the delivery lists a new address that could not be had: ${stat.stale.slice(0, 8).join(', ')}${stat.stale.length > 8 ? ', ...' : ''}${a.fetch ? '' : '  (try --fetch)'}`);
if (origin.stat.refused) console.log(`${origin.stat.refused} address(es) are not in the public stills repositories and were not downloaded`);
if (origin.stat.sizeOff.length) console.log(`note: ${origin.stat.sizeOff.length} download(s) are not the size the delivery states: ${origin.stat.sizeOff.slice(0, 8).join(', ')}${origin.stat.sizeOff.length > 8 ? ', ...' : ''}`);
if (stat.failed.length) { console.log(`FAILED (${stat.failed.length}):`); for (const f of stat.failed.slice(0, 10)) console.log('  ' + f); }
if (stopping) console.log('stopped early: run the same command again to carry on');
console.log('written: web/site/src/data/still-sizes.json');

// ---- put the sizes into the data the pages read
writeScenes({ ...inputs, sizes: readJson(FILES.sizes) });
if (exists(FILES.filmSets)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const out = execFileSync(process.execPath, [join(here, 'build-film-sets.mjs'), '--room3d', room], { encoding: 'utf8' });
  console.log(out.trim());
}
process.exit(stat.failed.length ? 1 : 0);
