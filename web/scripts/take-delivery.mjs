// Takes a delivery file and makes it the snapshot the site is built from.
//
//   node web/scripts/take-delivery.mjs <file> [--check]
//
// The file is checked against web/schemas/delivery.schema.json and against the scene catalogue.
// It is REFUSED (reasons printed, exit 1, the last good snapshot left as it is) when:
//   - it is not valid JSON, or does not fit the schema;
//   - it lists fewer scenes than the catalogue, or a catalogue scene is missing, or an id comes twice;
//   - any text in it holds a path from someone's machine (drive letter, user folder);
//   - a scene is "ready" with no look time, or its project, family or scene name disagrees with its id.
// Otherwise it writes web/site/src/data/delivery.snapshot.json and prints the counts.
// Both forms are accepted: a still as an object or as a plain address, and "looked" for "looked_at".
// Only the fields the site uses are kept. --check runs every test and writes nothing.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import {
  DATA, SCHEMAS, LOCAL_PATH, HELD_FAMILIES, PROJECT_CODES, args, readJson, writeRows, neverListed, cameraOfUrl, exists,
} from './lib/common.mjs';

const a = args();
const SNAPSHOT = join(DATA, 'delivery.snapshot.json');
const src = a._[0];

function refuse(reasons) {
  console.error(`REFUSED: ${reasons.length} reason(s). Nothing was written.`);
  for (const r of reasons.slice(0, 40)) console.error('  - ' + r);
  if (reasons.length > 40) console.error(`  ... and ${reasons.length - 40} more`);
  if (exists(SNAPSHOT)) {
    try {
      const last = readJson(SNAPSHOT);
      console.error(`The site keeps the last good snapshot: generated ${last.generated}, taken ${last.taken}, ${last.scenes.length} scenes.`);
    } catch { console.error('The existing snapshot could not be read either.'); }
  } else console.error('There is no earlier snapshot: the scene pages cannot be built until a file is accepted.');
  process.exit(1);
}

if (!src) { console.error('usage: node web/scripts/take-delivery.mjs <delivery.json> [--check]'); process.exit(2); }
if (!exists(resolve(src))) refuse([`the file is not there: ${a._[0].split(/[\\/]/).pop()}`]);
const catFile = join(DATA, 'scene-catalogue.json');
if (!exists(catFile)) refuse(['there is no scene catalogue yet: run build-catalogue.mjs first']);
const catalogue = readJson(catFile).scenes;

let raw, doc;
try { raw = readFileSync(resolve(src), 'utf8').replace(/^\uFEFF/, ''); doc = JSON.parse(raw); }
catch (e) { refuse([`not valid JSON: ${String(e.message).slice(0, 160)}`]); }

const reasons = [];

// 1. No path from someone's machine, in any text of the file. Reported by place, never quoted.
(function walk(v, where) {
  if (typeof v === 'string') {
    if (LOCAL_PATH.test(v)) reasons.push(`${where}: a path from someone's machine (drive letter or user folder)`);
  } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (LOCAL_PATH.test(k)) reasons.push(`${where}: a field name holds a path from someone's machine`);
      walk(x, where === 'scenes' && v.id ? `scene ${v.id}, ${k}` : (Array.isArray(doc?.scenes) && v.id && typeof v.id === 'string' ? `scene ${v.id}, ${k}` : `${where}.${k}`));
    }
  }
})(doc, 'file');

// 2. The schema.
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(readJson(join(SCHEMAS, 'delivery.schema.json')));
if (!validate(doc)) {
  const seen = new Set();
  for (const e of validate.errors) {
    if (e.keyword === 'oneOf' || e.keyword === 'anyOf') continue;
    // A still may be an address or an object: do not report "must be string" for an object.
    if (e.message === 'must be string' && /\/stills\/\d+$/.test(e.instancePath)) continue;
    if (e.message === 'must be null' && /\/(clip|walk)$/.test(e.instancePath)) continue;
    const where = e.instancePath.replace(/^\/scenes\/(\d+)/, (_, n) => `scene ${doc.scenes?.[n]?.id ?? '#' + n}`);
    const line = `schema: ${where || 'top level'} ${e.message}`;
    if (!seen.has(line)) { seen.add(line); reasons.push(line); }
  }
  if (!seen.size) reasons.push('schema: the file does not fit delivery.schema.json');
}
if (reasons.length || !Array.isArray(doc?.scenes)) refuse(reasons.length ? reasons : ['no "scenes" list']);

// 3. Against the catalogue.
const byId = new Map();
for (const s of doc.scenes) {
  if (byId.has(s.id)) reasons.push(`listed twice: ${s.id}`);
  byId.set(s.id, s);
}
if (doc.scenes.length < catalogue.length) reasons.push(`lists ${doc.scenes.length} scenes; the catalogue has ${catalogue.length} and every one must be listed`);
const missing = catalogue.filter((c) => !byId.has(c.id)).map((c) => c.id);
if (missing.length) reasons.push(`${missing.length} catalogue scene(s) missing: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ', ...' : ''}`);
const catIds = new Set(catalogue.map((c) => c.id));
const unknown = doc.scenes.filter((s) => !catIds.has(s.id)).map((s) => s.id);

