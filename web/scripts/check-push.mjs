// Run before every push:   node web/scripts/check-push.mjs [base ref, default origin/main]
//
// Looks at everything the push would add (commit messages, branch name, added lines,
// new file names) and exits 1 if it finds a word from the deny list, a path from a
// local machine, a tracked secrets file, or a file over the size limit. The deny list
// is read the same way as in check-output.mjs and a match is never printed.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] || 'origin/main';
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 30 });

const fromEnv = (process.env.HUB_DENY || '').split(',');
const denyFile = join(HERE, '..', '.deny.local');
const fromFile = existsSync(denyFile) ? readFileSync(denyFile, 'utf8').split(/\r?\n/) : [];
const deny = [...new Set([...fromEnv, ...fromFile].map((w) => w.trim().toLowerCase()).filter((w) => w && !w.startsWith('#')))];
if (!deny.length) {
  console.error('FAIL: no deny list. Set HUB_DENY or create web/.deny.local.');
  process.exit(1);
}
const hasDeny = (s) => deny.some((w) => s.toLowerCase().includes(w));
const LOCAL_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/](?![\\/])(?=[A-Za-z_])|[\\/]Users[\\/][^\\/"'\s]+[\\/]|AppData[\\/]/;
// Files that hold the patterns themselves.
const PATTERN_FILES = new Set(['web/scripts/check-output.mjs', 'web/scripts/check-push.mjs']);
const MAX_BYTES = 200 * 1024;
const BIG_OK = /(^|\/)package-lock\.json$|^INDEX\.md$|^web\/site\/src\/data\//;
const SECRET_NAME = /(^|\/)\.env(\.|$)(?!example)|\.pem$|(^|\/)id_(rsa|ed25519)$|keys\.env$|\.deny\.local$/;

const problems = [];
function sizeAt(ref, path) {
  try { return Number(git('cat-file', '-s', `${ref}:${path}`).trim()); } catch { return 0; }
}
const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
if (hasDeny(branch)) problems.push('branch name matches the deny list');

const log = git('log', '--format=%H%x00%B%x01', `${base}..HEAD`).split('\x01').map((s) => s.trim()).filter(Boolean);
for (const entry of log) {
  const [hash, msg = ''] = entry.split('\x00');
  if (hasDeny(msg)) problems.push(`commit ${hash.slice(0, 7)}: message matches the deny list`);
  if (LOCAL_PATH.test(msg)) problems.push(`commit ${hash.slice(0, 7)}: message holds a local path`);
}

const names = git('diff', '--name-status', '--diff-filter=AMR', `${base}..HEAD`).split('\n').filter(Boolean);
for (const line of names) {
  const file = line.split('\t').pop();
  if (hasDeny(file)) problems.push(`${file}: file name matches the deny list`);
  if (SECRET_NAME.test(file) && !/\.example$/.test(file)) problems.push(`${file}: looks like a secrets file`);
  const size = Number(git('cat-file', '-s', `HEAD:${file}`).trim());
  // A file that was already over the limit on the base is not new weight: only a new big file,
  // or one that grew past the limit, is stopped.
  const wasBig = line.startsWith('M') && sizeAt(base, file) > MAX_BYTES;
  if (size > MAX_BYTES && !BIG_OK.test(file) && !wasBig) problems.push(`${file}: ${Math.round(size / 1024)} KB, over the ${MAX_BYTES / 1024} KB limit for a committed file`);
}

let file = '';
let lineNo = 0;
for (const line of git('diff', '--unified=0', `${base}..HEAD`).split('\n')) {
  if (line.startsWith('+++ ')) { file = line.slice(6); continue; }
  const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
  if (hunk) { lineNo = Number(hunk[1]) - 1; continue; }
  if (!line.startsWith('+') || line.startsWith('+++')) continue;
  lineNo += 1;
  if (PATTERN_FILES.has(file)) continue;
  const text = line.slice(1);
  if (hasDeny(text)) problems.push(`${file}:${lineNo}: added text matches the deny list`);
  if (LOCAL_PATH.test(text)) problems.push(`${file}:${lineNo}: added text holds a local path`);
}

if (problems.length) {
  console.error(`FAIL: do not push. ${problems.length} problem(s) between ${base} and HEAD:`);
  for (const p of problems.slice(0, 100)) console.error('  ' + p);
  process.exit(1);
}
console.log(`ok   ${log.length} commit(s), ${names.length} file(s) between ${base} and HEAD are clean`);
