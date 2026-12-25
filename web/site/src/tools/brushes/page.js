// The brush page: the bench, the search with its filters, and the sheet of live cards.
// The page itself is pages/tools/brushes/search.astro. The engine is reached through surface.js only, and late.
import indexUrl from '../../data/tools/brushes/index.json?url';
import { PER_PAGE, PER_PAGE_PHONE, markMade, markStill, prepare, search, page, chipCounts, split, splitLine, chipLabel, cardHtml, cardsHead, fromLine } from './search.js';
import { openEngine } from './surface.js';

const $ = (id) => document.getElementById(id);
const less = window.matchMedia('(prefers-reduced-motion: reduce)');
const phone = window.matchMedia('(max-width: 520px)'); // the same width as in tools.css, where a page is cut to 12 cards
const perPage = () => (phone.matches ? PER_PAGE_PHONE : PER_PAGE);
const INK = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
// When a card starts, in twelfths of one loop. Neighbours, beside and below, are far apart, so a row is never blank at once.
const LOOP = 6300;
const waitOf = (li) => LOOP * (([...li.parentElement.children].indexOf(li) * 5) % 12) / 12;

const sheet = $('b-sheet'), bench = $('bench'), status = $('b-status'), say = $('b-say');
const MEDIA = sheet.dataset.media;
const pictureOf = (id) => `${MEDIA}/${index.preview.folder}/${id}.webp`;
let index = null;

// ---- Pause strokes: one button, remembered for the visit ---------------------------------
const KEY = 'rosw-brush-strokes';
let kept = null;
try { kept = sessionStorage.getItem(KEY); } catch { /* storage is off */ }
let paused = kept ? kept === 'paused' : less.matches;
const pauseButton = $('b-pause');
function showPause() {
  pauseButton.querySelector('[data-word]').textContent = paused ? 'Play' : 'Pause';
  pauseButton.dataset.paused = String(paused);
}
function setPaused(on, keep = true) {
  paused = on;
  if (keep) try { sessionStorage.setItem(KEY, on ? 'paused' : 'playing'); } catch { /* storage is off */ }
  // Every surface is stopped by itself, and the engine's frame loop ends when none is left. So Play on the bench
  // still works while the sheet stands still.
  for (const c of awake.values()) start(c);
  if (on) stopBench(); else if (stage && !drawn) playBench();
  showPause();
}
pauseButton.addEventListener('click', () => setPaused(!paused));
less.addEventListener('change', () => { if (less.matches) setPaused(true, false); });

// ---- The bench ---------------------------------------------------------------------------
const benchCanvas = $('bench-canvas'), slider = $('bench-t'), playButton = $('bench-play');
let stage = null;      // the bench's surface
let playing = false;
let drawn = false;     // the visitor has drawn, so the demo stroke is no longer alone
let benchAsk = 0;
const speed = () => Number(bench.querySelector('input[name="b-speed"]:checked').value);

