// Builds the public copy of the ESC-zine99 prototypes and the data the section page reads.
//
//   node build-esc.mjs --src <clone of the prototype repo> --media <media folder>
//                      [--rebuild] [--all] [--skip-verify] [--shots <folder>] [--drop-flagged]
//
// The two folders can also come from HUB_ESC_SRC and HUB_MEDIA_LOCAL. Neither has a default,
// so no path from one machine is ever written into this repo.
//
// What it does, in order:
//   1. runs the repo's own build (python tools/web/build.py) unless its output is already there;
//   2. writes a self-contained copy to <media>/esc-zine99/play/: a proper page round the
//      fragment, every path relative, the fonts as local files, the held game left out;
//   3. resizes key art to WebP under <media>/esc-zine99/keyart/;
//   4. writes web/site/src/data/esc.json for the section page;
//   5. opens the copy in a headless browser and checks it (hard timeouts throughout);
//   6. runs check-output.mjs over the copy.
//
// --all visits every mode in step 5, not just three. --shots saves screenshots.
// --drop-flagged also leaves out of the copy every picture its keyart.json marks needs_review
// (the prototypes then fall back to a still or to no picture). Off by default: the copy
// shows what the repository's own build shows.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { startServer } from './serve-media.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const flag = (name) => process.argv.includes('--' + name);
const fail = (msg) => { console.error('FAIL: ' + msg); process.exit(1); };

const SRC = arg('src', process.env.HUB_ESC_SRC || '');
const MEDIA = arg('media', process.env.HUB_MEDIA_LOCAL || '');
if (!SRC || !existsSync(join(SRC, 'tools', 'web', 'build.py'))) fail('give the prototype repo with --src or HUB_ESC_SRC');
if (!MEDIA || !existsSync(MEDIA)) fail('give the media folder with --media or HUB_MEDIA_LOCAL');
const src = resolve(SRC);
const OUT = join(resolve(MEDIA), 'esc-zine99', 'play');
const ART_OUT = join(resolve(MEDIA), 'esc-zine99', 'keyart');
const DATA_OUT = join(HERE, '..', 'site', 'src', 'data', 'esc.json');

// The whole run may never hang: a browser script that waits for ever costs hours.
const HARD_LIMIT_MS = flag('all') ? 20 * 60_000 : 8 * 60_000;
setTimeout(() => { console.error('FAIL: the run passed its hard time limit and was stopped'); process.exit(3); }, HARD_LIMIT_MS).unref();

// ---- the facts this build is held to ----
const HELD = ['man-eater'];           // title and premise only, until its review is finished
const HELD_NOTE = 'Held until a cultural review is finished.';
const SERIES = { slug: 'dr-tox', prefix: 'dr-tox-', title: 'Dr. Tox: Age of Glass & Greed' };
const EXPECT = { games: 11, links: 84, episodes: 4 };
// A game with no key art of its own takes one named picture instead.
const STAND_IN = { 'dr-tox-altrulan': { file: 'assets/locations/snakehead-holy-site.jpg', alt: 'The holy site at Snakehead, a location painting for Dr. Tox: Altrulan' } };

const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const words = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen'];
const word = (n) => words[n] ?? String(n);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
function replaceOnce(text, from, to, what) {
  const at = typeof from === 'string' ? text.indexOf(from) : text.search(from);
  if (at < 0) fail(`the source changed: could not find ${what}`);
  return text.replace(from, to);
}

// ---- 1. the repo's own build ----
const catalogFile = join(src, 'web', 'data', 'catalog.js');
if (flag('rebuild') || !existsSync(catalogFile) || !existsSync(join(src, 'web', 'assets', 'threads.json'))) {
  console.log('..   running the prototype build');
  const r = spawnSync('python', ['tools/web/build.py'], { cwd: src, encoding: 'utf8', timeout: 10 * 60_000 });
  if (r.status !== 0) fail('the prototype build failed: ' + (r.stderr || r.error || '').toString().slice(-400));
  console.log('ok   ' + r.stdout.trim().split('\n').pop().trim());
} else {
  console.log('ok   reusing the prototype build already in the source folder');
}
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf8', timeout: 20_000 }).stdout.trim();
const catalog = JSON.parse(read(catalogFile).replace(/^[\s\S]*?export default\s*/, '').replace(/;\s*$/, ''));

