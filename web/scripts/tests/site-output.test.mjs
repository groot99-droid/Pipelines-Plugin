// Tests over the built site: true counts on the home page, share cards, robots.txt, the sitemap
// and the head tags. They read web/site/dist, so build first (npm run build in web/site).
// With no build they are skipped, and say so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DATA, WEB, readJson } from '../lib/common.mjs';

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const built = existsSync(join(DIST, 'index.html'));
const skip = built ? false : 'no built site: run "npm run build" in web/site first';
const read = (p) => readFileSync(join(DIST, p), 'utf8');
const textOf = (html) => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

// Counted here from the lists themselves, not through site.ts and not from any "counts" field.
const esc = readJson(join(DATA, 'esc.json'));
const scenes = readJson(join(DATA, 'scenes.json')).scenes;
const tools = readJson(join(DATA, 'tools', 'tools.json')).tools;
const hub = readJson(join(DATA, 'hub.json')).entries.filter((e) => e.enabled !== false);
const modes = esc.games.flatMap((g) => (g.episodes ? g.episodes.flatMap((e) => e.modes) : g.modes ?? []));
const N = {
  scenes: scenes.length,
  projects: new Set(scenes.map((s) => s.project)).size,
  sets: readJson(join(DATA, 'film-sets.json')).sets.length,
  models: readJson(join(DATA, 'models.json')).models.length,
  games: esc.games.length,
  prototypes: modes.length,
  tools: tools.length,
  live: tools.filter((t) => t.form === 'browser').length,
  titles: hub.filter((e) => e.section === 'games').length,
  // On the stamps of the shot list: "392 ready", "9 ready", "3 live, 1 prototype", "4 live".
  scenesReady: scenes.filter((s) => s.stills.length > 0).length,
  toolsReady: tools.filter((t) => t.status === 'ready').length,
  gamesLive: hub.filter((e) => e.section === 'games' && e.entry.status === 'live').length,
  gamesPrototype: hub.filter((e) => e.section === 'games' && e.entry.status === 'prototype').length,
  worksLive: hub.filter((e) => ['strategy', 'world-building', 'other-work'].includes(e.section) && e.entry.status === 'live').length,
};
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const value = (t) => (/^\d+$/.test(t) ? Number(t) : WORDS.indexOf(t.toLowerCase()));
const NUM = `([1-9]\\d*|${WORDS.slice(1).join('|')})`;

// A figure that starts with 0 is a section number ("01 Scenes"), not a count.
// Every place where a number stands before one of these words must agree with the data.
const CLAIMS = [
  ['scenes', N.scenes, `${NUM} scenes\\b`],
  ['projects', N.projects, `${NUM} projects\\b`],
  ['film sets', N.sets, `${NUM} (?:finished )?(?:film )?sets\\b`],
  ['models', N.models, `${NUM} models\\b`],
  ['games in design', N.games, `${NUM} games\\b`],
  ['playable prototypes', N.prototypes, `${NUM} (?:playable )?prototypes\\b`],
  ['tools', N.tools, `${NUM} tools\\b`],
  ['tools in the browser', N.live, `${NUM}(?: of which)? runs? in (?:the|your) browser`],
];

test('home page: every count agrees with the data', { skip }, () => {
  const html = read('index.html');
  const description = html.match(/<meta name="description" content="([^"]*)"/)[1];
  // The introduction, which is also the description, gives three figures. The rest stand in the rows of the shot list.
  const inIntro = ['scenes', 'film sets', 'playable prototypes'];
  for (const [where, text] of [['page', textOf(html)], ['description', description]]) {
    for (const [what, want, pattern] of CLAIMS) {
      const found = [...text.matchAll(new RegExp(`\\b${pattern}`, 'gi'))].map((m) => m[1]);
      if (where === 'page' || inIntro.includes(what)) assert.ok(found.length, `${where}: says how many ${what}`);
      for (const f of found) assert.equal(value(f), want, `${where}: "${f}" for ${what}, the data says ${want}`);
    }
  }
});

