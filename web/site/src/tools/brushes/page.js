// The brush page: the bench, the search with its filters, and the sheet of live cards.
// The page itself is pages/tools/brushes/search.astro. The engine is reached through surface.js only.
import indexUrl from '../../data/tools/brushes/index.json?url';
import { prepare, search, page, tally, split, splitLine, chipLabel, cardHtml } from './search.js';
import { loadManifest, hasBrush, loadBrush, createSurface, scheduler } from './surface.js';

// The engine's own list of brushes, once it is in the repository. Until then the stand-in reads the index.
const engineUrl = Object.values(import.meta.glob('../../data/tools/brushes/engine.json', { query: '?url', import: 'default', eager: true }))[0];

const $ = (id) => document.getElementById(id);
const less = window.matchMedia('(prefers-reduced-motion: reduce)');
const INK = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
const AT_ONCE = 6; // strokes that move at the same time

const sheet = $('b-sheet'), bench = $('bench'), status = $('b-status'), say = $('b-say');
const MEDIA = sheet.dataset.media;
const pictureOf = (id) => `${MEDIA}/${index.preview.folder}/${id}.webp`;
let index = null;
let manifest = null;
scheduler.setMaxActive(AT_ONCE);
const manifestReady = loadManifest(engineUrl ?? indexUrl);
// An address asked for while it is still a promise: a failure is told by whoever waits for it.
manifestReady.catch(() => {});