const kept = catalog.games.filter((g) => !HELD.includes(g.slug));
const episodes = kept.filter((g) => g.slug.startsWith(SERIES.prefix));
if (episodes.length !== EXPECT.episodes) fail(`expected ${EXPECT.episodes} episodes of the series, found ${episodes.length}`);
// The episodes stand together, in order, where the first of them stands.
const firstEp = kept.findIndex((g) => g.slug.startsWith(SERIES.prefix));
const ordered = [...kept.slice(0, firstEp).filter((g) => !g.slug.startsWith(SERIES.prefix)), ...episodes, ...kept.slice(firstEp).filter((g) => !g.slug.startsWith(SERIES.prefix))];

// Each game's loading module holds its public premise and the fonts it asks for.
const meta = {};
for (const g of catalog.games) {
  const text = read(join(src, 'web', g.loading));
  const intro = text.match(/menuIntro:\s*((?:"(?:[^"\\]|\\.)*"\s*\+?\s*)+)/);
  if (!intro) fail(`no menuIntro in ${g.loading}`);
  const premise = [...intro[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`)).join('');
  const fonts = text.match(/fonts:\s*"([^"]+)"/);
  meta[g.slug] = { premise: premise.trim(), fonts: fonts ? fonts[1] : null };
}
const epNo = (g) => Number((meta[g.slug].premise.match(/^Episode (\d) of 4\./) || [])[1]);
episodes.forEach((g, i) => { if (epNo(g) !== i + 1) fail(`episode order: ${g.slug} is not episode ${i + 1}`); });

// ---- 2. the copy ----
if (!OUT.replace(/\\/g, '/').endsWith('/esc-zine99/play')) fail('refusing to clear an unexpected folder');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const web = join(src, 'web');
cpSync(join(web, 'lib'), join(OUT, 'lib'), { recursive: true });
for (const g of ordered) {
  cpSync(join(web, 'games', g.slug), join(OUT, 'games', g.slug), { recursive: true });
  for (const kind of ['stills', 'pictographs', 'keyart']) {
    const from = join(web, 'assets', kind, g.slug);
    if (existsSync(from)) cpSync(from, join(OUT, 'assets', kind, g.slug), { recursive: true });
  }
  if (g.art) cpSync(join(web, g.art), join(OUT, g.art));
}
const threads = JSON.parse(read(join(web, 'assets', 'threads.json')));
for (const slug of HELD) delete threads[slug];
for (const t of Object.values(threads)) if (HELD.includes(t.from)) delete t.from;
writeFileSync(join(OUT, 'assets', 'threads.json'), JSON.stringify(threads));

// Pictures marked needs_review in a game's keyart.json: counted always, left out on request.
let flagged = 0;
const trimmed = ordered.map((g) => {
  const man = join(src, 'games', g.slug, 'keyart', 'keyart.json');
  const ids = existsSync(man) ? JSON.parse(read(man)).images.filter((a) => a.needs_review && g.keyart[a.id]).map((a) => a.id) : [];
  flagged += ids.length;
  if (!flag('drop-flagged') || !ids.length) return g;
  const gone = new Set(ids.map((id) => g.keyart[id]));
  for (const file of gone) rmSync(join(OUT, file), { force: true });
  return { ...g, keyart: Object.fromEntries(Object.entries(g.keyart).filter(([id]) => !ids.includes(id))), endings: g.endings.map((e) => (gone.has(e.image) ? { ...e, image: '' } : e)) };
});
console.log(`..   ${flagged} picture(s) in the copy are marked needs_review at the source: ${flag('drop-flagged') ? 'left out' : 'kept (use --drop-flagged to leave them out)'}`);
const outCatalog = { games: trimmed.map((g) => (g.slug.startsWith(SERIES.prefix) ? { ...g, episode: { n: epNo(g), of: EXPECT.episodes } } : g)) };
mkdirSync(join(OUT, 'data'), { recursive: true });
writeFileSync(join(OUT, 'data', 'catalog.js'), '// Generated for the public copy. Do not edit.\nexport default ' + JSON.stringify(outCatalog, null, 1) + ';\n');

const nCovers = ordered.length;
const nStories = ordered.length - episodes.length;
const nGames = nStories + 1;
const nModes = ordered.reduce((n, g) => n + g.modes.length, 0);
const styles = ordered.flatMap((g) => g.modes.map((m) => m.style));
const stylesUnique = new Set(styles).size === styles.length;

// -- fonts: every family the pages ask Google for, fetched once and kept in the copy --
const shell = read(join(web, 'index.html'));
const shellFonts = shell.match(/https:\/\/fonts\.googleapis\.com\/css2\?([^"]+?)(?:&display=swap)?"/);
if (!shellFonts) fail('the source changed: no font stylesheet in index.html');
const queries = [...new Set([shellFonts[1].replace(/&amp;/g, '&'), ...ordered.map((g) => meta[g.slug].fonts).filter(Boolean)])];
const cache = join(tmpdir(), 'hub-esc-fonts');
mkdirSync(cache, { recursive: true });
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
async function get(url, as = 'text') {
  const key = join(cache, createHash('sha1').update(url).digest('hex') + (as === 'text' ? '.txt' : '.bin'));
  if (existsSync(key)) return as === 'text' ? read(key) : readFileSync(key);
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return null;
  const body = as === 'text' ? await res.text() : Buffer.from(await res.arrayBuffer());
  writeFileSync(key, body);
  return body;
}
const SUBSETS = new Set(['latin', 'latin-ext', 'greek']); // one game writes a few Greek letters
const faces = new Map();    // one entry per distinct @font-face
const fileOf = new Map();   // remote address -> local file name
const families = new Map(); // family -> { files }
for (const q of queries) {
  const css = await get(`https://fonts.googleapis.com/css2?${q}&display=swap`);
  if (!css) fail('could not fetch a font stylesheet');
  for (const m of css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{([^}]+)\}/g)) {
    const [, subset, body] = m;
    if (!SUBSETS.has(subset)) continue;
    const prop = (name) => (body.match(new RegExp(name + ':\\s*([^;]+);')) || [])[1]?.trim();
    const family = prop('font-family').replace(/['"]/g, '');
    const url = (body.match(/url\((https:\/\/[^)]+\.woff2)\)/) || [])[1];
    if (!url) fail('a font face has no woff2 file');
    const style = prop('font-style'), weight = prop('font-weight'), range = prop('unicode-range');
    if (!fileOf.has(url)) {
      const base = `${family.toLowerCase().replace(/\s+/g, '-')}-${style}-${weight.replace(/\s+/g, '_')}-${subset}`;
      let name = base + '.woff2';
      for (let n = 2; [...fileOf.values()].includes(name); n++) name = `${base}-${n}.woff2`;
      fileOf.set(url, name);
    }
    const stretch = prop('font-stretch');
    const key = [family, style, weight, stretch, range, url].join('|');
    faces.set(key, `/* ${subset} */\n@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};${stretch ? `font-stretch:${stretch};` : ''}font-display:swap;src:url(${fileOf.get(url)}) format('woff2');unicode-range:${range}}`);
    if (!families.has(family)) families.set(family, new Set());
    families.get(family).add(fileOf.get(url));
  }
}
mkdirSync(join(OUT, 'fonts', 'licences'), { recursive: true });
for (const [url, name] of fileOf) {
  const bin = await get(url, 'bin');
  if (!bin) fail('could not fetch a font file');
  writeFileSync(join(OUT, 'fonts', name), bin);
}
writeFileSync(join(OUT, 'fonts', 'fonts.css'), '/* Fonts kept with the prototypes, so no page asks another host for them. See fonts.json. */\n' + [...faces.values()].join('\n') + '\n');
// Licence and copyright line of each family, read from the public Google Fonts repository.
const LICENCE = { OFL: ['ofl', 'OFL-1.1', 'OFL.txt'], APACHE2: ['apache', 'Apache-2.0', 'LICENSE.txt'], UFL: ['ufl', 'UFL-1.0', 'UFL.txt'] };
const fontRecords = [];
for (const [family, files] of [...families].sort((a, b) => a[0].localeCompare(b[0]))) {
  const dir = family.toLowerCase().replace(/\s+/g, '');
  let rec = null;
  for (const [folder, spdx, file] of Object.values(LICENCE)) {
    const pb = await get(`https://raw.githubusercontent.com/google/fonts/main/${folder}/${dir}/METADATA.pb`);
    if (!pb) continue;
    const text = await get(`https://raw.githubusercontent.com/google/fonts/main/${folder}/${dir}/${file}`);
    if (!text) fail(`no licence text for a font family (${dir})`);
    writeFileSync(join(OUT, 'fonts', 'licences', `${dir}-${file}`), text);
    rec = {
      family,
      licence: spdx,
      copyright: (pb.match(/copyright:\s*"((?:[^"\\]|\\.)*)"/) || [])[1] || '',
      licence_text: `licences/${dir}-${file}`,
      source: `https://github.com/google/fonts/tree/main/${folder}/${dir}`,
      files: [...files].sort(),
    };
    break;
  }
  if (!rec) fail(`no licence record found for a font family (${dir})`);
  fontRecords.push(rec);
}
writeFileSync(join(OUT, 'fonts', 'fonts.json'), JSON.stringify({ note: 'Open-licence fonts, served from this folder. Latin, Latin Extended and Greek only.', families: fontRecords }, null, 1) + '\n');
console.log(`ok   fonts: ${fontRecords.length} families, ${fileOf.size} files, kept locally (${[...new Set(fontRecords.map((f) => f.licence))].join(', ')})`);

// -- the shell script: no font request, honest counts, episodes marked --
let app = read(join(web, 'lib', 'app.js'));
app = replaceOnce(app, /  if \(meta\.fonts && !fontsLoaded\[meta\.fonts\]\) \{[\s\S]*?\n  \}\n/, '  // Fonts are local: fonts/fonts.css holds every family, loaded by the page.\n', 'the font loader in app.js');
app = replaceOnce(app, 'let fontsLoaded = {};\n', '', 'the font cache in app.js');
app = replaceOnce(app, '<div class="facts"><span>${m}</span>', '<div class="facts">${g.episode ? `<span>Episode ${g.episode.n} of ${g.episode.of}</span>` : ""}<span>${m}</span>', 'the cover facts in app.js');
app = replaceOnce(app, '"The eleventh page"', '"The last page"', 'the thread heading in app.js');
app = replaceOnce(app, '"Ten things, each carried out of its own game and left in another. Here they are on one table."', '"Each thing was carried out of its own game and left in another. Here they are on one table."', 'the thread line in app.js');
app = replaceOnce(app, /\/\/ The collection thread on the hub:[^\n]*\n/, '// The collection thread on the hub: one slot per game that hides something, and a last page when all are found.\n', 'the thread comment in app.js');
writeFileSync(join(OUT, 'lib', 'app.js'), app);

// -- the page: the fragment wrapped in a real document --
let frag = shell;
frag = replaceOnce(frag, /<link rel="preconnect"[^>]*>\s*/, '', 'the preconnect link');
frag = replaceOnce(frag, /<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^>]*>\s*/, '', 'the font link');
frag = replaceOnce(frag, /<title>[^<]*<\/title>\s*/, '', 'the title');
frag = replaceOnce(frag, 'Ten games<br>from one vault', `${nGames} games<br>${nModes} prototypes`, 'the masthead count');
frag = replaceOnce(
  frag,
  /<p class="dek">[\s\S]*?<\/p>/,
  `<p class="dek">${cap(word(nStories))} stories and the ${word(episodes.length)} episodes of Dr. Tox, on ${word(nCovers)} covers. Each is a game in design that moves between <b>3D places</b>, <b>2D spaces you cross</b> and <b>1D puzzles you work out</b>. No game is finished: these are ${nModes} playable prototypes. Pick a cover to load the game and play its 2D modes and 1D games here in the page.</p>`,
  'the opening paragraph',
);
frag = replaceOnce(frag, 'The hub is a contact sheet of ten covers;', 'The hub is a contact sheet of covers;', 'the layout comment');
frag = replaceOnce(frag, ', and no style is used twice across the ten games.', stylesUnique ? ', and no style is used twice.' : '.', 'the colophon');
const cut = frag.indexOf('<main');
if (cut < 0) fail('the source changed: no <main> in index.html');
const CSP = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:";
const page = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<title>ESC-zine99: playable prototypes</title>
<link rel="stylesheet" href="fonts/fonts.css">
<style>:root{padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>
${frag.slice(0, cut).trim()}
</head>
<body>
<noscript><p style="padding:16px;max-width:60ch">These prototypes are small programs and need JavaScript to run. Nothing is sent anywhere: progress is kept in this browser only.</p></noscript>
${frag.slice(cut).trim()}
</body>
</html>
`;
writeFileSync(join(OUT, 'index.html'), page);

// -- nothing of the held game, and no other host, may be left in the copy --
const TEXT = new Set(['.html', '.js', '.css', '.json', '.svg']);
const all = [];
(function walk(dir) { for (const n of readdirSync(dir)) { const p = join(dir, n); statSync(p).isDirectory() ? walk(p) : all.push(p); } })(OUT);
const relOut = (p) => p.slice(OUT.length + 1).replace(/\\/g, '/');
const heldRx = new RegExp(HELD.map((s) => s.replace(/-/g, '[-_ ]?')).join('|') + '|w[ei]ndigo', 'i');
const hostRx = /https?:\/\/(?!www\.w3\.org\/)[a-z0-9.-]+/i;
const leftovers = [];
for (const p of all) {
  const r = relOut(p);
  if (heldRx.test(r)) leftovers.push(`${r}: file name belongs to the held game`);
  if (!TEXT.has(extname(p).toLowerCase()) || r.startsWith('fonts/fonts.json')) continue;
  read(p).split('\n').forEach((line, i) => {
    if (heldRx.test(line)) leftovers.push(`${r}:${i + 1}: names the held game`);
    if (/\bten\b/i.test(line) && (r === 'index.html' || r === 'lib/app.js')) leftovers.push(`${r}:${i + 1}: still says "ten"`);
    if (hostRx.test(line)) leftovers.push(`${r}:${i + 1}: names another host`);
  });
}
if (leftovers.length) { console.error(leftovers.slice(0, 40).join('\n')); fail(`${leftovers.length} leftover(s) in the copy`); }
const bytes = all.reduce((n, p) => n + statSync(p).size, 0);
console.log(`ok   copy: ${nCovers} covers, ${nModes} modes, ${all.length} files, ${(bytes / 1048576).toFixed(1)} MB`);

// ---- 3. key art ----
mkdirSync(ART_OUT, { recursive: true });
async function artFor(slug, title) {
  let file = null, alt = `Key art for ${title}`;
  const man = join(src, 'games', slug, 'keyart', 'keyart.json');
  if (existsSync(man)) {
    const wide = JSON.parse(read(man)).images.find((a) => a.id === 'key-art-wide');
    if (wide && !wide.needs_review) file = join(src, 'games', slug, wide.image);
  }
  if (!file && STAND_IN[slug]) { file = join(src, 'games', slug, STAND_IN[slug].file); alt = STAND_IN[slug].alt; }
  if (!file || !existsSync(file)) return null;
  const out = {};
  for (const [name, w, h] of [['small', 400, 225], ['tile', 800, 450], ['card', 1200, 630]]) {
    const rel = `esc-zine99/keyart/${slug}-${w}x${h}.webp`;
    await sharp(file).resize(w, h, { fit: 'cover', position: 'attention' }).webp({ quality: name === 'card' ? 80 : 76 }).toFile(join(ART_OUT, `${slug}-${w}x${h}.webp`));
    out[name] = { src: rel, width: w, height: h };
  }
  return { alt, ...out };
}

// ---- 4. the data the section page reads ----
const layer = (m) => (m.layer === '2d' ? '2D' : m.layer === '1d' ? '1D' : fail(`unknown layer ${m.layer}`));
const modesOf = (g) => g.modes.map((m) => ({ key: m.key, name: m.name, layer: layer(m), play: `esc-zine99/play/#${g.slug}--${m.key}` }));
const firstSentences = (s, n) => (s.match(/[^.!?]+[.!?]+(\s|$)/g) || [s]).slice(0, n).join('').trim();
const readme = read(join(src, 'README.md'));
const seriesRow = readme.split('\n').find((l) => l.startsWith(`| ${SERIES.title} |`));
if (!seriesRow) fail('the source changed: no series row in the README');
const seriesPremise = seriesRow.split('|')[3].trim().replace(/\.?$/, '.');

const games = [];
let seriesDone = false;
for (const g of catalog.games) {
  if (HELD.includes(g.slug)) {
    games.push({ slug: g.slug, title: g.title, premise: firstSentences(meta[g.slug].premise, 2), status: 'held', held: true, note: HELD_NOTE, art: null, modes: [] });
    continue;
  }
  if (g.slug.startsWith(SERIES.prefix)) {
    if (seriesDone) continue;
    seriesDone = true;
    const eps = [];
    for (const e of episodes) {
      eps.push({ n: epNo(e), slug: e.slug, title: e.title, premise: meta[e.slug].premise.replace(/^Episode \d of \d\.\s*/, ''), play: `esc-zine99/play/#${e.slug}`, art: await artFor(e.slug, e.title), modes: modesOf(e) });
    }
    const lead = eps.find((e) => e.art);
    games.push({ slug: SERIES.slug, title: SERIES.title, premise: seriesPremise, status: 'prototype', held: false, art: lead ? { ...lead.art, alt: `Key art for ${lead.title}` } : null, episodes: eps });
    continue;
  }
  games.push({ slug: g.slug, title: g.title, premise: meta[g.slug].premise, status: 'prototype', held: false, play: `esc-zine99/play/#${g.slug}`, art: await artFor(g.slug, g.title), modes: modesOf(g) });
}
games.forEach((g, i) => { g.no = String(i + 1).padStart(2, '0'); });
const links = games.flatMap((g) => (g.episodes ? g.episodes.flatMap((e) => e.modes) : g.modes));
if (games.length !== EXPECT.games) fail(`expected ${EXPECT.games} games, found ${games.length}`);
if (links.length !== EXPECT.links) fail(`expected ${EXPECT.links} play links, found ${links.length}`);
if (links.length !== nModes) fail('the data and the copy disagree on the number of modes');
if (games.filter((g) => g.held).some((g) => g.art || g.modes.length || g.play)) fail('the held game carries more than a title and a premise');
for (const l of links) if (heldRx.test(l.play)) fail('a play link leads to the held game');
const data = {
  source: { repo: 'groot99-droid/esc-ZINE99', commit },
  play: 'esc-zine99/play/',
  counts: { games: games.length, playable: games.filter((g) => !g.held).length, prototypes: links.length, two_d: links.filter((l) => l.layer === '2D').length, one_d: links.filter((l) => l.layer === '1D').length },
  games,
};
writeFileSync(DATA_OUT, JSON.stringify(data, null, 1) + '\n');
const artFiles = readdirSync(ART_OUT);
console.log(`ok   data: ${games.length} games, ${links.length} play links (${data.counts.two_d} 2D, ${data.counts.one_d} 1D); key art: ${artFiles.length} files, ${(artFiles.reduce((n, f) => n + statSync(join(ART_OUT, f)).size, 0) / 1024).toFixed(0)} KB`);

// ---- 5. the copy in a browser ----
if (!flag('skip-verify')) {
  const { chromium } = await import('playwright');
  const { server, url } = await startServer({ media: resolve(MEDIA), port: 0 });
  const base = `${url}/media/esc-zine99/play/`;
  const browser = await chromium.launch({ timeout: 30_000 });
  const problems = [];
  const outside = [];
  const shots = arg('shots');
  if (shots) mkdirSync(shots, { recursive: true });
  async function open(viewport) {
    const ctx = await browser.newContext({ viewport });
    ctx.setDefaultTimeout(15_000);
    ctx.setDefaultNavigationTimeout(20_000);
    await ctx.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith(url + '/') || u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
      outside.push(u);
      return route.abort();
    });
    return ctx;
  }
  async function visit(ctx, hash, name, check, shot) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    let problem = null;
    try {
      await page.goto(base + (hash ? '#' + hash : ''), { waitUntil: 'load', timeout: 20_000 });
      problem = await check(page);
      if (shot && shots) await page.screenshot({ path: join(shots, shot), timeout: 15_000 });
    } catch (e) { problem = String(e.message || e).split('\n')[0]; }
    await page.close();
    const bad = problem || errors[0];
    if (bad) problems.push(`${name}: ${problem || ''} ${errors.slice(0, 2).join(' | ')}`.trim());
    console.log(`${bad ? 'FAIL' : 'ok  '} ${name}`);
  }
  const fits = async (page, w) => { const sw = await page.evaluate(() => document.documentElement.scrollWidth); return sw <= w ? null : `page is ${sw} px wide on a ${w} px screen`; };
  const menuCheck = async (page) => {
    await page.waitForSelector('.cover', { timeout: 15_000 });
    const n = await page.locator('.cover').count();
    return n === nCovers ? null : `menu shows ${n} covers, expected ${nCovers}`;
  };
  const modeCheck = async (page) => {
    await page.waitForSelector('.play, .err', { timeout: 15_000 });
    await page.waitForTimeout(1500);
    if (await page.locator('.err').count()) return (await page.locator('.err').first().textContent()).trim();
    return (await page.locator('.play *').count()) < 3 ? 'mode drew almost nothing' : null;
  };

  const wide = await open({ width: 1440, height: 900 });
  const phone = await open({ width: 390, height: 844 });
  await visit(wide, '', 'menu, 1440 wide', menuCheck, 'play-menu-1440.png');
  await visit(phone, '', 'menu, 390 wide, no sideways scroll', async (p) => (await menuCheck(p)) || fits(p, 390), 'play-menu-390.png');
  // Three modes of three different games: the first, one from the middle, the last episode.
  const pick = (g, want) => g.modes.find((m) => m.layer === want) || g.modes[0];
  const three = [[ordered[0], '2d'], [ordered[Math.floor(nStories / 2)], '1d'], [ordered[ordered.length - 1], '2d']].map(([g, l]) => [g, pick(g, l)]);
  for (const [i, [g, m]] of three.entries()) {
    await visit(wide, `${g.slug}--${m.key}`, `mode ${g.slug} / ${m.key} (${m.layer})`, modeCheck, i === 0 ? 'play-mode-1440.png' : null);
  }
  await visit(phone, `${three[0][0].slug}--${three[0][1].key}`, `mode ${three[0][0].slug} / ${three[0][1].key}, 390 wide`, async (p) => (await modeCheck(p)) || fits(p, 390), 'play-mode-390.png');
  await visit(phone, ordered[0].slug, `game menu ${ordered[0].slug}, 390 wide`, async (p) => { await p.waitForSelector('.mode', { timeout: 15_000 }); return fits(p, 390); });
  for (const slug of HELD) {
    await visit(wide, slug, 'the held game falls back to the menu', async (p) => {
      await p.waitForTimeout(1200);
      const s = await p.evaluate(() => ({ hash: location.hash, hub: !document.getElementById('hub').hidden, stage: document.getElementById('stage').hidden }));
      return s.hash === '' && s.hub && s.stage ? menuCheck(p) : 'the held address did not fall back to the menu';
    });
  }
  if (flag('all')) {
    for (const g of ordered) {
      await visit(wide, g.slug, `game menu ${g.slug}`, async (p) => { await p.waitForSelector('.mode', { timeout: 15_000 }); const n = await p.locator('.mode').count(); return n === g.modes.length ? null : 'menu incomplete'; });
      for (const m of g.modes) await visit(wide, `${g.slug}--${m.key}`, `mode ${g.slug} / ${m.key}`, modeCheck);
    }
  }
  await browser.close();
  server.close();
  if (outside.length) problems.push(`${outside.length} request(s) left the folder's own address, first: ${outside[0].split('?')[0]}`);
  else console.log('ok   no request left the folder\'s own address');
  if (problems.length) { console.error(problems.join('\n')); fail(`${problems.length} problem(s) in the browser check`); }
  console.log(`ok   browser check passed${flag('all') ? ' for every mode' : ''}`);
}

// ---- 6. the publish guard ----
for (const folder of [OUT, ART_OUT]) {
  const r = spawnSync(process.execPath, [join(HERE, 'check-output.mjs'), folder, '--no-links'], { encoding: 'utf8', timeout: 5 * 60_000 });
  const tail = (r.stdout + r.stderr).trim().split('\n').slice(-12).map((l) => l.replace(resolve(MEDIA), '<media>')).join('\n');
  console.log(tail);
  if (r.status !== 0) fail('the publish guard refused the copy');
}
console.log(`DONE copy: ${all.length} files, ${(bytes / 1048576).toFixed(1)} MB, ${nModes} play links`);
process.exit(0);