function showSlider(t) {
  const v = String(Math.round(t * 200) / 2);
  if (slider.value !== v) slider.value = v;
}
slider.addEventListener('focus', () => readSlider());
const readSlider = () => slider.setAttribute('aria-valuetext', `${Math.round(Number(slider.value))}% drawn`);
function showPlay() { playButton.textContent = playing ? 'Pause' : 'Play'; }
function playBench() {
  if (!stage) return;
  if (drawn) { stage.clear(); drawn = false; }
  // force: under reduced motion the page starts paused, so whoever gets here has pressed a play button.
  stage.play({ speed: speed(), force: true });
  playing = true;
  showPlay();
}
function stopBench() {
  if (stage) stage.pause();
  playing = false;
  readSlider();
  showPlay();
}
async function putOnBench(id, { byVisitor = false, name = '', from = '' } = {}) {
  const ask = ++benchAsk;
  try {
    const engine = await openEngine();
    const brush = await engine.brush(id, MEDIA);
    if (ask !== benchAsk) return;
    if (!stage) {
      stage = engine.createSurface(benchCanvas, { ink: INK, dprCap: 2 });
      stage.on('progress', showSlider);
      stage.on('error', benchFailed);
      stage.setTool(bench.querySelector('input[name="b-tool"]:checked').value);
    }
    stage.pause();
    stage.setBrush(brush);
    drawn = false;
    bench.classList.remove('is-still');
    $('bench-fail').hidden = true;
    bench.classList.add('is-live');
    showStandin(brush.standin);
    if (byVisitor) {
      $('bench-name').textContent = name;
      $('bench-from').textContent = from;
      say.textContent = `${name} is on the bench.`;
    }
    if (paused) { stage.seek(1); stopBench(); } else playBench();
  } catch {
    if (ask !== benchAsk) return;
    if (byVisitor) say.textContent = `${name} could not be loaded. The bench keeps its brush.`;
    if (!stage) benchFailed();
  }
}
/** Some brushes use an image that ships inside Procreate or in a seller's pack. It is not published, and the bench says so. */
function showStandin(parts) {
  const line = $('bench-standin');
  line.hidden = !parts.length;
  line.textContent = `The ${parts.join(' and the ')} of this brush ${parts.length > 1 ? 'are' : 'is'} not the studio's to publish, so a made one stands in here.`;
}
function benchFailed() {
  bench.classList.remove('is-live');
  bench.classList.add('is-still');
  $('bench-fail').hidden = false;
}
playButton.addEventListener('click', () => (playing ? stopBench() : playBench()));
slider.addEventListener('input', () => {
  if (!stage) return;
  stopBench();
  if (drawn) { stage.clear(); drawn = false; }
  stage.seek(Number(slider.value) / 100);
  readSlider();
});
bench.addEventListener('change', (e) => {
  if (!stage) return;
  if (e.target.name === 'b-speed' && playing) stage.play({ speed: speed(), force: true });
  if (e.target.name === 'b-tool') stage.setTool(e.target.value);
});
$('bench-clear').addEventListener('click', () => {
  if (!stage) return;
  stopBench();
  stage.clear();
  drawn = true;
  slider.value = '0';
  readSlider();
});
// The visitor's own strokes. The demo stops where it is, so its stroke can be drawn over or erased.
let pen = null;
benchCanvas.addEventListener('pointerdown', (e) => {
  if (!stage || pen !== null || e.button > 0) return;
  pen = e.pointerId;
  stopBench();
  drawn = true;
  benchCanvas.setPointerCapture(pen);
  stage.pointerDown(e);
});
benchCanvas.addEventListener('pointermove', (e) => { if (e.pointerId === pen) stage.pointerMove(e); });
for (const end of ['pointerup', 'pointercancel']) benchCanvas.addEventListener(end, (e) => { if (e.pointerId === pen) { pen = null; stage.pointerUp(e); } });

// ---- Live cards: a surface while the card is on screen, its picture otherwise ------------
const awake = new Map(); // card element -> { li, surface, held, wait }
/** What a card does when nobody is touching it: the loop, or the finished stroke. */
function rest(c) {
  if (!c.surface) return;
  clearTimeout(c.wait);
  if (paused) c.surface.seek(1); else c.surface.play({ speed: 1, force: true });
}
/** Sets a card going in its turn. Until then it shows the whole stroke. */
function start(c) {
  if (!c.surface) return;
  clearTimeout(c.wait);
  c.surface.seek(1);
  if (!paused) c.wait = setTimeout(() => { if (!c.held) rest(c); }, waitOf(c.li));
}
async function rouse(li) {
  if (awake.has(li)) return;
  const c = { li, surface: null, held: false, wait: 0 };
  awake.set(li, c);
  try {
    const engine = await openEngine();
    if (awake.get(li) !== c || !engine.has(li.dataset.id)) return;
    const brush = await engine.brush(li.dataset.id, MEDIA);
    if (awake.get(li) !== c) return; // it left the screen while the brush was loading
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const frame = li.querySelector('.b-live');
    frame.append(canvas);
    c.surface = engine.createSurface(canvas, { ink: INK, dprCap: 2 });
    c.surface.on('error', () => calmDown(li));
    c.surface.setBrush(brush);
    frame.classList.add('is-live');
    start(c);
  } catch { /* the stroke picture stays */ }
}
function calmDown(li) {
  const c = awake.get(li);
  awake.delete(li);
  if (!c?.surface) return;
  clearTimeout(c.wait);
  c.surface.destroy();
  c.surface = null;
  const frame = li.querySelector('.b-live');
  frame.classList.remove('is-live');
  frame.querySelector('canvas')?.remove();
}
const onScreen = new IntersectionObserver((seen) => {
  for (const s of seen) if (s.isIntersecting) rouse(s.target); else calmDown(s.target);
}, { rootMargin: '60px 0px' });

