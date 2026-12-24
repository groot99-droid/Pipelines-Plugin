// Takes the list of Blender files and makes it the snapshot the scene pages offer downloads from.
//
//   node web/scripts/take-blends.mjs <blends.json> [--check] [--data <folder>]
//
// Run it after every delivery, after build-scenes.mjs: it reads scenes.json to know which scenes have a page.
// The list is REFUSED (reasons printed, exit 1, the last good snapshot left as it is) when:
//   - it is not valid JSON, or has no list of scenes;
//   - an address is not a plain https address in one of the two public repositories (STILLS_HOSTS);
//   - an address does not end in out/<id>/refined.blend, with .part000, .part001 and so on in order for several pieces;
//   - a piece is over 100 MB, or there are more than 50 of them;
//   - the piece sizes do not add up to the size of the file, or pieces, addresses and sizes disagree in number;
//   - a sha256 is not 64 hex characters;
//   - an id is not in the scene catalogue, or comes twice;
//   - any text in it holds a path from someone's machine.
// LEFT OUT, with the count of each: scenes the site holds (title slates, scenes with no page), scenes named in
// blends-hold.json, rows marked stale, rows with no file.
// It warns when the list is older than the delivery the site shows.
// Otherwise it writes web/site/src/data/blends.snapshot.json. --check runs every test and writes nothing.
// --data is another folder with scene-catalogue.json, scenes.json and blends-hold.json, for the tests.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DATA, args, readJson, writeRows, exists } from './lib/common.mjs';
import { checkBlends, olderThanDelivery } from './lib/blends.mjs';

const a = args();
const data = typeof a.data === 'string' ? resolve(a.data) : DATA;
const SNAPSHOT = join(data, 'blends.snapshot.json');
const src = a._[0];

function refuse(reasons) {
  console.error(`REFUSED: ${reasons.length} reason(s). Nothing was written.`);
  for (const r of reasons.slice(0, 40)) console.error('  - ' + r);
  if (reasons.length > 40) console.error(`  ... and ${reasons.length - 40} more`);
  if (exists(SNAPSHOT)) {
    try {
      const last = readJson(SNAPSHOT);
      console.error(`The site keeps the last good snapshot: generated ${last.generated}, taken ${last.taken}, ${last.scenes.length} files.`);
    } catch { console.error('The existing snapshot could not be read either.'); }
  }
  process.exit(1);
}

if (!src) { console.error('usage: node web/scripts/take-blends.mjs <blends.json> [--check]'); process.exit(2); }
if (!exists(resolve(src))) refuse([`the file is not there: ${src.split(/[\\/]/).pop()}`]);
// With no hold list the held files would be offered, so its absence stops the run.
for (const f of ['scene-catalogue.json', 'scenes.json', 'blends-hold.json']) if (!exists(join(data, f))) refuse([`${f} is missing`]);
const hold = readJson(join(data, 'blends-hold.json')).hold;
if (!Array.isArray(hold) || !hold.every((h) => typeof h?.id === 'string' && h.reason)) refuse(['blends-hold.json: every entry needs an id and a reason']);

let doc;
try { doc = JSON.parse(readFileSync(resolve(src), 'utf8').replace(/^\uFEFF/, '')); }
catch (e) { refuse([`not valid JSON: ${e.name}`]); }

const scenes = readJson(join(data, 'scenes.json')).scenes;
const { reasons, rows, left, missing } = checkBlends(doc, { catalogue: readJson(join(data, 'scene-catalogue.json')).scenes, scenes, hold });
if (typeof doc?.generated !== 'string' || Number.isNaN(Date.parse(doc.generated))) reasons.push('"generated" is not a date');
if (reasons.length) refuse(reasons);

const some = (ids) => (ids.length ? `: ${ids.slice(0, 6).join(', ')}${ids.length > 6 ? ', ...' : ''}` : '');
const n = (test) => rows.filter(test).length;
console.log(`ACCEPTED: ${doc.scenes.length} rows, generated ${doc.generated}`);
console.log(`  offered ${rows.length} files, ${(rows.reduce((t, r) => t + r.bytes, 0) / 1e9).toFixed(1)} GB: ${n((r) => r.urls.length === 1)} in one piece, ${n((r) => r.urls.length > 1)} in several`);
console.log(`  complete on their own: ${n((r) => r.complete === true)} yes, ${n((r) => r.complete === false)} no, ${n((r) => r.complete === null)} not known`);
console.log(`  LEFT OUT, held by the site (title slate or no page): ${left.held.length}${some(left.held)}`);
console.log(`  LEFT OUT, named in blends-hold.json: ${left.hold.length}${some(left.hold)}`);
console.log(`  LEFT OUT, marked stale: ${left.stale.length}${some(left.stale)}`);
console.log(`  LEFT OUT, no file: ${left.none.length}${some(left.none)}`);
if (missing.length) console.log(`  note: ${missing.length} catalogue scene(s) are not in the list${some(missing)}`);
const delivery = join(data, 'delivery.snapshot.json');
const older = exists(delivery) ? olderThanDelivery(doc, readJson(delivery)) : '';
if (older) console.log(`  WARNING: ${older}`);

if (a.check) { console.log('check only: nothing written'); process.exit(0); }
const taken = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
writeRows(SNAPSHOT, { version: 1, generated: doc.generated, taken }, 'scenes', rows);
console.log('written: blends.snapshot.json');
