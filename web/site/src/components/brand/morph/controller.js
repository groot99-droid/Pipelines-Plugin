// Runs one morphing logo: when to change, which picture is next, and which driver draws it.
// It owns all timing. A driver only draws (see README.md for the contract).
import { LOGOS, SIZES, fit } from './logos.js';
import { rests, watch } from './signals.js';

const DRIVERS = import.meta.glob('./drivers/*.js');
const ease = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2);
const PAUSED = 'rosw-logo-paused'; // kept in sessionStorage, and only while the visitor has it paused
const words = (e) => String(e?.message || e);

export function mount(root) {
  if (root.__morph) return;
  const { dataset } = root;
  const box = root.querySelector('[data-box]');
  const base = box.querySelector('img');
  // The buttons that stop and restart it: its own, and any MorphPause made for it.
  const away = root.id ? [...document.querySelectorAll(`[data-morph-pause="${CSS.escape(root.id)}"]`)] : [];
  const pausers = [...root.querySelectorAll('[data-pause]'), ...away];
  const list = dataset.order.split(',').map((n) => LOGOS[n]);
  const count = list.length;
  const hold = Number(dataset.hold);
  const duration = Math.max(1, Number(dataset.duration));
  const density = Number(dataset.density) || Infinity;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');

  const images = [];         // loaded pictures, by place in the cycle
  const loading = {};        // pictures on their way, so that two askers get the same object
  let cur = null;            // the picture on show
  let move = null;           // the transition under way: { from, to, ms }
  let frozen = null;         // a held test frame: { from, to, t }
  let paused = recall();     // the visitor pressed pause
  let resting = rests(root); // told to hold still and to keep no driver
  let visible = false;
  let close = false;         // it has been near the window
  let started = false;
  let beat = null;           // when the last change was due, while the cycle runs undisturbed
  let ready = null;          // settles when a driver has drawn the current picture
  let inst = null;           // the driver instance in use
  let stage = null;          // the element it draws in
  let driver = null;
  let fallbackReason = null;
  let dead = false;          // nothing could draw: a still picture, no buttons
  let frames = 0;
  let job = 0;               // goes up whenever the clock is stopped, so older waits give up
  let ask = 0;               // goes up with each request (next, goto, freeze): the latest one wins
  let timer = 0;
  let raf = 0;

  const awake = () => visible && !document.hidden;

  /* ---------- Pictures ---------- */
  function get(i) {
    const logo = list[i];
    let size = fit(box.clientWidth * Math.min(devicePixelRatio, density));
    if (images[i]?.width >= size) return Promise.resolve(images[i]);
    // The page has already fetched one file of the first logo. Use that one if it is large enough.
    if (i === 0) size = SIZES.find((s) => s >= size && base.currentSrc === new URL(logo[s], location).href) ?? size;
    const id = `${i} ${size}`;
    return (loading[id] ??= load(i, logo.key, logo[size]).finally(() => { delete loading[id]; }));
  }

  async function load(i, key, src) {
    const el = new Image();
    el.alt = '';
    el.decoding = 'sync';
    el.src = src;
    await el.decode();
    return (images[i] = { key, index: i, el, width: el.naturalWidth, height: el.naturalHeight });
  }

  async function prepare(from, to) {
    const it = inst;
    try { await it?.prepare?.(from, to); } catch (e) { if (it === inst) fail(e); }
    await ready;
  }

  // The next picture that loads, decoded and prepared. A picture that will not load is passed over.
  async function upcoming() {
    for (let k = 1; k < count; k++) {
      let image;
      try { image = await get((cur.index + k) % count); } catch { continue; }
      await prepare(cur, image);
      return image;
    }
    return null;
  }

  /* ---------- Drawing ---------- */
  function draw() {
    try {
      const f = frozen || move;
      if (!f) inst.show(cur);
      else inst.setProgress(f.from, f.to, frozen ? f.t : ease(Math.min(1, f.ms / duration)));
      frames++;
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  function newStage() {
    const el = document.createElement('div');
    el.className = 'mlogo__stage';
    el.setAttribute('aria-hidden', 'true');
    box.append(el);
    return el;
  }

  // Puts the plain picture up in place of the driver in use, and lets that go.
  function plain() {
    if (move) cur = ease(Math.min(1, move.ms / duration)) < 0.5 ? move.from : move.to;
    move = frozen = null;
    const old = stage;
    const gone = inst;
    inst = driver = null;
    try { gone.destroy(); } catch { /* already broken */ }
    stage = newStage();
    stage.append(cur.el);
    old.remove();
  }

  async function use(name) {
    if (resting) return undefined;
    const mine = newStage();
    let made = null;
    let early = null;
    try {
      const load = DRIVERS[`./drivers/${name}.js`];
      if (!load) throw new Error('there is no such driver');
      const module = (await load()).default;
      if (!module.supported()) throw new Error('not supported by this browser');
      made = await module.create(mine, {
        width: box.clientWidth,
        height: box.clientHeight,
        dpr: devicePixelRatio,
        fail: (e) => { if (inst && inst === made) fail(e); else early ??= e || 'failed'; },
      });
      // Told to rest in the meantime: this driver is not wanted now.
      if (resting) { made.destroy(); mine.remove(); return undefined; }
      if (frozen) made.setProgress(frozen.from, frozen.to, frozen.t);
      else made.show(cur);
      if (early) throw early;
      frames++;
      inst = made;
      driver = name;
      stage?.remove();
      stage = mine;
      root.classList.add('is-live');
    } catch (e) {
      try { made?.destroy(); } catch { /* it is going anyway */ }
      mine.remove();
      if (name !== 'fade') {
        fallbackReason = `${name}: ${words(e)}`;
        return use('fade');
      }
      // Not even the crossfade works: leave a still picture and take the buttons away.
      giveUp([fallbackReason, `fade: ${words(e)}`].filter(Boolean).join('; '));
    }
  }

  function giveUp(reason) {
    dead = true;
    fallbackReason = reason;
    root.classList.remove('is-live');
  }

  // The driver in use broke. Put the plain picture up at once, then carry on with "fade".
  function fail(e) {
    stop();
    const name = driver;
    const held = frozen;
    fallbackReason = `${name}: ${words(e)}`;
    plain();
    frozen = held;
    if (name === 'fade') giveUp(fallbackReason);
    else ready = use('fade').then(run);
  }

  /* ---------- The clock ---------- */
  function stop() {
    job++;
    clearTimeout(timer);
    cancelAnimationFrame(raf);
  }

  function settle(image) {
    move = frozen = null;
    cur = image;
    return draw();
  }

  // Looks at the state and does what it calls for. Call it after every change.
  function run() {
    stop();
    label();
    if (frozen || paused || resting || !awake()) beat = null;
    if (!inst || frozen) return;
    if (move && motion.matches && !settle(move.to)) return;
    if (!awake()) return;
    if (move) animate();
    else if (!paused && !motion.matches && count > 1) cycle();
  }

  async function cycle() {
    const mine = job;
    // Counted from when the last change was due, not from when its last frame was drawn: so they keep time.
    const now = performance.now();
    const due = beat === null ? now + hold : Math.max(now, beat + duration + hold);
    const held = new Promise((done) => { timer = setTimeout(done, due - now); });
    const to = await upcoming();
    if (mine !== job) return;
    // Nothing would load (the line is down, say): look again after a while, not at once.
    if (!to) { clearTimeout(timer); timer = setTimeout(run, Math.max(15000, hold)); return; }
    await held;
    if (mine !== job) return;
    beat = performance.now() - due > 100 ? performance.now() : due;
    begin(to);
  }

  function begin(to) {
    move = { from: cur, to, ms: 0 };
    run();
  }

  function animate() {
    let last = null;
    const step = (now) => {
      // If the page was busy, the change goes on from where it stood and does not jump.
      if (last !== null) move.ms += Math.min(now - last, 64);
      last = now;
      if (move.ms < duration) {
        if (draw()) raf = requestAnimationFrame(step);
      } else if (settle(move.to)) run();
    };
    raf = requestAnimationFrame(step);
  }

  /* ---------- Requests ---------- */
  const wanted = () => (fallbackReason ? 'fade' : dataset.driver);

  // Starts when it may. A logo that was paused on an earlier page fetches nothing until it is asked to play.
  function go() {
    if (close && !resting && !paused && !started) start();
    else run();
  }

  // The signal to rest came, or went (signals.js).
  function heed() {
    if (rests(root) === resting) return;
    resting = !resting;
    if (resting) {
      stop();
      if (inst) plain();
      label();
    } else if (started) {
      ready = ready.then(() => (inst || dead ? undefined : use(wanted()))).then(run);
    } else go();
  }

  function start() {
    if (!started) {
      started = true;
      ready = get(0)
        .then((image) => { cur = image; return use(wanted()); })
        .catch((e) => giveUp(words(e)))
        .then(run);
    }
    return ready;
  }

  async function next() {
    const mine = ++ask;
    beat = null;
    await start();
    if (!inst || mine !== ask) return;
    if (move || frozen) { if (!settle(move ? move.to : cur)) return; run(); }
    const to = await upcoming();
    if (!inst || !to || mine !== ask || move) return;
    if (motion.matches || !awake()) { if (settle(to)) run(); } else begin(to);
  }

  const place = (i) => ((i % count) + count) % count;

  async function goto(i) {
    const mine = ++ask;
    beat = null;
    await start();
    const image = await get(place(i));
    if (inst && mine === ask && settle(image)) run();
  }

  async function freeze(from, to, t) {
    const mine = ++ask;
    await start();
    const [a, b] = await Promise.all([get(place(from)), get(place(to))]);
    await prepare(a, b);
    if (!inst || mine !== ask) return;
    move = null;
    frozen = { from: a, to: b, t };
    run();
    if (!draw()) await ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }

  function pause() { paused = true; keep(); run(); }

  function play() {
    paused = false;
    keep();
    ask++;
    if (frozen && inst && !settle(cur)) return;
    go();
  }

  // The visitor's choice, for the visit. A browser may refuse to store anything: then it holds for this page.
  function recall() {
    try { return 'remember' in dataset && sessionStorage.getItem(PAUSED) === 'yes'; } catch { return false; }
  }
  function keep() {
    if (!('remember' in dataset)) return;
    try {
      if (paused) sessionStorage.setItem(PAUSED, 'yes');
      else sessionStorage.removeItem(PAUSED);
    } catch { /* see above */ }
  }

  function label() {
    // Nothing to pause: at rest, broken, one picture only, or not drawing yet.
    const nothing = resting || dead || count < 2 || !(inst || paused);
    for (const button of away) button.hidden = nothing;
    root.dataset.resting = resting;
    if (root.dataset.paused === String(paused)) return;
    root.dataset.paused = paused;
    for (const button of pausers) {
      button.dataset.paused = paused;
      button.querySelector('[data-word]').textContent = paused ? 'Play' : 'Pause';
    }
  }

  Object.defineProperty(root, '__morph', {
    value: {
      get state() {
        if (resting) return 'resting';
        if (!started) return paused ? 'paused' : 'idle';
        if (!inst) return dead ? 'still' : 'loading';
        if (frozen) return 'frozen';
        if (!awake()) return 'suspended';
        if (move) return 'transition';
        if (motion.matches) return 'still';
        return paused ? 'paused' : 'hold';
      },
      get index() { return cur ? cur.index : 0; },
      get driver() { return driver; },
      get fallbackReason() { return fallbackReason; },
      get frames() { return frames; },
      pause, play, next, goto, freeze,
    },
  });

  for (const button of pausers) button.addEventListener('click', () => (paused ? play() : pause()));
  root.querySelector('[data-next]')?.addEventListener('click', next);
  document.addEventListener('visibilitychange', run);
  motion.addEventListener('change', run);
  watch(root, heed);
  // "Back" can bring a page back just as it was left, and the choice may have changed on another page since.
  addEventListener('pageshow', (e) => {
    if (e.persisted && 'remember' in dataset) { paused = recall(); go(); }
  });

  // Near the window: fetch the driver and get ready. In the window: run.
  const near = new IntersectionObserver((seen) => {
    if (seen.some((s) => s.isIntersecting)) { near.disconnect(); close = true; go(); }
  }, { rootMargin: '200px' });
  near.observe(box);
  new IntersectionObserver((seen) => {
    visible = seen.at(-1).isIntersecting;
    run();
  }).observe(box);
  new ResizeObserver(() => {
    if (!inst?.resize) return;
    try { inst.resize(box.clientWidth, box.clientHeight, devicePixelRatio); } catch (e) { fail(e); return; }
    draw();
  }).observe(box);
}