/** Scrub: across the card is along the stroke. A finger must go sideways first, so a page scroll stays a scroll. */
function scrub(li) {
  const frame = li.querySelector('.b-live');
  let from = null;
  const to = (e) => {
    const c = awake.get(li);
    if (!c?.surface) return;
    c.held = true;
    const box = frame.getBoundingClientRect();
    c.surface.seek((e.clientX - box.left) / box.width);
  };
  const letGo = () => { from = null; const c = awake.get(li); if (c?.held) { c.held = false; rest(c); } };
  frame.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') from = e.clientX; });
  frame.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') to(e);
    else if (from !== null && (awake.get(li)?.held || Math.abs(e.clientX - from) > 6)) to(e);
  });
  frame.addEventListener('pointerleave', letGo);
  frame.addEventListener('pointercancel', letGo);
  frame.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') letGo(); });
}

const live = $('b-live'), names = $('b-names');
const liveCards = () => live.querySelectorAll('.b-card:not(.is-picture)');
live.addEventListener('click', (e) => {
  const li = e.target.closest('.b-put')?.closest('.b-card');
  if (!li) return;
  // Read off the card, so it works without the index too.
  const text = (part) => li.querySelector(part).textContent;
  let from = text('.b-card__meta strong');
  if (index) { const set = index.sets[index.brushes.find((x) => x.i === li.dataset.id).s]; from = fromLine(set, index.packs[set.pack]).join(' / '); }
  putOnBench(li.dataset.id, { byVisitor: true, name: text('.b-card__name'), from });
  cameFrom = li.dataset.id;
  $('bench-back').hidden = false;
  bench.focus({ preventScroll: true });
  bench.scrollIntoView({ block: 'start', behavior: less.matches ? 'auto' : 'smooth' });
});

// The way back: to the card the brush came from, or to the top of the sheet when that card is gone.
let cameFrom = '';
$('bench-back').addEventListener('click', () => {
  const li = [...liveCards()].find((x) => x.dataset.id === cameFrom);
  const behavior = less.matches ? 'auto' : 'smooth';
  if (li) {
    li.querySelector('.b-put').focus({ preventScroll: true });
    li.scrollIntoView({ block: 'center', behavior });
  } else {
    input.focus({ preventScroll: true });
    sheet.scrollIntoView({ block: 'start', behavior });
  }
});

// ---- Search and filters ------------------------------------------------------------------
const form = $('b-form'), input = $('b-q'), chosen = $('b-chosen'), number = $('b-number');
const filterButton = $('b-filter-button'), rail = $('b-rail');
const chips = [...rail.querySelectorAll('.b-chip')];
const starts = [...document.querySelectorAll('.b-chip[data-start]')];
const packPick = $('b-pack');
const libraries = [...document.querySelectorAll('input[name="b-library"]')];
const state = { q: '', facets: new Set(), kind: '', pack: null, page: 1 };
const KINDS = { own: 'Own brushes', procreate: 'Procreate bundle', seller: 'Seller packs' };

let ticking = 0;
/** The count runs to its new number in a few steps. */
function count(to) {
  cancelAnimationFrame(ticking);
  const from = Number(number.textContent) || 0;
  if (less.matches || from === to) { number.textContent = String(to); return; }
  const began = performance.now();
  (function step(now) {
    const p = Math.min(1, Math.max(0, now - began) / 320);
    number.textContent = String(Math.round(from + (to - from) * (1 - (1 - p) ** 3)));
    if (p < 1) ticking = requestAnimationFrame(step);
  })(began);
}

function showChosen() {
  const parts = [];
  if (state.q.trim()) parts.push(['q', `Words: ${state.q.trim()}`]);
  if (state.kind) parts.push(['kind', `Library: ${KINDS[state.kind]}`]);
  if (state.pack !== null) parts.push(['pack', `Pack: ${index.packs[state.pack].name}`]);
  for (const f of state.facets) parts.push([String(f), `${index.facets[f].group}: ${chipLabel(index.facets[f])}`]);
  chosen.hidden = !parts.length;
  chosen.querySelector('ul').replaceChildren(...parts.map(([key, text]) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'b-chip'; b.dataset.off = key;
    b.innerHTML = '<span class="vh">Take away </span><span></span><i aria-hidden="true">&times;</i>';
    b.children[1].textContent = text;
    li.append(b);
    return li;
  }));
  const n = parts.length - (state.q.trim() ? 1 : 0);
  const badge = filterButton.querySelector('[data-n]');
  badge.hidden = !n;
  badge.innerHTML = `${n}<span class="vh"> chosen</span>`;
  $('b-in').textContent = state.kind ? `in ${KINDS[state.kind]}` : 'found';
}

/** Brings the top of the results under the search bar when it has gone above it. */
function toTop(smooth) {
  if (sheet.getBoundingClientRect().top < 0) sheet.scrollIntoView({ block: 'start', behavior: smooth && !less.matches ? 'smooth' : 'auto' });
}

