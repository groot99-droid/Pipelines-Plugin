// Runs one morphing logo: when to change, which picture is next, and which driver draws it.
// It owns all timing. A driver only draws (see README.md for the contract).
import { LOGOS } from './logos.js';

const DRIVERS = import.meta.glob('./drivers/*.js');
const ease = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2);
const words = (e) => String(e?.message || e);

export function mount(root) {
  if (root.__morph) return;
  const { dataset } = root;
  const box = root.querySelector('[data-box]');
  const base = box.querySelector('img');
  const pauseButton = root.querySelector('[data-pause]');
  const list = dataset.order.split(',').map((n) => LOGOS[n - 1]);
  const count = list.length;
  const hold = Number(dataset.hold);
  const duration = Math.max(1, Number(dataset.duration));
  const motion = matchMedia('(prefers-reduced-motion: reduce)');

  const images = [];         // loaded pictures, by place in the cycle
  const loading = {};        // pictures on their way, so that two askers get the same object
  let cur = null;            // the picture on show
  let move = null;           // the transition under way: { from, to, ms }
  let frozen = null;         // a held test frame: { from, to, t }
  let paused = false;        // the visitor pressed pause
  let visible = false;
  let started = false;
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
    let size = box.clientWidth * devicePixelRatio > 600 ? 1200 : 600;
    if (images[i]?.width >= size) return Promise.resolve(images[i]);
    // The page has already fetched one file of the first logo. Use that one if it is large enough.
    if (i === 0 && size === 600 && base.currentSrc === new URL(logo[1200], location).href) size = 1200;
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

  async function use(name) {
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
    if (move) cur = ease(Math.min(1, move.ms / duration)) < 0.5 ? move.from : move.to;
    move = null;
    const broken = inst;
    const name = driver;
    inst = null;
    fallbackReason = `${name}: ${words(e)}`;
    const old = stage;
    try { broken.destroy(); } catch { /* already broken */ }
    stage = newStage();
    stage.append(cur.el);
    old.remove();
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
    if (!inst || frozen) return;
    if (move && motion.matches && !settle(move.to)) return;
    if (!awake()) return;
    if (move) animate();
    else if (!paused && !motion.matches && count > 1) cycle();
  }

  async function cycle() {
    const mine = job;
    const held = new Promise((done) => { timer = setTimeout(done, hold); });
    const to = await upcoming();
    if (mine !== job) return;
    // Nothing would load (the line is down, say): look again after a while, not at once.
    if (!to) { clearTimeout(timer); timer = setTimeout(run, Math.max(15000, hold)); return; }
    await held;
    if (mine === job) begin(to);
  }

  function begin(to) {
    move = { from: cur, to, ms: 0 };
    run();
  }

  function animate() {
    let last = null;
    const step = (now) => {
      if (last !== null) move.ms += now - last;
      last = now;
      if (move.ms < duration) {
        if (draw()) raf = requestAnimationFrame(step);
      } else if (settle(move.to)) run();
    };
    raf = requestAnimationFrame(step);
  }

  /* ---------- Requests ---------- */
  function start() {
    if (!started) {
      started = true;
      ready = get(0)
        .then((image) => { cur = image; return use(dataset.driver); })
        .catch((e) => giveUp(words(e)))
        .then(run);
    }
    return ready;
  }

  async function next() {
    const mine = ++ask;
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

  function pause() { paused = true; run(); }

  function play() {
    paused = false;
    ask++;
    if (frozen && inst && !settle(cur)) return;
    run();
  }

  function label() {
    const word = paused ? 'Play' : 'Pause';
    if (root.dataset.paused === String(paused)) return;
    root.dataset.paused = paused;
    pauseButton.querySelector('[data-word]').textContent = word;
  }

  Object.defineProperty(root, '__morph', {
    value: {
      get state() {
        if (!started) return 'idle';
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

  pauseButton.addEventListener('click', () => (paused ? play() : pause()));
  root.querySelector('[data-next]').addEventListener('click', next);
  document.addEventListener('visibilitychange', run);
  motion.addEventListener('change', run);

  // Near the window: fetch the driver and get ready. In the window: run.
  const near = new IntersectionObserver((seen) => {
    if (seen.some((s) => s.isIntersecting)) { near.disconnect(); start(); }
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
