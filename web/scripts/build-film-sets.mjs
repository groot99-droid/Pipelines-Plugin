// The ten finished film sets and the model library, carried over from the old scenes site.
//
//   node web/scripts/build-film-sets.mjs [--room3d <folder>]
//
// Reads <room3d>/site/data/scenes.json and models.json. Writes, under web/site/src/data:
//   film-sets.json   slug, name, story, description, facts, images, clips with posters, credits (kept exactly)
//   models.json      the 74 models
// The stills on a set's page, their order and their captions come from web/site/src/data/sets-keep.json: the hero
// first, then the order of a visit. The rest of the set's stills are listed as "unshown" and no page links them.
// A set that is not in the list shows every still.
// A clip's "bytes" is the size of the original; "web" is the smaller copy made by encode-clips.mjs.
// Only named fields are carried; anything else (for example "sources") is dropped and counted.
// "src" values are places inside the old site folder (img/..., video/..., models/...), never a path
// from a machine. "share_alike" is true where the credits name a share-alike licence, so a page can
// show the licence line. Sizes of resized stills are added from still-sizes.json when it exists.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DATA, LOCAL_PATH, args, room3dDir, readJson, writeText, writeRows, safeName, fail, exists } from './lib/common.mjs';

const a = args();
const site = join(room3dDir(a), 'site');
const srcScenes = join(site, 'data', 'scenes.json');
const srcModels = join(site, 'data', 'models.json');
for (const f of [srcScenes, srcModels]) if (!exists(f)) fail(`STOPPED: missing under the room-3d folder (set HUB_ROOM3D or --room3d): site/data/${f.split(/[\\/]/).pop()}`);

const sizesFile = join(DATA, 'still-sizes.json');
const sizes = exists(sizesFile) ? readJson(sizesFile).stills || {} : {};
const sized = (o) => {
  const s = sizes[o.media];
  return s ? { ...o, width: s.w, height: s.h, sizes: s.sizes.map(([w, h, bytes]) => ({ w, h, bytes })) } : o;
};
const clipFile = join(DATA, 'clip-sizes.json');
const clipSizes = exists(clipFile) ? readJson(clipFile).clips || {} : {};
const keepFile = join(DATA, 'sets-keep.json');
const keep = exists(keepFile) ? readJson(keepFile).sets : {};
const warnings = [];
const problems = [];
const dropped = {};
const noteDropped = (obj, allowed, where) => {
  for (const k of Object.keys(obj)) if (!allowed.has(k)) dropped[`${where}.${k}`] = (dropped[`${where}.${k}`] || 0) + 1;
};
const inside = (src) => typeof src === 'string' && /^(img|video|models)\/[^\\]+$/.test(src) && !src.includes('..');
const bytesOf = (src) => (exists(join(site, src)) ? statSync(join(site, src)).size : null);

