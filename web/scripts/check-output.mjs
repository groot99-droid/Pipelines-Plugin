// Guards a folder before it is published: the built site, the media folder, or a prototype copy.
//
//   node check-output.mjs <folder> [--budget <html file> <bytes>] [--site <address>] [--no-links]
//
// It fails (exit 1) when it finds:
//   - a word from the deny list, in a file name or in text;
//   - a path from someone's own machine (drive letter, user folder);
//   - a link to a code-hosting profile instead of to one repository;
//   - an internal link that leads nowhere (HTML folders only);
//   - with --site, a page whose canonical link or share picture names another address (SITE_URL was not set, or is
//     an old one). Give it for every build that will be published.
//
// The deny list is never kept in this repo. It is read from the HUB_DENY variable
// (words separated by commas) or from the untracked file web/.deny.local (one word
// per line). With no list the check fails, so a build can never pass unguarded.
// A hit is reported as file and line only: the matched word is never printed.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, extname, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const root = args[0] ? resolve(args[0]) : null;
if (!root || !existsSync(root)) {
  console.error('usage: node check-output.mjs <folder> [--budget <html file> <bytes>] [--site <address>] [--no-links]');
  process.exit(2);
}
const checkLinks = !args.includes('--no-links');
let site = null;
if (args.includes('--site')) {
  try { site = new URL(args[args.indexOf('--site') + 1]).origin; }
  catch { console.error('--site needs a full address, such as https://example.com'); process.exit(2); }
}
const budgets = [];
for (let i = 1; i < args.length; i++) {
  if (args[i] === '--budget') budgets.push({ page: args[i + 1], bytes: Number(args[i + 2]) });
}

function denyWords() {
  const fromEnv = (process.env.HUB_DENY || '').split(',');
  const file = join(HERE, '..', '.deny.local');
  const fromFile = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : [];
  return [...new Set([...fromEnv, ...fromFile].map((w) => w.trim().toLowerCase()).filter((w) => w && !w.startsWith('#')))];
}
const deny = denyWords();
if (!deny.length) {
  console.error('FAIL: no deny list. Set HUB_DENY or create web/.deny.local (one word per line).');
  process.exit(1);
}

// Exceptions are reviewed by hand: "<relative path>:<line>" per line, in web/scripts/check-exceptions.txt.
const exceptionsFile = join(HERE, 'check-exceptions.txt');
const exceptions = new Set(
  existsSync(exceptionsFile)
    ? readFileSync(exceptionsFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    : [],
);

const TEXT = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.svg', '.xml', '.txt', '.md', '.webmanifest', '.map', '.csv', '.vtt']);
// A drive letter that is not part of a URL scheme, or a user folder.
const LOCAL_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/](?![\\/])(?=[A-Za-z_])|[\\/]Users[\\/][^\\/"'\s]+[\\/]|AppData[\\/]/;
const PROFILE_LINK = /https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9-]+\/?(?=["'#?\s<)]|$)/;

const problems = [];
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '.git' || name === '.astro') continue;
      walk(p);
    }
    else files.push({ p, size: st.size });
  }
})(root);

const rel = (p) => relative(root, p).split(sep).join('/');
const hasDeny = (s) => {
  const low = s.toLowerCase();
  return deny.some((w) => low.includes(w));
};

for (const { p } of files) {
  const r = rel(p);
  if (hasDeny(r)) problems.push(`${r}: file name matches the deny list`);
  const ext = extname(p).toLowerCase();
  let text = null;
  if (TEXT.has(ext)) text = readFileSync(p, 'utf8');
  else if (ext === '.glb') {
    // Only the JSON part of a model file is text.
    const buf = readFileSync(p);
    if (buf.length > 20 && buf.readUInt32LE(0) === 0x46546c67) {
      const len = buf.readUInt32LE(12);
      text = buf.subarray(20, 20 + len).toString('utf8');
    }
  }
  if (text === null) continue;
  // In JSON and scripts a backslash is written twice; fold doubles so a path is still seen.
  const lines = text.split('\n').map((l) => l.replace(/\\\\/g, '\\'));
  lines.forEach((line, i) => {
    const at = `${r}:${i + 1}`;
    if (exceptions.has(at)) return;
    if (hasDeny(line)) problems.push(`${at}: text matches the deny list`);
    if (LOCAL_PATH.test(line)) problems.push(`${at}: a path from a local machine`);
    if (PROFILE_LINK.test(line)) problems.push(`${at}: a link to a profile, not to one repository`);
  });
}