test('home page: no number is left that nobody checks', { skip }, () => {
  const known = new Set(Object.values(N));
  const text = textOf(read('index.html'));
  // Numbers in the shot list's sentences: figures that are not a section number, a year or the slate's date.
  const about = [...text.matchAll(/(?<![\w./-])(\d{1,4})(?= [a-z])/g)].map((m) => Number(m[1]));
  for (const n of about) assert.ok(known.has(n), `the home page says ${n}, which is no count in the data`);
});

test('share cards: each is a 1200 by 630 JPEG under 200 KB, and its line is up to date', { skip }, () => {
  const made = JSON.parse(read('cards/cards.json'));
  const pages = readdirSync(join(DIST, 'lab', 'cards'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual(Object.keys(made).sort(), pages.sort());
  for (const key of pages) {
    const buf = readFileSync(join(DIST, 'cards', `${key}.jpg`));
    assert.ok(buf.length < 200 * 1024, `${key}: ${buf.length} bytes`);
    assert.deepEqual(jpegSize(buf), [1200, 630], key);
    const line = read(`lab/cards/${key}/index.html`).match(/<p\b[^>]*>([^<]*)<\/p>/)[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    assert.equal(made[key], line, `${key}: the picture is out of date. Run web/scripts/build-share-cards.mjs`);
  }
});

function jpegSize(buf) {
  for (let i = 2; i < buf.length;) {
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xc2) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

const pages = [];
if (built) (function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.html')) pages.push(relative(DIST, p).split(sep).join('/'));
  }
})(DIST);

test('head tags: every page outside /lab/ has the full set, and its picture exists', { skip }, () => {
  for (const p of pages.filter((x) => !x.startsWith('lab/'))) {
    const html = read(p);
    for (const t of ['og:title', 'og:description', 'og:type', 'og:image', 'og:image:width', 'og:image:height', 'og:image:alt']) {
      assert.match(html, new RegExp(`<meta property="${t}" content="[^"]+"`), `${p}: ${t}`);
    }
    assert.match(html, /<meta name="twitter:card" content="summary_large_image"/, p);
    assert.match(html, /<meta name="theme-color" content="#efeadd"/, p);
    const img = new URL(html.match(/property="og:image" content="([^"]+)"/)[1]);
    assert.ok(existsSync(join(DIST, img.pathname)), `${p}: ${img.pathname}`);
    if (p === '404.html') { assert.doesNotMatch(html, /rel="canonical"/); continue; }
    const at = '/' + p.replace(/index\.html$/, '');
    assert.equal(new URL(html.match(/rel="canonical" href="([^"]+)"/)[1]).pathname, at, p);
    assert.equal(new URL(html.match(/property="og:url" content="([^"]+)"/)[1]).pathname, at, p);
  }
  for (const [p, key] of [['index', 'default'], ['scenes/index', 'scenes'], ['esc-zine99/index', 'esc'], ['games/index', 'games'], ['tools/index', 'tools'], ['work/index', 'work'], ['credits/index', 'default'], ['privacy/index', 'default']]) {
    assert.ok(read(`${p}.html`).includes(`/cards/${key}.jpg"`), `${p} carries the ${key} card`);
  }
});

test('privacy page: the contact line is filled in', { skip }, () => {
  const html = read('privacy/index.html');
  assert.ok(!/data-owner-gap|\[Owner to add/.test(html), 'the privacy page still has a gap for the owner to fill');
  assert.match(html, /href="mailto:[^"@]+@rosw\.org"/, 'the privacy page gives no address to write to');
});

// The scripts a page can carry: every line of the site's source that is not a comment.
const SRC = join(WEB, 'site', 'src');
const sources = readdirSync(SRC, { recursive: true }).map(String).filter((p) => /\.(astro|[cm]?[jt]sx?)$/.test(p)).map((p) => {
  const code = readFileSync(join(SRC, p), 'utf8').replace(/(^|[\s{(,;])(?:\/\*[\s\S]*?\*\/|\/\/.*$)/gm, '$1');
  return [p.split(sep).join('/'), code];
});

test('privacy page: it names every key the site keeps in a browser, and no other', () => {
  // A key is a word in quotes, or a constant that some file sets to one.
  const constants = new Map();
  for (const [, code] of sources) for (const [, name, text] of code.matchAll(/\bconst (\w+) = ['"]([^'"]+)['"]/g)) constants.set(name, [...(constants.get(name) ?? []), text]);
  const used = new Set();
  for (const [p, code] of sources) {
    assert.doesNotMatch(code, /\bindexedDB\b|\bdocument\.cookie\b|\bcookieStore\b|\bcaches\.open\b|\bstorage\.getDirectory\b|\bserviceWorker\b/, `${p}: another kind of storage; tell the privacy page and this test`);
    for (const m of code.matchAll(/\b(?:local|session)Storage\b(?:\s*\.\s*(?:get|set|remove)Item\(\s*(?:(\w+)|['"]([^'"]+)['"])\s*[,)])?/g)) {
      const own = m[1] && code.match(new RegExp(`\\bconst ${m[1]} = ['"]([^'"]+)['"]`))?.[1];
      const found = m[2] ?? own ?? (constants.get(m[1])?.length === 1 ? constants.get(m[1])[0] : null);
      assert.ok(found, `${p}: the key of "${code.slice(m.index, m.index + 60)}" cannot be read; use a named constant`);
      used.add(found);
    }
  }
  const page = readFileSync(join(SRC, 'pages', 'privacy.astro'), 'utf8');
  const named = [...page.match(/const KEPT = \[([\s\S]*?)\n\];/)[1].matchAll(/'([^']+)'\],/g)].map((m) => m[1]);
  assert.ok(used.size > 0);
  assert.deepEqual([...used].sort(), named.sort());
});

test('privacy page: the built page shows each key, and its count is right', { skip }, () => {
  const text = textOf(read('privacy/index.html'));
  const keys = [...text.matchAll(/\brosw-[a-z-]+/g)].map((m) => m[0]);
  assert.equal(new Set(keys).size, keys.length);
  assert.match(text, new RegExp(`Storage in your browser ${WORDS[keys.length + 1]} things`, 'i'));
  assert.match(text, /Names that start with ez99:/);
});

test('film sets: each is stamped from its own status, on the Scenes front and on its page', { skip }, () => {
  const stampOf = (html) => html.match(/<span class="stamp stamp--\w+"[^>]*>([^<]+)</)[1];
  const strip = read('scenes/index.html').match(/id="sets"[\s\S]*?<\/figure>/)[0].split(/<li\b/).slice(1);
  const sets = readJson(join(DATA, 'film-sets.json')).sets;
  assert.equal(strip.length, sets.length);
  sets.forEach((s, i) => {
    const want = s.status === 'Finished' ? 'ready' : 'in production';
    assert.ok(strip[i].includes(`href="/scenes/sets/${s.slug}/"`), s.slug);
    assert.equal(stampOf(strip[i]), want, `${s.slug} on the Scenes front`);
    assert.equal(stampOf(read(`scenes/sets/${s.slug}/index.html`)), want, `${s.slug} on its own page`);
  });
  // The home page stands in the Ten Bells and stamps it ready.
  assert.equal(sets.find((s) => s.slug === 'ten-bells').status, 'Finished');
});

test('film sets: the licence speaks of a clip only where one plays', { skip }, () => {
  for (const s of readJson(join(DATA, 'film-sets.json')).sets.filter((x) => x.share_alike)) {
    const html = read(`scenes/sets/${s.slug}/index.html`);
    const n = [...html.matchAll(/<video\b/g)].length;
    const want = ['The stills', 'The stills and the clip', 'The stills and the clips'][Math.min(n, 2)];
    assert.ok(textOf(html).includes(`${want} on this page carry the same licence`), s.slug);
  }
});

test('work page: a download has a rights line beside it', { skip }, () => {
  const rows = read('work/index.html').split(/<li class="works-row\b/).slice(1).filter((r) => r.includes('works-kind--download'));
  assert.ok(rows.length > 0);
  for (const r of rows) assert.match(textOf(r.split('</ol>')[0]), /where the installer is\. All rights reserved, except where a page says otherwise\./);
});

test('headers: the host sets them, and no list of them is served as a page', { skip }, () => {
  const caddy = readFileSync(join(WEB, 'site', 'Caddyfile'), 'utf8');
  assert.match(caddy, /X-Content-Type-Options "nosniff"/);
  assert.match(caddy, /Referrer-Policy "strict-origin-when-cross-origin"/);
  assert.ok(!existsSync(join(DIST, '_headers')));
});

test('headers: files whose names change are kept for a year, pages are asked for again each time', { skip }, () => {
  const caddy = readFileSync(join(WEB, 'site', 'Caddyfile'), 'utf8');
  const code = caddy.replace(/^\s*#.*$/gm, '');
  // The long rule reaches /_astro/ alone, and only a file that is there: a missing one gets the 404 page.
  assert.match(code, /@hashed \{\s*path \/_astro\/\*\s*file \{path\}\s*\}/);
  const kept = [...code.matchAll(/^\s*header (\S+ )?Cache-Control "([^"]+)"$/gm)].map((m) => [m[1]?.trim() ?? '', m[2]]);
  assert.deepEqual(kept, [['', 'no-cache'], ['@hashed', 'public, max-age=31536000, immutable']]);
  assert.match(code, /route \{\s*header Cache-Control[^\n]+\s*header @hashed[^\n]+\s*\}/, 'inside "route" the later rule wins');
  // Every file there carries a hash of its content in its name.
  const files = readdirSync(join(DIST, '_astro'), { recursive: true }).map(String).filter((f) => statSync(join(DIST, '_astro', f)).isFile());
  assert.ok(files.length > 0);
  for (const f of files) assert.match(f, /[.-][\w-]{8,}\.\w+$/, `_astro/${f} has no hash in its name`);
});

test('site address: every full link of the site to itself starts with SITE_URL, and nothing else names an address', { skip }, () => {
  const origins = new Map();
  const add = (link, where) => { const o = new URL(link).origin; if (!origins.has(o)) origins.set(o, where); };
  for (const p of pages) {
    const html = read(p);
    for (const m of html.matchAll(/(?:rel="canonical" href|property="og:(?:url|image)" content|name="twitter:image" content)="([^"]+)"/g)) add(m[1], p);
  }
  for (const f of ['sitemap-index.xml', 'sitemap-0.xml']) for (const m of read(f).matchAll(/<loc>([^<]+)<\/loc>/g)) add(m[1], f);
  for (const m of read('robots.txt').matchAll(/^Sitemap: (\S+)$/gm)) add(m[1], 'robots.txt');
  assert.equal(origins.size, 1, JSON.stringify([...origins]));
  if (process.env.SITE_URL) assert.equal([...origins.keys()][0], new URL(process.env.SITE_URL).origin);
  // The one place it is read, and the places that use it.
  const config = readFileSync(join(WEB, 'site', 'astro.config.mjs'), 'utf8');
  assert.match(config, /const site = process\.env\.SITE_URL \|\| 'http:\/\/localhost:4321'/);
  for (const s of [...sources.map(([, code]) => code), config]) {
    assert.doesNotMatch(s, /https?:\/\/(?:www\.)?(?:rosw\.org|[\w.-]+\.up\.railway\.app)/);
  }
});

test('links to the repository: none opens a folder with files of Procreate or of a seller', { skip }, () => {
  const packs = JSON.parse(readFileSync(join(SRC, 'data', 'tools', 'brushes', 'index.json'), 'utf8')).packs;
  const own = packs.filter((p) => p.kind === 'own').map((p) => `brushes/library/user/${p.id}`);
  const seen = new Set();
  for (const p of pages) for (const m of read(p).matchAll(/href="https:\/\/github\.com\/[^/"]+\/[^/"]+\/(?:tree|blob)\/[^/"]+\/(brushes[^"#?]*)"/g)) {
    const at = m[1].replace(/\/$/, '');
    assert.ok(own.includes(at) || at === 'brushes/pipeline', `${p}: ${at}`);
    if (p === 'tools/brushes/search/index.html') seen.add(at);
  }
  assert.deepEqual([...seen].sort(), own.sort(), 'the brush page links each of the studio\'s own packs');
});

test('the brush pages say "the studio", as the rest of the site does', { skip }, () => {
  for (const p of ['tools/brushes/index.html', 'tools/brushes/search/index.html']) assert.doesNotMatch(read(p), /\bowner(?:'|&#39;|’)s\b/, p);
  // The page writes some of its lines itself. Comments may say what they like.
  assert.doesNotMatch(readFileSync(join(SRC, 'tools', 'brushes', 'page.js'), 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, ''), /owner's/);
});

test('names of scenes, film sets and models are 13px on a phone, and the small type around them stays', () => {
  const css = (f) => readFileSync(join(SRC, 'styles', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css('tokens.css'), /@media \(max-width: 900px\) \{ :root \{ --t-name: 0\.8125rem; \} \}/);
  assert.match(css('tokens.css'), /--t-micro: 0\.6875rem;\s*--t-small: 0\.75rem;/);
  for (const head of ['.sc-cell__edge span', '.sc-set .contact__edge span', '.sc-model .contact__edge h4']) {
    const rule = css('scenes.css').split(`\n${head} {`)[1];
    assert.match(rule?.split('}')[0] ?? '', /font-size: var\(--t-name\)/, head);
  }
});

test('site icon: the pages link the rose, and the files are in the build', { skip }, () => {
  const html = read('index.html');
  assert.match(html, /<link rel="icon" type="image\/png" sizes="96x96" href="\/favicon\.png"/);
  assert.doesNotMatch(html, /favicon\.svg/, 'the home page still links the old icon');
  for (const f of ['favicon.png', 'favicon.ico', 'apple-touch-icon.png']) assert.ok(read(f).length > 0, `${f} is missing from the build`);
});

test('robots.txt follows the same switch as the noindex tag', { skip }, () => {
  const robots = read('robots.txt');
  const closed = /<meta name="robots" content="noindex, nofollow"/.test(read('index.html'));
  if (closed) {
    assert.match(robots, /^Disallow: \/$/m);
    assert.doesNotMatch(robots, /Allow: \/|Sitemap/);
    for (const p of pages) assert.match(read(p), /<meta name="robots" content="noindex, nofollow"/, p);
  } else {
    assert.match(robots, /^Allow: \/$/m);
    assert.match(robots, /^Sitemap: https:\/\/[^/]+\/sitemap-index\.xml$/m);
    // A crawler kept out of /lab/ would never read the noindex on its pages.
    assert.doesNotMatch(robots, /^Disallow:/m);
    assert.match(read('404.html'), /<meta name="robots" content="noindex, nofollow"/);
  }
  const lab = pages.filter((x) => x.startsWith('lab/'));
  assert.ok(lab.length > 0);
  for (const p of lab) assert.match(read(p), /<meta name="robots" content="noindex, nofollow"/, p);
});

test('sitemap: every page a visitor should find, and no other', { skip }, () => {
  const listed = [...read('sitemap-0.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  const want = pages
    .filter((p) => !p.startsWith('lab/') && p !== '404.html' && !/http-equiv="refresh"/.test(read(p)))
    .map((p) => '/' + p.replace(/index\.html$/, ''));
  assert.deepEqual([...listed].sort(), want.sort());
});