// 4. Each scene, normalised.
const warnings = [];
const count = { dropped: 0, heldStills: 0, plainAddress: 0, lookedOld: 0 };
const stillOf = (st) => {
  const o = typeof st === 'string' ? { url: st } : st;
  if (typeof st === 'string') count.plainAddress++;
  const out = { camera: o.camera || cameraOfUrl(o.url), url: o.url };
  for (const k of ['path', 'width', 'height', 'bytes', 'sha256']) if (o[k] !== undefined && o[k] !== null) out[k] = o[k];
  return out;
};
const scenes = [];
for (const cat of catalogue) {
  const s = byId.get(cat.id);
  if (!s) continue;
  const [project, ...rest] = s.id.split('/');
  if (s.project !== project) reasons.push(`${s.id}: project "${s.project}" disagrees with the id`);
  if (s.scene !== rest.join('/')) reasons.push(`${s.id}: scene name disagrees with the id`);
  if (s.family !== cat.family) reasons.push(`${s.id}: family "${s.family}" is not the catalogue's "${cat.family}"`);
  if (s.tier !== cat.tier) warnings.push(`${s.id}: tier ${s.tier} here, ${cat.tier} in the catalogue (the catalogue's is used on the site)`);
  if (s.looked !== undefined && s.looked_at === undefined) count.lookedOld++;
  let looked = s.looked_at ?? s.looked ?? null;
  if (looked !== null && Number.isNaN(Date.parse(looked))) { reasons.push(`${s.id}: the look time is not a date`); looked = null; }
  if (s.status === 'ready' && !looked) reasons.push(`${s.id}: "ready" but no look time`);

  let stills = s.stills.map(stillOf);
  const before = stills.length;
  stills = stills.filter((st) => !neverListed(st.url) && !neverListed(st.camera) && !(st.path && neverListed(st.path)));
  count.dropped += before - stills.length;
  const seenCam = new Set();
  for (const st of stills) {
    if (seenCam.has(st.camera)) reasons.push(`${s.id}: two stills named ${st.camera}`);
    seenCam.add(st.camera);
  }
  if (HELD_FAMILIES.has(`${cat.project}/${cat.family}`)) { count.heldStills += stills.length; stills = []; }

  const out = {
    id: s.id, project: cat.project, family: cat.family, scene: cat.scene, title: s.title ?? null, tier: cat.tier,
    status: s.status, looked_at: looked, updated: s.updated ?? null, stills,
  };
  if (s.status === 'ready' && !stills.length) warnings.push(`${s.id}: "ready" with no stills to show: it will be a title slate`);
  for (const k of ['clip', 'walk']) {
    if (s[k] && !HELD_FAMILIES.has(`${cat.project}/${cat.family}`)) out[k] = { url: s[k].url, bytes: s[k].bytes };
  }
  scenes.push(out);
}
if (reasons.length) refuse(reasons);

// 5. Accepted.
const ready = scenes.filter((s) => s.status === 'ready').length;
const withStills = scenes.filter((s) => s.stills.length).length;
const stillCount = scenes.reduce((n, s) => n + s.stills.length, 0);
console.log(`ACCEPTED: ${scenes.length} scenes, generated ${doc.generated}`);
console.log(`  ready ${ready}, needs work ${scenes.length - ready}`);
console.log(`  with stills ${withStills} (${stillCount} stills), without ${scenes.length - withStills}`);
console.log('  per project: ' + PROJECT_CODES.map((c) => {
  const p = scenes.filter((s) => s.project === c);
  return `${c} ${p.filter((s) => s.status === 'ready').length} ready of ${p.length}`;
}).join(', '));
if (count.plainAddress) console.log(`  form: ${count.plainAddress} still(s) given as a plain address`);
if (count.lookedOld) console.log(`  form: ${count.lookedOld} scene(s) used "looked" for "looked_at"`);
if (count.dropped) console.log(`  LEFT OUT by rule (plan.jpg and held file names): ${count.dropped} still(s)`);
if (count.heldStills) console.log(`  LEFT OUT: ${count.heldStills} still(s) of held scenes, which show as title slates`);
if (unknown.length) console.log(`  IGNORED: ${unknown.length} scene(s) not in the catalogue: ${unknown.slice(0, 8).join(', ')}${unknown.length > 8 ? ', ...' : ''}. Run build-catalogue.mjs if they are new.`);
for (const w of warnings.slice(0, 20)) console.log('  note: ' + w);
if (warnings.length > 20) console.log(`  ... and ${warnings.length - 20} more notes`);

if (exists(SNAPSHOT)) {
  try {
    const last = new Map(readJson(SNAPSHOT).scenes.map((s) => [s.id, s.status]));
    const up = scenes.filter((s) => s.status === 'ready' && last.get(s.id) !== 'ready').map((s) => s.id);
    const down = scenes.filter((s) => s.status !== 'ready' && last.get(s.id) === 'ready').map((s) => s.id);
    console.log(`  since the last snapshot: ${up.length} became ready, ${down.length} went back to needs work`);
    if (down.length) console.log('  back to needs work: ' + down.slice(0, 20).join(', '));
  } catch { /* no comparison */ }
}

if (a.check) { console.log('check only: nothing written'); process.exit(0); }
const taken = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
writeRows(SNAPSHOT, { version: 1, generated: doc.generated, taken }, 'scenes', scenes);
console.log('written: web/site/src/data/delivery.snapshot.json');
console.log('next: node web/scripts/build-scenes.mjs');