// "dawn__Aerial" -> "Aerial, dawn"; "BannerClose" -> "Banner close"; "WLAB2_StreetDoor" -> "Street door".
function imageLabel(name) {
  const [first, second] = name.split('__');
  const tidy = (s) => {
    const words = s.replace(/^[A-Z]+\d+_/, '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[_\s-]+/).filter(Boolean);
    const t = words.join(' ').toLowerCase();
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  return second ? `${tidy(second)}, ${first.replace(/_/g, ' ')}` : tidy(first);
}

// ---- film sets
const old = readJson(srcScenes);
const SET_KEYS = new Set(['slug', 'name', 'story', 'status', 'note', 'description', 'facts', 'images', 'sheet', 'walk', 'download', 'credits', 'clips']);
const sets = [];
for (const s of old.scenes) {
  noteDropped(s, SET_KEYS, 'set');
  const base = `sets-stills/${s.slug}`;
  const names = new Set();
  const images = [];
  for (const src of s.images || []) {
    if (!inside(src)) { problems.push(`${s.slug}: an image is not inside the old site folder`); continue; }
    if (!exists(join(site, src))) { problems.push(`${s.slug}: image file missing: ${src}`); continue; }
    const name = src.split('/').pop().replace(/\.[A-Za-z0-9]+$/, '');
    const media = `${base}/${safeName(name)}`;
    if (names.has(media)) { problems.push(`${s.slug}: two images would share the name ${media}`); continue; }
    names.add(media);
    images.push(sized({ name, label: imageLabel(name), src, media }));
  }
  let picked = images;
  if (keep[s.slug]) {
    picked = [];
    for (const [name, caption] of keep[s.slug]) {
      const im = images.find((i) => i.name === name);
      if (im) picked.push({ ...im, label: caption });
      else warnings.push(`${s.slug}: the kept still ${name} is gone, so it drops out`);
    }
    if (!picked.length) { picked = images; warnings.push(`${s.slug}: no kept still is left, so it shows them all`); }
  } else warnings.push(`${s.slug}: not in the keep list, so it shows every still`);
  const clips = [];
  for (const c of s.clips || []) {
    const clip = { title: c.title };
    if (c.src) {
      if (!inside(c.src) || !exists(join(site, c.src))) { problems.push(`${s.slug}: clip file missing or outside the old site folder`); continue; }
      clip.src = c.src;
      clip.file = c.src.split('/').pop();
      clip.bytes = bytesOf(c.src);
      // The web-sized copy made by encode-clips.mjs, when there is one.
      const web = clipSizes[c.src];
      if (web) {
        clip.web = { media: web.media, width: web.w, height: web.h, seconds: web.seconds, bytes: web.bytes };
        // The lighter copy for a phone.
        if (web.phone) clip.phone = { media: web.phone.media, width: web.phone.w, height: web.phone.h, bytes: web.phone.bytes };
      }
    } else clip.pending = true;
    if (c.poster && inside(c.poster) && exists(join(site, c.poster))) {
      const pname = c.poster.split('/').pop().replace(/\.[A-Za-z0-9]+$/, '');
      // A poster that is also one of the set's stills shares that still's resized files.
      const same = images.find((i) => i.src === c.poster);
      clip.poster = same ? { src: same.src, media: same.media, ...(same.sizes ? { width: same.width, height: same.height, sizes: same.sizes } : {}) }
        : sized({ src: c.poster, media: `${base}/poster-${safeName(pname)}` });
    }
    clips.push(clip);
  }
  const credits = (s.credits || []).map(String);
  const walk = typeof s.walk === 'string' ? (/[?&]walk=([A-Za-z0-9_.-]+\.glb)/.exec(s.walk) || [])[1] : null;
  sets.push({
    id: s.slug,
    slug: s.slug,
    name: s.name,
    story: s.story,
    status: s.status,
    note: s.note || '',
    description: s.description,
    facts: (s.facts || []).map((f) => ({ label: String(f.label), value: String(f.value) })),
    images: picked,
    unshown: images.filter((i) => !picked.some((p) => p.name === i.name)).map(({ name, src, media }) => ({ name, src, media })),
    clips,
    credits,
    share_alike: credits.some((c) => /share-?alike|\bBY-SA\b/i.test(c)),
    walk_file: walk || null, // the old link is dead: only the model's file name is kept
  });
}

// ---- models
const MODEL_KEYS = new Set(['slug', 'kind', 'name', 'group', 'description', 'file', 'thumb', 'triangles', 'bytes', 'joints', 'cloth', 'clips', 'shown', 'hung', 'turn']);
const models = [];
for (const m of readJson(srcModels).models) {
  noteDropped(m, MODEL_KEYS, 'model');
  if (!inside(m.file) || !inside(m.thumb)) { problems.push(`model ${m.slug}: file or thumb is not inside the old site folder`); continue; }
  const out = { id: m.slug };
  for (const k of MODEL_KEYS) if (m[k] !== undefined) out[k] = k === 'clips' ? m.clips.map((c) => ({ id: c.id, label: c.label, loop: Boolean(c.loop) })) : m[k];
  // The thumbnail's resized files, when resize-stills.mjs has made them.
  const t = sizes[`model-thumbs/${m.slug}`];
  if (t) out.thumb_web = { media: `model-thumbs/${m.slug}`, width: t.w, height: t.h, sizes: t.sizes.map(([w, h, bytes]) => ({ w, h, bytes })) };
  models.push(out);
}

const filmDoc = { version: 1, hero: old.site?.hero?.scene || null, stills_note: old.site?.stillsNote || '', sets };
const modelDoc = { version: 1, models }; // checked below, written one model per line
for (const [name, doc] of [['film-sets.json', filmDoc], ['models.json', modelDoc]]) {
  (function walk(v, where) {
    if (typeof v === 'string') { if (LOCAL_PATH.test(v)) problems.push(`${name}: a local path at ${where}`); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
  })(doc, name);
}
const ids = new Set();
for (const x of [...sets, ...models]) { if (ids.has(x.id)) problems.push(`id used twice: ${x.id}`); ids.add(x.id); }
if (problems.length) fail([`STOPPED: nothing written, ${problems.length} problem(s):`, ...problems.map((p) => '  - ' + p)]);

// Readable, but one line per image and per clip, so a resize does not turn into thousands of changed lines.
const oneLine = (text, keys) => text.replace(new RegExp(`^(\\s*)"(${keys})": \\[\\n([\\s\\S]*?)\\n\\1\\]`, 'gm'), (all, pad, key) => {
  const start = all.indexOf('[');
  const rows = JSON.parse(all.slice(start));
  return `${pad}"${key}": [\n${rows.map((r) => `${pad} ${JSON.stringify(r)}`).join(',\n')}\n${pad}]`;
});
writeText(join(DATA, 'film-sets.json'), oneLine(JSON.stringify(filmDoc, null, 1), 'images|unshown|clips|facts') + '\n');
writeRows(join(DATA, 'models.json'), { version: 1 }, 'models', models);
for (const w of warnings) console.log(`WARNING: ${w}`);
const nImg = sets.reduce((n, s) => n + s.images.length, 0);
const nClip = sets.reduce((n, s) => n + s.clips.length, 0);
console.log(`film-sets.json: ${sets.length} sets, ${nImg} stills shown and ${sets.reduce((n, s) => n + s.unshown.length, 0)} left out, ${nClip} clips (${sets.reduce((n, s) => n + s.clips.filter((c) => c.pending).length, 0)} pending)`);
console.log(`  share-alike credit: ${sets.filter((s) => s.share_alike).map((s) => s.slug).join(', ')}`);
console.log(`  no share-alike credit: ${sets.filter((s) => !s.share_alike).map((s) => s.slug).join(', ')}`);
console.log(`  stills with resized files: ${sets.reduce((n, s) => n + s.images.filter((i) => i.sizes).length, 0)} of ${nImg}`);
console.log(`models.json: ${models.length} models (${models.filter((m) => m.kind === 'character').length} characters, ${models.filter((m) => m.kind === 'prop').length} props)`);
const d = Object.entries(dropped);
console.log(d.length ? '  fields dropped: ' + d.map(([k, n]) => `${k} (${n})`).join(', ') : '  fields dropped: none');
