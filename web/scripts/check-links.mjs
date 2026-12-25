// Asks every outside address the built site refers to whether it answers.
//
//   node check-links.mjs [built site folder] [--media-base <url>] [--limit <seconds>]
//                        [--timeout <seconds>] [--at-once <n>] [--json <file>] [--quiet]
//
// It reads every HTML file in the folder (default web/site/dist), collects the
// addresses in href, src, data-src (the clip a script starts), poster and srcset that start with http or https, and
// asks each one once: HEAD first, then GET if HEAD does not answer 200. Each
// request gives up after 8 seconds, at most 8 run at once, and the whole run
// stops at the time limit (default 600 seconds) and says what it did not reach.
//
// Media is told apart from other links by the media base: --media-base, or the
// PUBLIC_MEDIA_BASE setting. A site built with no media base refers to media as
// /media/...; give --media-base and those are checked against it as well.
//
// The picture a shared link shows (og:image) must also answer as a picture: a parking page answers 200 too.
// A site built with no SITE_URL names this machine there, and those are not asked.
//
// It prints the addresses that do not answer 200, media first, each with one
// page that uses it. Exit code: 0 all answered, 1 some did not, 2 bad usage,
// 3 the time limit was reached.
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, dirname, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const withValue = new Set(['--media-base', '--limit', '--timeout', '--at-once', '--json']);
const positional = argv.filter((a, i) => !a.startsWith('--') && !withValue.has(argv[i - 1]));
const root = resolve(positional[0] || join(HERE, '..', 'site', 'dist'));
if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`usage: node check-links.mjs [built site folder] [--media-base <url>] [--limit <seconds>]\nno such folder: ${positional[0] || 'web/site/dist'}`);
  process.exit(2);
}
const mediaBase = String(opt('media-base', process.env.PUBLIC_MEDIA_BASE || '')).replace(/\/+$/, '');
const LIMIT_MS = Number(opt('limit', 600)) * 1000;
const TIMEOUT_MS = Number(opt('timeout', 8)) * 1000;
const AT_ONCE = Math.max(1, Math.min(8, Number(opt('at-once', 8))));
const jsonOut = opt('json', '');
const quiet = argv.includes('--quiet');
const AGENT = 'hub-link-check/1 (static site check)';

// ---------- Collect ----------
const pages = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (extname(p).toLowerCase() === '.html') pages.push(p);
  }
})(root);

const ATTR = /\s(href|src|data-src|poster|srcset)=(?:"([^"]*)"|'([^']*)')/gi;
const unescape = (s) => s.replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'");
const found = new Map(); // address -> { kind, page }
let localMedia = 0;
let skippedLocal = 0;
const LOCAL_HOST = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;