// ---- Pause strokes: one button, remembered for the visit ---------------------------------
const KEY = 'rosw-brush-strokes';
let kept = null;
try { kept = sessionStorage.getItem(KEY); } catch { /* storage is off */ }
let paused = kept ? kept === 'paused' : less.matches;
if (kept === 'paused') scheduler.pauseAll();
const pauseButton = $('b-pause');
function showPause() {
  pauseButton.querySelector('[data-word]').textContent = paused ? 'Play' : 'Pause';
  pauseButton.dataset.paused = String(paused);
}
function setPaused(on, keep = true) {
  paused = on;
  if (keep) try { sessionStorage.setItem(KEY, on ? 'paused' : 'playing'); } catch { /* storage is off */ }
  if (on) { stopBench(); for (const c of awake.values()) rest(c); scheduler.pauseAll(); }
  else { scheduler.resumeAll(); for (const c of awake.values()) rest(c); if (stage && !drawn) playBench(); }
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
const readSlider = () => slider.setAttribute('aria-valuetext', `${Math.round(Number(slider.value))}% drawn`);
function showPlay() { playButton.textContent = playing ? 'Pause' : 'Play'; }
function playBench() {
  if (!stage) return;
  if (drawn) { stage.clear(); drawn = false; }
  if (scheduler.paused) scheduler.resumeAll(); // the cards stay still: each one is paused by itself
  stage.play({ speed: speed() });
  playing = true;
  showPlay();
}
function stopBench() {
  if (stage) stage.pause();
  playing = false;
  readSlider();
  showPlay();
}
async function putOnBench(id, { byVisitor = false, name = '', set = '', pack = '' } = {}) {
  const ask = ++benchAsk;
  try {
    manifest ??= await manifestReady;
    const brush = await loadBrush(manifest, id, MEDIA);
    if (ask !== benchAsk) return;
    if (!stage) {
      stage = createSurface(benchCanvas, { ink: INK, dprCap: 2, tall: true });
      stage.on('progress', showSlider);
      stage.on('error', benchFailed);
      stage.setTool(bench.querySelector('input[name="b-tool"]:checked').value);
    }
    stage.pause();
    stage.setBrush(brush);
    drawn = false;
    bench.classList.remove('is-still');
    bench.classList.add('is-live');
    if (byVisitor) {
      $('bench-name').textContent = name;
      $('bench-from').textContent = `${set} / ${pack}`;
      say.textContent = `${name} is on the bench.`;
    }
    if (paused) { stage.seek(1); stopBench(); } else playBench();
  } catch {
    if (ask !== benchAsk) return;
    if (byVisitor) say.textContent = `${name} could not be loaded. The bench keeps its brush.`;
    if (!stage) benchFailed();
  }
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
  if (e.target.name === 'b-speed' && playing) stage.play({ speed: speed() });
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
const awake = new Map(); // card element -> { li, surface, held }
/** What a card does when nobody is touching it: the loop, or the finished stroke. */
function rest(c) {
  if (!c.surface) return;
  if (paused) { c.surface.pause(); c.surface.seek(1); } else c.surface.play({ speed: 1 });
}
async function rouse(li) {
  if (awake.has(li)) return;
  const c = { li, surface: null, held: false };
  awake.set(li, c);
  try {
    manifest ??= await manifestReady;
    if (!hasBrush(manifest, li.dataset.id)) return;
    const brush = await loadBrush(manifest, li.dataset.id, MEDIA);
    if (awake.get(li) !== c) return; // it left the screen while the brush was loading
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const frame = li.querySelector('.b-live');
    frame.append(canvas);
    c.surface = createSurface(canvas, { ink: INK, dprCap: 2, tall: false });
    c.surface.on('error', () => calmDown(li));
    c.surface.setBrush(brush);
    c.surface.seek(1); // whole first, so a card that waits for its turn is never blank
    frame.classList.add('is-live');
    rest(c);
  } catch { /* the stroke picture stays */ }
}
function calmDown(li) {
  const c = awake.get(li);
  awake.delete(li);
  if (!c?.surface) return;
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
    if (!c.held) { c.held = true; c.surface.pause(); }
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
const liveCards = () => live.querySelectorAll('.b-card');
live.addEventListener('click', (e) => {
  const li = e.target.closest('.b-put')?.closest('.b-card');
  if (!li || !index) return;
  const b = index.brushes.find((x) => x.i === li.dataset.id);
  const set = index.sets[b.s];
  putOnBench(b.i, { byVisitor: true, name: b.n, set: set.title, pack: index.packs[set.pack].name });
  bench.focus({ preventScroll: true });
  bench.scrollIntoView({ block: 'start', behavior: less.matches ? 'auto' : 'smooth' });
});

// ---- Search and filters ------------------------------------------------------------------
const form = $('b-form'), input = $('b-q'), chosen = $('b-chosen'), number = $('b-number');
const filterButton = $('b-filter-button'), rail = $('b-rail');
const chips = [...rail.querySelectorAll('.b-chip')];
const libraries = [...document.querySelectorAll('input[name="b-library"]')];
const state = { q: '', facets: new Set(), kind: '', page: 1 };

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
  filterButton.querySelector('[data-n]').textContent = state.facets.size ? `${state.facets.size} chosen` : 'none chosen';
}

/** Brings the top of the results under the search bar when it has gone above it. */
function toTop(smooth) {
  if (sheet.getBoundingClientRect().top < 0) sheet.scrollIntoView({ block: 'start', behavior: smooth && !less.matches ? 'smooth' : 'auto' });
}

function draw({ settle = true } = {}) {
  if (!index) return;
  const found = search(index, { q: state.q, facets: [...state.facets], kind: state.kind });
  const inEvery = state.kind ? search(index, { q: state.q, facets: [...state.facets] }) : found;
  const pg = page(found, state.page);
  state.page = pg.at;

  for (const li of liveCards()) { onScreen.unobserve(li); calmDown(li); }
  const html = { live: '', name: '' };
  pg.items.forEach((b, i) => {
    const shown = index.packs[index.sets[b.s].pack].shown;
    html[shown] += cardHtml(index, b, pg.first + i, b.p ? pictureOf(b.i) : '');
  });
  live.innerHTML = html.live;
  names.innerHTML = html.name;
  $('b-live-part').hidden = !html.live;
  $('b-names-part').hidden = !html.name;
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
  const each = { '': inEvery.length, ...n };
  for (const r of libraries) r.parentElement.querySelector('b').textContent = String(each[r.value]);
  const carry = tally(index, found);
  for (const c of chips) {
    const f = Number(c.dataset.f);
    c.setAttribute('aria-pressed', String(state.facets.has(f)));
    c.querySelector('b').textContent = String(carry[f]);
    c.classList.toggle('is-empty', !carry[f]);
  }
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
for (const r of libraries) r.addEventListener('change', () => { state.kind = r.value; change(); });
function clearAll() {
  clearTimeout(timer);
  state.q = input.value = '';
  state.kind = '';
  state.facets.clear();
  libraries[0].checked = true;
  change();
  input.focus({ preventScroll: true });
}
for (const b of document.querySelectorAll('[data-clear-all]')) b.addEventListener('click', clearAll);
chosen.addEventListener('click', (e) => {
  const b = e.target.closest('[data-off]');
  if (!b) return;
  const at = [...chosen.querySelectorAll('[data-off]')].indexOf(b);
  if (b.dataset.off === 'q') state.q = input.value = ''; else state.facets.delete(Number(b.dataset.off));
  change();
  const left = chosen.querySelectorAll('[data-off]');
  (left[Math.min(at, left.length - 1)] ?? input).focus({ preventScroll: true });
});
filterButton.addEventListener('click', () => {
  const open = filterButton.getAttribute('aria-expanded') !== 'true';
  filterButton.setAttribute('aria-expanded', String(open));
  rail.classList.toggle('is-open', open);
});
for (const nav of document.querySelectorAll('.b-pager')) nav.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.page += Number(b.dataset.go);
  draw();
  sheet.scrollIntoView({ block: 'start', behavior: less.matches ? 'auto' : 'smooth' });
});

// ---- Start -------------------------------------------------------------------------------
showPause();
putOnBench(bench.dataset.id);
fetch(indexUrl)
  .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
  .then((data) => {
    index = prepare(data);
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
  })
  .catch(() => { status.textContent = 'The search could not load its index. The first page of brushes is shown.'; wireCards(); });
