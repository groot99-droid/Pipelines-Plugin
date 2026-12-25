// The way in: who made the site, where to start, and pages that open with the work. Read from the built site
// (npm run build in web/site) and, for the header and the phone's clip, from the sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DATA, WEB, readJson } from '../lib/common.mjs';

const DIST = process.env.HUB_DIST || join(WEB, 'site', 'dist');
const SRC = join(WEB, 'site', 'src');
const skip = existsSync(join(DIST, 'index.html')) ? false : 'no built site: run "npm run build" in web/site first';
const read = (p) => readFileSync(join(DIST, p), 'utf8');
const source = (p) => readFileSync(join(SRC, p), 'utf8').replace(/\r\n/g, '\n');
const textOf = (html) => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const part = (html, from, to) => { const a = html.indexOf(from); assert.ok(a >= 0, `found: ${from}`); return html.slice(a, html.indexOf(to, a)); };
const NAME = 'Resonant Origins Studio Works';

function pages(dir = DIST, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) pages(p, out);
    else if (name.endsWith('.html')) out.push(relative(DIST, p).split(sep).join('/'));
  }
  return out;
}

test('the foot of every page: the full name, and a way to the contact line', { skip }, () => {
  let seen = 0;
  for (const p of pages()) {
    const html = read(p);
    if (!html.includes('<footer class="foot"')) continue;
    seen += 1;
    const foot = part(html, '<footer class="foot"', '</footer>');
    assert.ok(textOf(foot).startsWith(NAME), `${p}: the foot says the name`);
    assert.match(foot, /<a href="\/privacy\/#contact">Contact<\/a>/, p);
  }
  assert.ok(seen > 400, `${seen} pages have a foot`);
  // It lands on a heading with the word that was pressed.
  assert.match(read('privacy/index.html'), /<section[^>]*\bid="contact"[^>]*>\s*<h2[^>]*>Contact\b/);
});

test('the address and the number stand on the privacy page and nowhere else', { skip }, () => {
  // Their values are not written here: they are read from the links of the page that has them.
  const own = [...read('privacy/index.html').matchAll(/href="(mailto|tel):([^"]+)"/g)].map((m) => m[2]);
  assert.equal(own.length, 2);
  for (const p of pages()) {
    if (p === 'privacy/index.html') continue;
    const html = read(p);
    assert.ok(!own.some((v) => html.includes(v)), `${p} prints a contact detail`);
    assert.ok(!/href="(mailto|tel):/.test(html), `${p} has a mail or telephone link`);
  }
});

test('home: the introduction opens with the name and has three figures at most', { skip }, () => {
  const who = textOf(part(read('index.html'), '<p class="os-who"', '</p>'));
  assert.ok(who.startsWith(`${NAME} The studio makes `), who); // the name is a heading, so the line under it is a sentence of its own
  assert.ok((who.match(/\d+/g) || []).length <= 3, who);
});

test('home: three things to start with, each a link straight to the thing', { skip }, () => {
  const html = read('index.html');
  const start = part(html, '<section id="start"', '</section>');
  const links = [...start.matchAll(/<a class="os-shot__go[^"]*" href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(links.length, 3);
  assert.equal(links[0], '/scenes/sets/castle-laboratory/');
  assert.ok(existsSync(join(DIST, links[0], 'index.html')));
  assert.match(links[1], /\/Who-Did-It\/$/);
  const modes = readJson(join(DATA, 'esc.json')).games.flatMap((g) => g.modes ?? []);
  assert.ok(modes.some((m) => links[2].endsWith(m.play)), `${links[2]} is a prototype`);
  assert.ok(html.indexOf('id="stage"') < html.indexOf('id="start"') && html.indexOf('id="start"') < html.indexOf('id="shot-list"'));
});

test('home: each row shows a picture of its own', { skip }, () => {
  const rows = read('index.html').split('<li class="os-shot ').slice(1);
  assert.equal(rows.length, 5);
  const src = rows.map((r) => r.match(/os-shot__pic[\s\S]*?<img[^>]*?src="([^"]+)"/)[1]);
  assert.equal(new Set(src).size, 5, src.join(' '));
  assert.ok(!src.some((s) => /ten-bells/.test(s)), 'none is the pub, which is the set above');
});

test('home: a stamp says what the page it leads to says', { skip }, () => {
  const stamps = read('index.html').split('<li class="os-shot ').slice(1).map((r) => r.match(/class="stamp[^"]*">([^<]+)</)[1]);
  const [scenes, esc, games, tools, work] = stamps;
  const first = (p) => read(p).match(/class="stamp[^"]*">([^<]+)</)[1];
  // The Scenes page has no stamp of its own: its first line says how many are ready.
  assert.match(scenes, /^\d+ ready$/);
  assert.ok(textOf(part(read('scenes/index.html'), 'class="pagehead', '</p>')).includes(`${scenes.split(' ')[0]} are ready`), scenes);
  assert.equal(esc, first('esc-zine99/index.html'));
  assert.ok(textOf(part(read('games/index.html'), 'class="pagehead', '</p>')).includes(games), games);
  const count = (html, word) => (html.match(new RegExp(`class="stamp[^"]*">${word}<`, 'g')) || []).length;
  assert.equal(tools, `${count(read('tools/index.html'), 'ready')} ready`);
  assert.equal(work, `${count(read('work/index.html'), 'live')} live`);
});

test('home: the live set asks for a click, and the wait for it is at the lower left', () => {
  const home = source('components/home/HomeSetLive.astro');
  assert.ok(home.includes("'Live set. Click a mark to go there.'"));
  const rule = source('styles/home.css').match(/\.os-wait \{([^}]*)\}/)[1];
  assert.match(rule, /inset: auto auto [^;]+ var\(--margin\)/);
});

test('home: the clip of a phone is fetched by the script alone, and never against the visitor\'s wish', { skip }, () => {
  const video = read('index.html').match(/<video id="set-film"[^>]*>/)[0];
  assert.ok(!/\ssrc=/.test(video) && /data-src="[^"]+ten-bells-tall-1\.mp4"/.test(video), 'no address until the script gives one');
  for (const a of ['muted', 'loop', 'playsinline', 'hidden']) assert.match(video, new RegExp(`\\s${a}\\b`), a);
  assert.ok(!/autoplay/.test(video));
  assert.match(read('index.html'), /<button type="button" class="os-back" id="set-film-go" hidden>/);
  const home = source('components/home/HomeSetLive.astro');
  const start = part(home, 'function startFilm()', 'function playFilm()');
  assert.ok(start.includes('if (asked()) paused = true;'), 'reduced motion, data saver and a slow line keep the still');
  assert.ok(start.includes('if (!paused && inView) playFilm();'), 'nor is it fetched while it is off the screen, or played again once it was paused');
  assert.ok(start.includes('if (lost ||'), 'a file that is not to be had is not offered twice');
  // The screens the script calls a phone are the ones the stylesheet gives an upright plate.
  const phone = home.match(/const PHONE = '([^']+)'/)[1];
  assert.ok(source('styles/home.css').includes(`@media ${phone} {\n  .os-live .os-plate`));
});

test('games and work: no table of counts, and the first picture comes before the words of its row', { skip }, () => {
  for (const p of ['games/index.html', 'work/index.html']) {
    const html = read(p);
    assert.ok(!html.includes('class="sheet'), `${p} has a table`);
    assert.ok(!/No picture/.test(textOf(html)), `${p} says "No picture"`);
    assert.equal((textOf(html).match(/leaves? this site/gi) || []).length, 1, `${p}: says once that a link leaves the site`);
    const row = html.slice(html.indexOf('<li class="works-row '));
    assert.ok(row.indexOf('works-row__cover') < row.indexOf('works-row__text'));
    assert.match(row.match(/<img[^>]*>/)[0], /loading="eager"/);
  }
});

test('ESC-zine99: the art, then two prototypes to start with, then the table, then the call sheet', { skip }, () => {
  const html = read('esc-zine99/index.html');
  const order = ['esc-index', 'esc-start', 'esc-top__facts', 'esc-rows'].map((c) => html.search(new RegExp(`class="[^"]*\\b${c}\\b`)));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), order.join(' '));
  const strip = [...part(html, 'esc-index', '</figure>').matchAll(/class="esc-jump" href="#([^"]+)"/g)].map((m) => m[1]);
  const games = readJson(join(DATA, 'esc.json')).games;
  assert.deepEqual([...strip].sort(), games.map((g) => g.slug).sort(), 'every game once');
  for (const dark of ['stuffed-ones', 'behind-the-peephole']) assert.ok(strip.indexOf(dark) >= 8, `${dark} is not among the first`);
  assert.equal((html.match(/class="esc-pick__go"/g) || []).length, 2);
  assert.equal((textOf(html).match(/rough edges/g) || []).length, 1);
});

