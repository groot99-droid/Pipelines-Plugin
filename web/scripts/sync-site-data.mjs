// Copies the few files the site needs from elsewhere in the repo into web/site/src/data,
// because the host builds only the web/site folder.
//
//   node web/scripts/sync-site-data.mjs            copy
//   node web/scripts/sync-site-data.mjs --check    exit 1 if a copy is stale
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const DATA = join(HERE, '..', 'site', 'src', 'data');
const COPIES = [
  ['web/hub.json', 'hub.json'],
  ['plugins/ui-design/LICENSE', 'licences/ui-design-LICENSE.txt'],
  ['plugins/ui-design/NOTICE', 'licences/ui-design-NOTICE.txt'],
];
const check = process.argv.includes('--check');
// Compare and write with LF line ends so a checkout on any system gives the same copy.
const norm = (buf) => buf.toString('utf8').replace(/\r\n/g, '\n');
let stale = 0;
for (const [from, to] of COPIES) {
  const src = norm(readFileSync(join(REPO, from)));
  const dest = join(DATA, to);
  const have = existsSync(dest) ? norm(readFileSync(dest)) : null;
  if (have === src) continue;
  if (check) {
    console.error(`stale: web/site/src/data/${to} differs from ${from}`);
    stale += 1;
  } else {
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, src);
    console.log(`copied ${from} -> web/site/src/data/${to}`);
  }
}
if (check && stale) {
  console.error('Run: node web/scripts/sync-site-data.mjs');
  process.exit(1);
}
console.log(check ? 'ok   site data copies are current' : 'ok   done');