function draw({ settle = true } = {}) {
  if (!index) return;
  const asked = { q: state.q, facets: [...state.facets], kind: state.kind, pack: state.pack };
  const found = search(index, asked);
  const inEvery = state.kind ? search(index, { ...asked, kind: '' }) : found;
  const pg = page(found, state.page, perPage());
  state.page = pg.at;

  for (const li of liveCards()) { onScreen.unobserve(li); calmDown(li); }
  const html = { live: '', name: '' };
  const named = new Set(), cards = [];
  pg.items.forEach((b, i) => {
    const { shown, kind } = index.packs[index.sets[b.s].pack];
    if (shown === 'name') named.add(kind); else cards.push(b);
    html[shown] += cardHtml(index, b, pg.first + i, b.p ? pictureOf(b.i) : '');
  });
  live.innerHTML = html.live;
  names.innerHTML = html.name;
  $('b-live-part').hidden = !html.live;
  const [title, hint] = cardsHead(cards);
  $('b-live-part').querySelector('[data-title]').textContent = title;
  $('b-live-part').querySelector('[data-hint]').textContent = hint;
  $('b-names-part').hidden = !html.name;
  for (const p of document.querySelectorAll('[data-why]')) p.hidden = !named.has(p.dataset.why);
  if (settle && !less.matches) [...live.children, ...names.children].forEach((li, i) => { li.classList.add('b-settle'); li.style.setProperty('--i', String(Math.min(i, 14))); });
  wireCards();

  $('b-none').hidden = found.length > 0;
  for (const nav of document.querySelectorAll('.b-pager')) {
    nav.hidden = pg.pages < 2;
    nav.querySelector('[data-page]').textContent = `Page ${pg.at} of ${pg.pages}`;
    const ends = { '-1': pg.at <= 1, 1: pg.at >= pg.pages };
    for (const b of nav.querySelectorAll('button')) {
      // The button in use goes grey at the last page: the focus moves to the other one, not to nowhere.
      if (ends[b.dataset.go] && document.activeElement === b) nav.querySelector(`button:not([data-go="${b.dataset.go}"])`).focus({ preventScroll: true });
    }
    for (const b of nav.querySelectorAll('button')) b.disabled = ends[b.dataset.go];
  }
  count(found.length);
  const line = splitLine(split(index, found));
  status.textContent = found.length ? `${found.length} ${found.length === 1 ? 'brush' : 'brushes'}: ${line}.` : 'No brush matches.';

  const n = split(index, inEvery);
  const each = { '': inEvery.length, own: n.own, procreate: n.procreate, seller: n.seller };
  for (const r of libraries) r.parentElement.querySelector('b').textContent = String(each[r.value]);
  const carry = chipCounts(index, asked, found);
  for (const c of chips) {
    const f = Number(c.dataset.f);
    c.setAttribute('aria-pressed', String(state.facets.has(f)));
    c.querySelector('b').textContent = String(carry[f]);
    c.classList.toggle('is-empty', !carry[f]);
  }
  for (const b of starts) b.setAttribute('aria-pressed', String(state.q.trim().toLowerCase() === b.dataset.start.toLowerCase()));
  const packKind = state.pack === null ? state.kind : index.packs[state.pack].kind;
  packPick.value = packKind === 'procreate' ? 'procreate' : String(state.pack ?? '');
  $('b-show').textContent = found.length === 1 ? 'Show 1 brush' : `Show ${found.length} brushes`;
  showChosen();
}
function wireCards() {
  for (const li of liveCards()) { scrub(li); onScreen.observe(li); }
}
function change() { state.page = 1; draw(); toTop(false); }

