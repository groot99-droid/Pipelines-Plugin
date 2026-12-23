// Catalogue data for the ui-design search page.
//
//   node web/scripts/build-ui-design-data.mjs [--check]
//
// Reads the catalogue's CSV files where they are (plugins/ui-design/catalog/data) and writes,
// under web/site/src/data/tools/ui-design:
//   <domain>.json        one per search domain (12)
//   stack-<stack>.json   one per stack (22)
//   manifest.json        row counts, sizes raw and gzipped, sha256 of every source file
// Each data file holds only the columns the search and the result table need, as
// { columns: [...], rows: [[...], ...] }; a row's place in "rows" is its id, the same as its
// place in the CSV. The fonts file also gets a "Licence" column from google-font-licenses.json.
// A few teaching examples in the stack tables show a made-up absolute path on a drive.
// The site's output check reads any such text as a path from someone's machine, so those cells
// are stored with a marker inside the path; the page's loader takes the marker out again
// (unmark() in web/site/src/tools/ui-design/table.js). The manifest lists every marked cell.
// Nothing is written inside plugins/. With --check nothing is written at all: the script
// exits 1 if the committed files differ from what it would write.
//
// The CSV reader follows Python's csv module (the tool reads its data with csv.DictReader),
// and stops on a row whose field count differs from the header, because Python and this
// script would then disagree about that row.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { DOMAINS, DOMAIN_KEYS, STACKS, STACK_COLS, keptColumns } from '../site/src/tools/ui-design/config.js';
import { MARK } from '../site/src/tools/ui-design/table.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const SRC = join(REPO, 'plugins', 'ui-design', 'catalog', 'data');
const OUT = join(REPO, 'web', 'site', 'src', 'data', 'tools', 'ui-design');
const checkOnly = process.argv.includes('--check');

function fail(msg) {
  console.error(`STOPPED: ${msg}`);
  process.exit(1);
}

/** Parse CSV text the way Python's csv.reader does with its default dialect. */
export function parseCsv(text) {
  // Python opens the file in text mode: every line ending arrives as "\n".
  const s = text.replace(/\r\n?/g, '\n');
  const records = [];
  let record = [];
  let field = '';
  let state = 0; // 0 start of field, 1 in field, 2 in quoted field, 3 quote seen inside quoted field
  let any = false; // the current line has produced a field or a character
  const endField = () => { record.push(field); field = ''; };
  const endRecord = () => {
    if (any) { endField(); records.push(record); }
    record = []; field = ''; state = 0; any = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (state === 2) {
      if (c === '"') state = 3; else field += c;
      continue;
    }
    if (c === '\n') { endRecord(); continue; }
    any = true;
    if (state === 0) {
      if (c === '"') state = 2;
      else if (c === ',') endField();
      else { field += c; state = 1; }
    } else if (state === 1) {
      if (c === ',') { endField(); state = 0; } else field += c;
    } else if (state === 3) {
      if (c === '"') { field += '"'; state = 2; }
      else if (c === ',') { endField(); state = 0; }
      else { field += c; state = 1; }
    }
  }
  if (state === 2) fail('a quoted field is not closed at the end of a file');
  endRecord();
  return records;
}

