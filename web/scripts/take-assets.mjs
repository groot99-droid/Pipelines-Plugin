// Takes the index of every asset behind the scenes and makes it the snapshot the asset library reads.
//
//   node web/scripts/take-assets.mjs <assets.json> [--check] [--data <folder>]
//
// Run it again when the index changes, then resize-assets.mjs --fetch.
// The index is REFUSED (reasons printed, exit 1, the last good snapshot left as it is) when:
//   - it is not valid JSON, has no list of assets, or has fewer than 1,000;
//   - a still, or a cutout (the still with a see-through background), is not a plain https address in one of the two
//     public repositories (STILLS_HOSTS), or an HDRI has a cutout;
//   - a link is not the page of an asset on polyhaven.com;
//   - a kind is not model, hdri or texture, a licence is not one the page knows, or an id could not be a file name;
//   - an id comes twice within a kind. Two cases across shelves ("source") are not a mistake: the same Poly Haven asset
//     with the same triangle count, and two different things that share a name, which are both shown, the second with
//     its shelf added to its id;
//   - any text in it holds a path from someone's machine;
//   - assets-hold.json names an asset that is not in it.
// LEFT OUT, with the count of each: see REASONS in lib/assets.mjs. Nothing of those entries is written anywhere.
// A Poly Haven asset (one page on polyhaven.com) is shown once, whatever ids it has. An entry that is left out for any
// other reason takes every entry with the same id or the same page with it.
// Otherwise it writes web/site/src/data/assets.snapshot.json. --check runs every test and writes nothing.
// --data is another folder with assets-hold.json, for the tests.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DATA, args, exists, readJson, writeRows } from './lib/common.mjs';
import { KINDS, LICENCES, REASONS, checkAssets } from './lib/assets.mjs';

const a = args();
const data = typeof a.data === 'string' ? resolve(a.data) : DATA;
const SNAPSHOT = join(data, 'assets.snapshot.json');
const HOLD = join(data, 'assets-hold.json');
const src = a._[0];

function refuse(reasons) {
  console.error(`REFUSED: ${reasons.length} reason(s). Nothing was written.`);
  for (const r of reasons.slice(0, 40)) console.error('  - ' + r);
  if (reasons.length > 40) console.error(`  ... and ${reasons.length - 40} more`);
  if (exists(SNAPSHOT)) {
    try {
      const last = readJson(SNAPSHOT);
      console.error(`The site keeps the last good snapshot: index of ${last.generated}, taken ${last.taken}, ${last.assets.length} assets.`);
    } catch { console.error('The existing snapshot could not be read either.'); }
  }
  process.exit(1);
}

if (!src) { console.error('usage: node web/scripts/take-assets.mjs <assets.json> [--check]'); process.exit(2); }
if (!exists(resolve(src))) refuse([`the file is not there: ${src.split(/[\\/]/).pop()}`]);
// With no hold list the held assets would be shown, so its absence stops the run.
if (!exists(HOLD)) refuse(['assets-hold.json is missing']);
const hold = readJson(HOLD).hold;
if (!Array.isArray(hold) || !hold.every((h) => KINDS.includes(h?.kind) && typeof h.id === 'string' && h.reason)) refuse(['assets-hold.json: every entry needs a kind, an id and a reason']);

let doc;
try { doc = JSON.parse(readFileSync(resolve(src), 'utf8').replace(/^\uFEFF/, '')); }
catch (e) { refuse([`not valid JSON: ${e.name}`]); }

const { reasons, rows, left, notes } = checkAssets(doc, { hold });
// An index that states no date is dated by its file.
const stated = doc?.generated !== undefined;
const generated = stated ? doc.generated : statSync(resolve(src)).mtime.toISOString().replace(/\.\d+Z$/, 'Z');
if (stated && (typeof generated !== 'string' || Number.isNaN(Date.parse(generated)))) reasons.push('"generated" is not a date');
if (!reasons.length && !rows.length) reasons.push('nothing is left to show');
if (reasons.length) refuse(reasons);

const n = (test) => rows.filter(test).length;
console.log(`ACCEPTED: ${doc.assets.length} entries, index of ${generated}${stated ? '' : ' (the date of the file: the index states none)'}`);
console.log(`  shown ${rows.length}: ${KINDS.map((k) => `${n((r) => r.kind === k)} ${k}`).join(', ')}`);
console.log(`  with a cutout ${n((r) => r.cutout)}: ${KINDS.map((k) => `${n((r) => r.cutout && r.kind === k)} ${k}`).join(', ')}`);
console.log(`  by licence: ${LICENCES.map((l) => `${n((r) => r.licence === l)} ${l}`).join('; ')}`);
const out = Object.values(left).reduce((t, l) => t + l.first, 0);
console.log(`  LEFT OUT ${out}, each counted under its first reason:`);
for (const [k, says] of Object.entries(REASONS)) console.log(`    ${says}: ${left[k].first}${left[k].all !== left[k].first ? ` (true of ${left[k].all})` : ''}`);
for (const r of notes.renamed) console.log(`  note: one id for two different assets: ${r}`);
if (notes.retitled) console.log(`  note: ${notes.retitled} titles had the code of their shelf in front (Esc, Lot, Wdi, HY 00); it was taken off`);
if (notes.credited) console.log(`  note: ${notes.credited} Poly Haven entries named no author; taken from the other entry with the same page`);
if (notes.uncredited.length) console.log(`  WARNING: ${notes.uncredited.length} Poly Haven entries have no author to credit: ${notes.uncredited.slice(0, 6).join(', ')}`);

if (a.check) { console.log('check only: nothing written'); process.exit(0); }
const taken = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
writeRows(SNAPSHOT, { version: 1, generated, taken }, 'assets', rows);
console.log('written: assets.snapshot.json');