let timer = 0;
const readWords = () => { clearTimeout(timer); if (state.q !== input.value) { state.q = input.value; change(); } };
input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(readWords, 140); });
form.addEventListener('submit', (e) => { e.preventDefault(); readWords(); });
rail.addEventListener('click', (e) => {
  const c = e.target.closest('.b-chip');
  if (!c || !index) return;
  const f = Number(c.dataset.f);
  if (!state.facets.delete(f)) state.facets.add(f);
  change();
});
for (const r of libraries) r.addEventListener('change', () => { state.kind = r.value; state.pack = null; change(); });
/** Sets a new search: these words, this library or this pack, and nothing that was chosen before. */
function begin({ q = '', kind = '', pack = null } = {}) {
  clearTimeout(timer);
  state.q = input.value = q;
  state.kind = kind;
  state.pack = pack;
  state.facets.clear();
  libraries.find((r) => r.value === kind).checked = true;
  openFilters(false);
  change();
}
for (const b of starts) b.addEventListener('click', () => { if (index) begin({ q: b.getAttribute('aria-pressed') === 'true' ? '' : b.dataset.start }); });
packPick.addEventListener('change', () => {
  if (!index) return;
  const v = packPick.value;
  begin(v === 'procreate' ? { kind: v } : { pack: v === '' ? null : Number(v) });
});
phone.addEventListener('change', () => {
  // The same brush stays at the top of the page.
  state.page = Math.floor(((state.page - 1) * (phone.matches ? PER_PAGE : PER_PAGE_PHONE)) / perPage()) + 1;
  draw({ settle: false });
});
function clearAll() {
  begin();
  input.focus({ preventScroll: true });
}
for (const b of document.querySelectorAll('[data-clear-all]')) b.addEventListener('click', clearAll);
chosen.addEventListener('click', (e) => {
  const b = e.target.closest('[data-off]');
  if (!b) return;
  const at = [...chosen.querySelectorAll('[data-off]')].indexOf(b);
  const off = b.dataset.off;
  if (off === 'q') state.q = input.value = '';
  else if (off === 'kind') { state.kind = ''; libraries[0].checked = true; }
  else if (off === 'pack') state.pack = null;
  else state.facets.delete(Number(off));
  change();
  const left = chosen.querySelectorAll('[data-off]');
  (left[Math.min(at, left.length - 1)] ?? input).focus({ preventScroll: true });
});
// On a narrow screen the filters open under the search bar, over the sheet, and scroll by themselves.
function openFilters(open) {
  filterButton.setAttribute('aria-expanded', String(open));
  rail.classList.toggle('is-open', open);
  if (open && form.getBoundingClientRect().top > 0) $('find').scrollIntoView({ block: 'start', behavior: 'auto' });
}
filterButton.addEventListener('click', () => openFilters(filterButton.getAttribute('aria-expanded') !== 'true'));
$('b-show').addEventListener('click', () => {
  openFilters(false);
  sheet.scrollIntoView({ block: 'start', behavior: 'auto' });
  filterButton.focus({ preventScroll: true });
});
rail.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !rail.classList.contains('is-open')) return;
  openFilters(false);
  filterButton.focus({ preventScroll: true });
});
/** The pack names in the table at the end of the page each show their pack. */
function wirePacks() {
  for (const th of document.querySelectorAll('th[data-pack]')) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'b-pack t-link';
    b.innerHTML = '<span class="vh">Show the brushes of </span>';
    b.append(th.textContent);
    b.addEventListener('click', () => {
      begin({ pack: Number(th.dataset.pack) });
      sheet.scrollIntoView({ block: 'start', behavior: less.matches ? 'auto' : 'smooth' });
    });
    th.replaceChildren(b);
  }
}
for (const nav of document.querySelectorAll('.b-pager')) nav.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.page += Number(b.dataset.go);
  draw();
  sheet.scrollIntoView({ block: 'start', behavior: less.matches ? 'auto' : 'smooth' });
});

// ---- Start -------------------------------------------------------------------------------
showPause();
// The bench asks for the engine when it comes near the screen, not before.
const benchNear = new IntersectionObserver((seen) => {
  if (!seen.some((s) => s.isIntersecting)) return;
  benchNear.disconnect();
  if (!benchAsk) putOnBench(bench.dataset.id);
}, { rootMargin: '200px 0px' });
benchNear.observe(bench);
fetch(indexUrl)
  .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
  .then((data) => {
    index = prepare(markMade(markStill(data, sheet.dataset.still.split(' ')), sheet.dataset.made));
    if (!benchCanvas.previousElementSibling?.matches('img')) {
      // A local build has no picture in its HTML; the bench falls back on this one if the engine fails.
      const img = new Image(index.preview.width, index.preview.height);
      img.alt = `Stroke of ${$('bench-name').textContent}`;
      img.src = pictureOf(bench.dataset.id);
      benchCanvas.before(img);
    }
    // A link may carry a search: /tools/brushes/search/?q=charcoal
    const q = new URLSearchParams(location.search).get('q');
    if (q) state.q = input.value = q.slice(0, 80);
    else if (input.value) state.q = input.value; // the browser kept it from an earlier look
    libraries.find((r) => r.value === state.kind).checked = true;
    draw({ settle: false });
    wirePacks();
  })
  .catch(() => { status.textContent = 'The search could not load its index. The first page of brushes is shown.'; wireCards(); });
