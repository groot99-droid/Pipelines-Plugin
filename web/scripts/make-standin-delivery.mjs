// Stand-in delivery file, for the days before the first real one arrives.
//
//   node web/scripts/make-standin-delivery.mjs [--room3d <folder>] [--out <file>]
//
// Reads, under <room3d>/refine: rebuild/gh_files.json (what is on the public stills host, by branch),
// rebuild/improve_order.tsv (the 407 ids), rebuild/versions.json (when each copy was made) and
// qwen/tonight.jsonl (which copy the overnight check looked at).
// Writes web/site/src/data/delivery.standin.json in the shape of web/schemas/delivery.schema.json.
// It does not write the snapshot the pages read: take-delivery.mjs does that, with its checks.
//
// Rules: every scene is "needs work"; plan.jpg is never listed; every still has a full https address;
// "path" is added only where the same file (same byte count) is on this machine under refine_out.
// Which copy: the one the overnight check looked at when there is one, so that its verdicts
// belong to the files listed; otherwise the newest by versions.json.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  DATA, STILLS_HOST, HELD_FAMILIES, args, room3dDir, readJson, readTsv, writeRows, neverListed, fail, exists,
} from './lib/common.mjs';
import { readVerdicts } from './lib/overnight.mjs';

const a = args();
const room = room3dDir(a);
const rebuild = join(room, 'refine', 'rebuild');
const need = ['gh_files.json', 'improve_order.tsv', 'versions.json'].map((f) => join(rebuild, f));
for (const f of need) if (!exists(f)) fail(`STOPPED: missing under the room-3d folder (set HUB_ROOM3D or --room3d): ${f.slice(room.length + 1)}`);
const catFile = join(DATA, 'scene-catalogue.json');
if (!exists(catFile)) fail('STOPPED: run build-catalogue.mjs first (no scene-catalogue.json).');

const gh = readJson(need[0]);
const order = readTsv(need[1]);
const versions = readJson(need[2]).github || {};
const catalogue = new Map(readJson(catFile).scenes.map((s) => [s.id, s]));
const verdicts = readVerdicts(room); // id -> box -> camera -> verdict

// id -> box -> branch -> [[name, bytes]]
const STILL = /^night2\/(\d+)\/out\/(esc|lot|wdi|itn)\/(.+)\/stills_final\/([^/]+\.jpe?g)$/i;
const index = new Map();
for (const [branch, files] of Object.entries(gh.files)) {
  for (const [path, bytes] of files) {
    const m = STILL.exec(path);
    if (!m) continue;
    const id = `${m[2]}/${m[3]}`;
    if (!index.has(id)) index.set(id, {});
    const boxes = index.get(id);
    ((boxes[m[1]] ??= {})[branch] ??= []).push([m[4], bytes, path]);
  }
}

const iso = (s) => (s ? s.replace(' ', 'T') + 'Z' : null); // the survey could not confirm the time zone
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const stat = { scenes: 0, withStills: 0, stills: 0, withPath: 0, checkedCopy: 0, newestCopy: 0, dropped: 0, held: 0 };

const scenes = [];
for (const row of order) {
  const id = row.scene;
  const cat = catalogue.get(id);
  if (!cat) fail(`STOPPED: ${id} is in improve_order.tsv but not in the catalogue. Run build-catalogue.mjs.`);
  const [project, ...rest] = id.split('/');
  const sceneName = rest.join('/');
  const out = {
    id, project, family: row.family, scene: sceneName,
    title: cat.titled === 'inventory' ? cat.title : null,
    tier: Number(row.tier), status: 'needs work', looked_at: null, updated: null, stills: [],
  };
  stat.scenes++;
  const boxes = index.get(id);
  const held = HELD_FAMILIES.has(`${project}/${row.family}`);
  if (held) stat.held++;
  if (boxes && !held) {
    const when = (box) => String(versions[id]?.[box]?.started || '');
    const byAge = Object.keys(boxes).sort((x, y) => when(x).localeCompare(when(y)) || x.localeCompare(y));
    const checked = Object.keys(verdicts.get(id) || {}).filter((b) => boxes[b]);
    checked.sort((x, y) => when(x).localeCompare(when(y)) || x.localeCompare(y));
    const box = checked.length ? checked[checked.length - 1] : byAge[byAge.length - 1];
    if (checked.length) stat.checkedCopy++; else stat.newestCopy++;
    const branch = Object.keys(boxes[box]).sort().pop(); // a copy split over branches: the last batch
    const files = boxes[box][branch];
    const stills = [];
    for (const [name, bytes, path] of files) {
      if (neverListed(name)) { stat.dropped++; continue; }
      const camera = name.replace(/\.jpe?g$/i, '');
      const still = { camera, url: `${STILLS_HOST}/${encodeURIComponent(branch)}/${enc(path)}` };
      const rel = `night2/${box}/${project}/${sceneName}/stills_final/${name}`;
      const local = join(room, 'refine_out', rel);
      if (exists(local) && statSync(local).size === bytes) { still.path = rel; stat.withPath++; }
      still.bytes = bytes;
      stills.push(still);
    }
    stills.sort((x, y) => (x.camera !== 'RF_Cam_Wide') - (y.camera !== 'RF_Cam_Wide') || x.camera.localeCompare(y.camera));
    out.stills = stills;
    out.updated = iso(versions[id]?.[box]?.started);
    if (stills.length) { stat.withStills++; stat.stills += stills.length; }
  }
  scenes.push(out);
}

const generated = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const OUT = a.out || join(DATA, 'delivery.standin.json');
writeRows(OUT, { version: 1, generated, note: 'Stand-in made from the stills index of 21 December. Nobody has looked at these stills: every scene is needs work.' }, 'scenes', scenes);
console.log(`scenes ${stat.scenes}: ${stat.withStills} with stills (${stat.stills} stills), ${stat.scenes - stat.withStills} without`);
console.log(`copy chosen: ${stat.checkedCopy} the one the overnight check saw, ${stat.newestCopy} the newest`);
console.log(`stills with the same file on this machine: ${stat.withPath} of ${stat.stills}`);
console.log(`left out by rule: ${stat.dropped} file(s); held scenes listed without stills: ${stat.held}`);
console.log(`written: ${a.out ? 'the --out file' : 'web/site/src/data/delivery.standin.json'}`);