function readSource(rel) {
  const file = join(SRC, rel);
  if (!existsSync(file)) fail(`missing catalogue file: ${rel}`);
  const bytes = readFileSync(file);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail(`not valid UTF-8: ${rel}`);
  }
  return { bytes, text, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function readTable(rel) {
  const src = readSource(rel);
  const records = parseCsv(src.text);
  if (!records.length) fail(`no header row: ${rel}`);
  const header = records[0];
  if (new Set(header).size !== header.length) fail(`a column name is repeated: ${rel}`);
  const rows = records.slice(1);
  rows.forEach((r, i) => {
    if (r.length !== header.length) fail(`${rel} row ${i + 1} has ${r.length} fields, the header has ${header.length}`);
  });
  return { header, rows, sha256: src.sha256, bytes: src.bytes.length };
}

function project(table, columns, rel, extra = {}) {
  const idx = columns.map((c) => (c in extra ? -1 : table.header.indexOf(c)));
  columns.forEach((c, i) => {
    if (idx[i] < 0 && !(c in extra)) fail(`${rel} has no column "${c}"`);
  });
  return table.rows.map((r, n) => columns.map((c, i) => (idx[i] < 0 ? extra[c](r, n) : r[idx[i]])));
}

// The same pattern as web/scripts/check-output.mjs uses for a path from a machine.
const PATH_LIKE = /(?<![A-Za-z])[A-Za-z]:[\\/](?![\\/])(?=[A-Za-z_])|[\\/]Users[\\/][^\\/"'\s]+[\\/]|AppData[\\/]/;
function markPaths(rows, columns, name) {
  let marked = false;
  rows.forEach((row, r) => row.forEach((cell, c) => {
    if (cell.includes(MARK)) fail(`${name} row ${r + 1} already holds the marker text; choose another marker`);
    let out = cell;
    for (let m = PATH_LIKE.exec(out), n = 0; m; m = PATH_LIKE.exec(out)) {
      out = out.slice(0, m.index + 1) + MARK + out.slice(m.index + 1);
      if (++n > 200) fail(`${name} row ${r + 1}: could not mark a path-like text`);
    }
    if (out !== cell) {
      row[c] = out;
      marked = true;
      manifest.markedCells.push({ json: name, row: r, column: columns[c] });
    }
  }));
  return marked;
}

const outputs = new Map(); // file name -> text
const manifest = {
  note: 'Generated by web/scripts/build-ui-design-data.mjs from the ui-design catalogue. Do not edit by hand.',
  source: 'plugins/ui-design/catalog/data',
  domains: {},
  stacks: {},
  fontLicences: {},
  markedCells: [],
  totals: {},
};

function emit(name, payload, sourceRel, table) {
  if (markPaths(payload.rows, payload.columns, name)) payload.marked = true;
  const text = JSON.stringify(payload) + '\n';
  outputs.set(name, text);
  const raw = Buffer.byteLength(text);
  const gz = gzipSync(Buffer.from(text), { level: 9 }).length;
  return { source: sourceRel, sha256: table.sha256, sourceBytes: table.bytes, rows: table.rows.length, json: name, jsonBytes: raw, gzipBytes: gz };
}

// Font licences, by family name. The licence file uses short codes; the page shows the usual names.
const LICENCE_NAMES = { OFL: 'OFL', APACHE2: 'Apache-2.0', UFL: 'UFL' };
const licSrc = readSource('google-font-licenses.json');
const licences = new Map(JSON.parse(licSrc.text).families.map((f) => [f.name, f.license]));

for (const key of DOMAIN_KEYS) {
  const cfg = DOMAINS[key];
  const table = readTable(cfg.file);
  const columns = keptColumns(cfg);
  const extra = {};
  if (key === 'google-fonts') {
    const fam = table.header.indexOf('Family');
    extra.Licence = (r, n) => {
      const code = licences.get(r[fam]);
      const l = LICENCE_NAMES[code];
      if (!l) fail(`no known licence on record for the font family in row ${n + 1}`);
      manifest.fontLicences[l] = (manifest.fontLicences[l] || 0) + 1;
      return l;
    };
  }
  const rows = project(table, columns, cfg.file, extra);
  manifest.domains[key] = emit(`${key}.json`, { domain: key, columns, rows }, cfg.file, table);
}
manifest.fontLicenceSource = { source: 'google-font-licenses.json', sha256: licSrc.sha256 };

for (const stack of STACKS) {
  const rel = `stacks/${stack}.csv`;
  const table = readTable(rel);
  const columns = keptColumns(STACK_COLS);
  const rows = project(table, columns, rel);
  manifest.stacks[stack] = emit(`stack-${stack}.json`, { stack, columns, rows }, rel, table);
}

// A stack file on disk that the tool's list does not name would be silently left out.
const onDisk = readdirSync(join(SRC, 'stacks')).filter((f) => f.endsWith('.csv')).map((f) => f.slice(0, -4)).sort();
if (onDisk.join() !== [...STACKS].sort().join()) fail('the stack files on disk and the stack list in config.js differ');

const sum = (o, k) => Object.values(o).reduce((n, e) => n + e[k], 0);
manifest.totals = {
  domains: DOMAIN_KEYS.length,
  domainRows: sum(manifest.domains, 'rows'),
  domainJsonBytes: sum(manifest.domains, 'jsonBytes'),
  domainGzipBytes: sum(manifest.domains, 'gzipBytes'),
  stacks: STACKS.length,
  stackRows: sum(manifest.stacks, 'rows'),
  stackJsonBytes: sum(manifest.stacks, 'jsonBytes'),
  stackGzipBytes: sum(manifest.stacks, 'gzipBytes'),
};
outputs.set('manifest.json', JSON.stringify(manifest, null, 2) + '\n');

if (checkOnly) {
  const stale = [...outputs].filter(([name, text]) => {
    const f = join(OUT, name);
    // A checkout may have turned line endings into CRLF; that is not a difference in the data.
    return !existsSync(f) || readFileSync(f, 'utf8').replace(/\r\n/g, '\n') !== text;
  }).map(([name]) => name);
  if (stale.length) fail(`out of date, run the script again: ${stale.join(', ')}`);
  console.log(`ui-design data is up to date (${outputs.size} files)`);
} else {
  mkdirSync(OUT, { recursive: true });
  for (const [name, text] of outputs) writeFileSync(join(OUT, name), text);
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  const line = (k, e) => console.log(`  ${k.padEnd(18)} ${String(e.rows).padStart(5)} rows  ${kb(e.jsonBytes).padStart(10)}  ${kb(e.gzipBytes).padStart(9)} gz`);
  console.log('domains');
  for (const [k, e] of Object.entries(manifest.domains)) line(k, e);
  console.log('stacks');
  for (const [k, e] of Object.entries(manifest.stacks)) line(k, e);
  const t = manifest.totals;
  console.log(`total: ${t.domains} domains, ${t.domainRows} rows, ${kb(t.domainJsonBytes)} raw, ${kb(t.domainGzipBytes)} gz; ` +
    `${t.stacks} stacks, ${t.stackRows} rows, ${kb(t.stackJsonBytes)} raw, ${kb(t.stackGzipBytes)} gz`);
  console.log(`font licences: ${Object.entries(manifest.fontLicences).map(([l, n]) => `${l} ${n}`).join(', ')}`);
  console.log(`wrote ${outputs.size} files under web/site/src/data/tools/ui-design`);
}