// Internal links and the first-view budget, for built HTML.
const htmlFiles = files.filter((f) => extname(f.p).toLowerCase() === '.html');
const exists = (urlPath) => {
  const clean = decodeURIComponent(urlPath.split('#')[0].split('?')[0]);
  if (!clean) return true;
  const target = join(root, clean);
  if (existsSync(target) && statSync(target).isFile()) return true;
  return existsSync(join(target, 'index.html'));
};
const ATTR = /\s(?:href|src|poster)=["']([^"']+)["']/g;
if (checkLinks) {
  for (const { p } of htmlFiles) {
    const html = readFileSync(p, 'utf8');
    const base = '/' + rel(dirname(p));
    for (const m of html.matchAll(ATTR)) {
      const url = m[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) continue;
      // Media lives on its own host; a build with no media address writes /media/... as a stand-in.
      if (url.startsWith('/media/')) continue;
      const abs = url.startsWith('/') ? url : join(base, url).split(sep).join('/');
      if (!exists(abs)) problems.push(`${rel(p)}: link leads nowhere: ${url}`);
    }
  }
}

// The address the build gives itself, in the head of every page and in robots.txt.
if (site) {
  const wrong = new Map();
  let named = 0;
  const own = (url, where) => {
    named++;
    const { origin } = new URL(url);
    if (origin !== site && !wrong.has(origin)) wrong.set(origin, where);
  };
  for (const { p } of htmlFiles) {
    for (const m of readFileSync(p, 'utf8').matchAll(/(?:rel="canonical" href|property="og:(?:url|image)" content)="([^"]+)"/g)) own(m[1], rel(p));
  }
  const robots = join(root, 'robots.txt');
  if (existsSync(robots)) for (const m of readFileSync(robots, 'utf8').matchAll(/^Sitemap: (\S+)/gm)) own(m[1], 'robots.txt');
  for (const [origin, where] of wrong) problems.push(`${where}: names ${origin} as the address of the site, not ${site}. Set SITE_URL and build again`);
  if (!named) problems.push('no page names an address of its own');
}

// First view = the page itself plus every same-site file it asks for without waiting
// (styles, scripts not marked for later, images not marked lazy, preloads).
for (const b of budgets) {
  const pagePath = join(root, b.page);
  if (!existsSync(pagePath)) {
    problems.push(`${b.page}: budget page is missing`);
    continue;
  }
  const html = readFileSync(pagePath, 'utf8');
  const seen = new Set();
  let total = statSync(pagePath).size;
  const add = (url) => {
    if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return;
    const base = '/' + rel(dirname(pagePath));
    const abs = (url.startsWith('/') ? url : join(base, url).split(sep).join('/')).split('#')[0].split('?')[0];
    if (seen.has(abs)) return;
    seen.add(abs);
    const f = join(root, abs);
    if (existsSync(f) && statSync(f).isFile()) total += statSync(f).size;
  };
  for (const m of html.matchAll(/<link\b[^>]*>/g)) {
    const tag = m[0];
    if (/rel=["'](?:stylesheet|preload|modulepreload|icon)["']/.test(tag)) add((tag.match(/href=["']([^"']+)["']/) || [])[1]);
  }
  for (const m of html.matchAll(/<script\b[^>]*src=["']([^"']+)["'][^>]*>/g)) add(m[1]);
  for (const m of html.matchAll(/<(?:img|source|video)\b[^>]*>/g)) {
    const tag = m[0];
    if (/loading=["']lazy["']/.test(tag) || /preload=["']none["']/.test(tag)) continue;
    add((tag.match(/\ssrc=["']([^"']+)["']/) || [])[1]);
    add((tag.match(/\sposter=["']([^"']+)["']/) || [])[1]);
  }
  const kb = Math.round(total / 1024);
  if (total > b.bytes) problems.push(`${b.page}: first view is ${kb} KB, over the ${Math.round(b.bytes / 1024)} KB budget`);
  else console.log(`ok   ${b.page}: first view ${kb} KB of ${Math.round(b.bytes / 1024)} KB (uncompressed, same-site files)`);
}

if (problems.length) {
  console.error(`FAIL: ${problems.length} problem(s) in ${root}`);
  for (const p of problems.slice(0, 200)) console.error('  ' + p);
  if (problems.length > 200) console.error(`  ... and ${problems.length - 200} more`);
  process.exit(1);
}
console.log(`ok   ${files.length} files checked in ${root}`);