test('ESC-zine99: every prototype has its link, and the 1D puzzles are folded', { skip }, () => {
  const html = read('esc-zine99/index.html');
  const rows = part(html, 'class="esc-rows', 'class="esc-notes');
  const modes = readJson(join(DATA, 'esc.json')).games.flatMap((g) => (g.episodes ? g.episodes.flatMap((e) => e.modes) : g.modes ?? []));
  for (const m of modes) assert.ok(rows.includes(m.play), m.play);
  const folded = [...rows.matchAll(/<details class="esc-fold">([\s\S]*?)<\/details>/g)].map((m) => m[1]).join('');
  assert.equal((folded.match(/esc-tag--1d/g) || []).length, modes.filter((m) => m.layer === '1D').length);
  assert.equal((folded.match(/esc-tag--2d/g) || []).length, 0);
});

test('ESC-zine99: on a phone no picture stands twice in a row', { skip }, () => {
  const games = readJson(join(DATA, 'esc.json')).games;
  const twice = games.flatMap((g) => (g.episodes ?? []).filter((e) => e.art && e.art.tile.src === g.art?.tile.src));
  assert.ok(twice.length > 0);
  assert.equal((read('esc-zine99/index.html').match(/class="esc-ep__art esc-ep__art--same"/g) || []).length, twice.length);
  const css = source('styles/esc.css');
  assert.match(css.slice(css.indexOf('@media (max-width: 620px)')), /\.esc-ep__art--same \{ display: none; \}/);
});

test('credits: the studio speaks, not "the owner"', { skip }, () => {
  assert.ok(!/\bthe owner\b/i.test(textOf(read('credits/index.html'))));
});

test('the phone header: all five sections in one row, the numbers put away', { skip }, () => {
  const css = source('styles/parts.css');
  const narrow = css.slice(css.indexOf('@media (max-width: 620px) {\n  .slate__board'));
  assert.match(narrow, /\.doors ol \{ grid-template-columns: repeat\(5, auto\); \}/);
  const doors = part(read('index.html'), '<nav class="doors"', '</nav>');
  assert.equal((doors.match(/<a href=/g) || []).length, 5);
});
