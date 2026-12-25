// Scene catalogue: every scene the site knows, with a frozen call-sheet number.
//
//   node web/scripts/build-catalogue.mjs [--room3d <folder>] [--check]
//
// Reads <room3d>/refine/inventory.json and <room3d>/refine/rebuild/improve_order.tsv, and the titles in
// web/site/src/data/scene-names.json: a title there (and its small line, "sub") takes the place of the inventory's.
// To go back to the old titles set "on" to false there and run this and build-scenes.mjs again.
// Writes web/site/src/data/scene-catalogue.json. Only named fields are carried over:
// the inventory is full of paths from the machine that made it, and none may come through.
//
// Numbers are frozen. A scene that already has a number in the existing file keeps it;
// a new scene takes the next free number of its project. --check writes nothing.
import { join } from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import {
  DATA, SCHEMAS, PROJECT_CODES, CODE_OF, LOCAL_PATH, args, room3dDir, readJson, readTsv, writeRows,
  slugOf, tidyTitle, fail, exists,
} from './lib/common.mjs';

const a = args();
const room = room3dDir(a);
const OUT = join(DATA, 'scene-catalogue.json');
const invFile = join(room, 'refine', 'inventory.json');
const tsvFile = join(room, 'refine', 'rebuild', 'improve_order.tsv');
for (const f of [invFile, tsvFile]) {
  if (!exists(f)) fail(`STOPPED: an input is missing under the room-3d folder (set HUB_ROOM3D or --room3d): ${f.slice(room.length + 1)}`);
}

const inv = readJson(invFile).scenes;
const order = new Set(readTsv(tsvFile).map((r) => r.scene));

const namesFile = join(DATA, 'scene-names.json');
const given = exists(namesFile) ? readJson(namesFile) : null;
const names = given?.on ? given.names : {};

const old = exists(OUT) ? readJson(OUT).scenes : [];
const frozen = new Map(old.map((s) => [s.id, s.n]));
const next = Object.fromEntries(PROJECT_CODES.map((c) => [c, 0]));
for (const s of old) next[s.project] = Math.max(next[s.project], s.n);

const SETTINGS = new Set(['interior', 'exterior', 'cave']);
const scenes = [];
const problems = [];
for (const row of inv) {
  const project = CODE_OF[row.project];
  if (!project) { problems.push(`unknown project name in the inventory at scene "${row.scene}"`); continue; }
  const id = `${project}/${row.scene}`;
  const slug = slugOf(row.scene);
  const hasTitle = typeof row.title === 'string' && row.title.trim().length > 0;
  let n = frozen.get(id);
  if (!n) n = ++next[project];
  const out = {
    id,
    key: `${project}--${slug}`,
    slug,
    project,
    family: String(row.family),
    scene: String(row.scene),
    tier: row.tier,
    title: names[id]?.title ?? (hasTitle ? row.title.trim() : tidyTitle(row.scene)),
    ...(names[id]?.sub ? { sub: names[id].sub } : {}),
    titled: hasTitle ? 'inventory' : 'name',
    ...(SETTINGS.has(row.setting) ? { setting: row.setting } : {}),
    number: `${project.toUpperCase()} ${String(n).padStart(3, '0')}`,
    n,
  };
  scenes.push(out);
}

// Checks: unique ids, slugs (inside a project), keys and numbers; same scenes as the work list; no local path.
const dup = (key) => {
  const seen = new Map();
  for (const s of scenes) {
    const k = key(s);
    if (seen.has(k)) problems.push(`not unique: ${k} (${seen.get(k)} and ${s.id})`);
    else seen.set(k, s.id);
  }
};
dup((s) => `id ${s.id}`);
dup((s) => `slug ${s.project}/${s.slug}`);
dup((s) => `key ${s.key}`);
dup((s) => `number ${s.number}`);
const ids = new Set(scenes.map((s) => s.id));
for (const id of Object.keys(names)) if (!ids.has(id)) problems.push(`in scene-names.json but not in the inventory: ${id}`);
for (const id of order) if (!ids.has(id)) problems.push(`in improve_order.tsv but not in the inventory: ${id}`);
for (const id of ids) if (!order.has(id)) problems.push(`in the inventory but not in improve_order.tsv: ${id}`);
for (const s of old) if (!ids.has(s.id)) problems.push(`was in the catalogue, now gone from the inventory: ${s.id} (${s.number}). Numbers are frozen: restore it or remove it by hand.`);
for (const s of scenes) if (LOCAL_PATH.test(JSON.stringify(s))) problems.push(`a local path in the catalogue row of ${s.id}`);

const doc = { version: 1, scenes };
const ajv = new Ajv({ allErrors: true });
const validate = ajv.compile(readJson(join(SCHEMAS, 'scene-catalogue.schema.json')));
if (!validate(doc)) for (const e of validate.errors.slice(0, 20)) problems.push(`schema: ${e.instancePath} ${e.message}`);

if (problems.length) fail([`STOPPED: scene-catalogue.json not written, ${problems.length} problem(s):`, ...problems.map((p) => '  - ' + p)]);

const per = Object.fromEntries(PROJECT_CODES.map((c) => [c, scenes.filter((s) => s.project === c).length]));
const kept = scenes.filter((s) => frozen.has(s.id)).length;
console.log(`scenes ${scenes.length}: ` + PROJECT_CODES.map((c) => `${c} ${per[c]}`).join(', '));
console.log(`titles: ${scenes.filter((s) => s.titled === 'inventory').length} from the inventory, ${scenes.filter((s) => s.titled === 'name').length} from the scene name; ${Object.keys(names).length} of them given in scene-names.json${given && !given.on ? ' (switched off)' : ''}`);
console.log(`numbers: ${kept} kept, ${scenes.length - kept} new`);
if (old.length) for (const s of scenes.filter((x) => !frozen.has(x.id)).slice(0, 30)) console.log(`  new: ${s.number}  ${s.id}`);
if (a.check) console.log('check only: nothing written');
else {
  writeRows(OUT, { version: 1 }, 'scenes', scenes);
  console.log('written: web/site/src/data/scene-catalogue.json');
}