function note(raw, page, picture = false) {
  let url = unescape(raw.trim());
  if (!url) return;
  if (url.startsWith('/media/')) {
    // Built with no media base: the address is known only when one is given here.
    if (!mediaBase) { localMedia++; return; }
    url = mediaBase + url.slice('/media'.length);
  }
  if (!/^https?:\/\//i.test(url)) return;
  if (LOCAL_HOST.test(url)) { skippedLocal++; return; }
  url = url.split('#')[0];
  if (found.has(url)) { if (picture) found.get(url).picture = true; return; }
  const kind = mediaBase && (url === mediaBase || url.startsWith(mediaBase + '/')) ? 'media' : 'outside';
  found.set(url, { kind, page, picture });
}

for (const p of pages) {
  const html = readFileSync(p, 'utf8');
  const page = '/' + relative(root, p).split(sep).join('/');
  for (const m of html.matchAll(ATTR)) {
    const value = m[2] ?? m[3] ?? '';
    if (m[1].toLowerCase() === 'srcset') {
      for (const part of value.split(',')) note(part.trim().split(/\s+/)[0] || '', page);
    } else note(value, page);
  }
  for (const m of html.matchAll(/<meta property="og:image" content="([^"]*)"/g)) note(m[1], page, true);
}

// ---------- Ask ----------
async function ask(url, method) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method, redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': AGENT, accept: '*/*' } });
    // The body is not needed; drop it so the connection is freed.
    try { await res.body?.cancel(); } catch { /* nothing to cancel */ }
    return { status: res.status, type: res.headers.get('content-type') || '' };
  } catch (e) {
    return { status: 0, error: e?.name === 'AbortError' ? `no answer in ${TIMEOUT_MS / 1000} s` : String(e?.cause?.code || e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

async function check(url) {
  const good = (r, by) => (found.get(url).picture && !/^image\//i.test(r.type)
    ? { ok: false, status: 200, error: `the preview picture answers as ${r.type || 'no type'}, not as a picture: is SITE_URL right?` }
    : { ok: true, status: 200, by });
  const head = await ask(url, 'HEAD');
  if (head.status === 200) return good(head, 'HEAD');
  const get = await ask(url, 'GET');
  if (get.status === 200) return good(get, 'GET');
  return { ok: false, status: get.status || head.status, error: get.error || head.error || '' };
}

const todo = [...found.keys()];
const results = new Map();
const started = Date.now();
let outOfTime = false;
let next = 0;
async function worker() {
  while (next < todo.length) {
    if (Date.now() - started > LIMIT_MS) { outOfTime = true; return; }
    const url = todo[next++];
    results.set(url, await check(url));
    if (!quiet && results.size % 200 === 0) console.error(`  ${results.size} of ${todo.length} asked`);
  }
}
// A last guard: if a request ignores its own timeout, the run still ends.
const guard = setTimeout(() => { outOfTime = true; report(); process.exit(3); }, LIMIT_MS + TIMEOUT_MS * 2 + 2000);
await Promise.all(Array.from({ length: AT_ONCE }, worker));
clearTimeout(guard);
const code = report();
process.exit(code);

// ---------- Report ----------
function report() {
  const rows = todo.map((url) => ({ url, ...found.get(url), ...(results.get(url) || { ok: false, status: 0, error: 'not reached before the time limit', unreached: true }) }));
  const bad = rows.filter((r) => !r.ok && !r.unreached);
  const unreached = rows.filter((r) => r.unreached);
  const count = (kind) => rows.filter((r) => r.kind === kind).length;
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  // Name the folder without printing where it sits on this machine.
  const inside = relative(process.cwd(), root);
  const shown = inside && !inside.startsWith('..') && !/^[A-Za-z]:/.test(inside) ? inside.split(sep).join('/') : root.split(sep).pop();
  console.log(`${pages.length} pages read in ${shown || '.'}`);
  console.log(`${rows.length} addresses: ${count('media')} media${mediaBase ? ` under ${mediaBase}` : ' (no media base given)'}, ${count('outside')} other`);
  if (skippedLocal) console.log(`${skippedLocal} addresses on this machine were not asked`);
  if (localMedia) console.log(`NOT CHECKED: ${localMedia} media references are written as /media/... because the site was built with no media base. Give --media-base <url> to check them.`);
  for (const kind of ['media', 'outside']) {
    const list = bad.filter((r) => r.kind === kind);
    if (!list.length) continue;
    console.log(`\n${kind === 'media' ? 'MEDIA' : 'OTHER LINKS'} that do not answer as they should: ${list.length}`);
    for (const r of list) console.log(`  ${r.status || '---'}  ${r.url}${r.error ? `  (${r.error})` : ''}  on ${r.page}`);
  }
  if (unreached.length) console.log(`\nSTOPPED at the time limit of ${LIMIT_MS / 1000} s: ${unreached.length} addresses were not asked.`);
  console.log(`\n${bad.length === 0 && !unreached.length ? 'ok  ' : 'FAIL'} ${rows.length - bad.length - unreached.length} answered 200, ${bad.length} did not, ${unreached.length} not asked, in ${seconds} s`);
  if (jsonOut) {
    writeFileSync(jsonOut, JSON.stringify({ pages: pages.length, media_base: mediaBase, asked: rows.length - unreached.length, missing: bad.map(({ url, kind, status, error, page }) => ({ url, kind, status, error, page })), not_asked: unreached.map((r) => r.url) }, null, 1));
  }
  return unreached.length ? 3 : bad.length ? 1 : 0;
}
