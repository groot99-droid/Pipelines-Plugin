// The live set, as the shell uses it.
//
//   import { mount } from '../three/index.js';
//   const set = mount(element, { setUrl, sidecarUrl, stops });
//   set.on('stop', ({ id, label, index, count }) => { ... });
//   set.goTo('door-north');
//   set.dispose();
//
// The element already shows a still image. mount() puts a canvas over it, loads
// the set, draws one frame and only then fades the canvas in. If anything fails,
// the canvas never appears and the still stays. The same happens when the browser
// has no graphics card to draw with (checked before the set is downloaded), or
// when the first second of frames is too slow: the canvas fades out again.
//
// The camera rides a rail (see rail.js): arrow keys or the number keys step
// between stops while the element has focus. With "reduce motion" set, a move
// becomes a cut.
import * as THREE from 'three';
import { createRenderer, loadSet, rendererName } from './loadSet.js';
import { createRail, stopsFromSidecar } from './rail.js';
import { createMeter } from './meter.js';
import { quiet } from '../components/brand/morph/signals.js';

export { stopsFromSidecar } from './rail.js';
export { toThree, fromThree } from './loadSet.js';

/**
 * @param {HTMLElement} element
 * @param {object} options
 * @param {string} options.setUrl
 * @param {string} options.sidecarUrl
 * @param {Array<object>} [options.stops]      a route (see rail.js); default: the sidecar's camera positions
 * @param {boolean} [options.loop]           the route closes on itself: travel takes the shorter way round
 * @param {Array<[string, string]>} [options.links]  the route is a map: a move takes the shortest way along these links
 * @param {[number, number]} [options.seconds] the shortest and longest a move may take
 * @param {'cubic' | 'gentle'} [options.ease]
 * @param {boolean} [options.level]          with links: turn by heading and tilt only, so the horizon never rolls
 * @param {string | number} [options.start]    the first stop, by id or order
 * @param {boolean} [options.reducedMotion]    default: the visitor's own setting
 * @param {boolean} [options.continuous]       draw every frame, even when nothing moves (for measuring)
 * @param {boolean} [options.syncDraw]         wait for the graphics card after each frame, so the draw time is the
 *                                         whole cost of the frame (for measuring; it slows the page)
 * @param {boolean | 'speed'} [options.fallback]  false: never give up. 'speed': only the speed test. By default the set gives way to the still when
 *                                         the browser draws without a graphics card, or the first second runs
 *                                         slower than about 20 frames a second
 * @param {boolean} [options.label]            false: do not add the stop label element
 * @param {boolean} [options.flicker]          false: flames and lightning hold still
 * @param {EventTarget} [options.keyTarget]    what listens for keys; default: the element
 * @param {number} [options.fov]
 * @param {number} [options.coverAspect]   width over height of the still image. Given, a wider element crops top and
 *                                         bottom as CSS "object-fit: cover" does, so the first frame lands on the still
 * @param {number} [options.maxPixelRatio]
 * @param {number} [options.anisotropy]      see loadSet; default 1
 */
export function mount(element, options) {
  const listeners = new Map();
  const on = (name, fn) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    return () => listeners.get(name)?.delete(fn);
  };
  const emit = (name, detail) => { for (const fn of listeners.get(name) || []) { try { fn(detail); } catch (err) { console.error(err); } } };

  const motionQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const reduced = () => (options.reducedMotion ?? motionQuery?.matches ?? false);

  if (getComputedStyle(element).position === 'static') element.style.position = 'relative';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block', opacity: '0', transition: reduced() ? 'none' : 'opacity 700ms ease' });
  element.appendChild(canvas);
  element.dataset.setState = 'loading';
  // The logo in the header holds still from here until the set has shown that it runs well, or has given way.
  const rest = quiet('set');

  let labelEl = null;
  if (options.label !== false) {
    labelEl = document.createElement('p');
    labelEl.className = 'set-stop-label';
    labelEl.setAttribute('aria-live', 'polite');
    element.appendChild(labelEl);
  }

  let renderer = null;
  let set = null;
  let rail = null;
  let disposed = false;
  let live = false;
  let dirty = true;
  let frame = 0;
  let last = 0;
  let hooks = []; // extra per-frame work (the lab page's free walk)
  let probe = options.fallback === false ? null : []; // frame gaps of the first second
  const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;
  const PROBE_FRAMES = 40;
  const PROBE_MS = 1500;
  let probeStart = 0;
  const TOO_SLOW_MS = 50;
  const onePixel = new Uint8Array(4);
  const meter = createMeter(5000);
  const drawMeter = createMeter(5000);
  const camera = new THREE.PerspectiveCamera(options.fov || 60, 16 / 9, 0.05, 3000);
  const timing = { start: performance.now(), firstFrameMs: 0 };

  function fit() {
    if (!renderer) return;
    const w = Math.max(1, element.clientWidth);
    const h = Math.max(1, element.clientHeight);
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, options.maxPixelRatio || 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.zoom = options.coverAspect ? Math.max(1, w / h / options.coverAspect) : 1;
    camera.updateProjectionMatrix();
    dirty = true;
  }
  const resizer = new ResizeObserver(fit);
  // Behind the loading screen of the page nobody sees it, and the logo that melts there would spoil the speed test.
  const covered = () => 'cover' in document.documentElement.dataset;
  // Out of sight, nothing is drawn: a set scrolled away costs no battery.
  let seen = true;
  const watcher = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) { last = performance.now(); dirty = true; } });

  function tick(now) {
    if (disposed) return;
    frame = requestAnimationFrame(tick);
    const dt = Math.min((now - last) / 1000, 0.1);
    const gap = now - last;
    last = now;
    if (!set || !seen || covered()) return;
    let changed = rail.update(dt);
    for (const h of hooks) changed = h(dt, now) || changed;
    if (options.flicker !== false) changed = set.animate(now / 1000, camera) || changed;
    else set.animate(0, camera); // flame cards still turn to face the camera; nothing flickers
    if (probe && !document.hidden) {
      if (!probe.length) probeStart = now;
      probe.push(gap);
      // Forty frames, or a second and a half of them on a machine too slow to draw forty in that time.
      const enough = probe.length >= PROBE_FRAMES;
      const late = probe.length >= 8 && now - probeStart > PROBE_MS;
      if (enough || late) {
        const sorted = probe.slice(enough ? 5 : 3).sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        if (median > TOO_SLOW_MS) { probe = null; giveUp('slow', `Frames took about ${Math.round(median)} ms each.`); return; }
        if (enough) { probe = null; rest(); }
      }
    }
    if (!(changed || dirty || probe || options.continuous)) return;
    dirty = false;
    const t = performance.now();
    renderer.render(set.scene, camera);
    if (options.syncDraw) { const gl = renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, onePixel); }
    drawMeter.push(now, performance.now() - t);
    if (live) meter.push(now, gap);
  }

  const onKey = (e) => {
    if (!rail || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    let done = true;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') rail.next();
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') rail.previous();
    else if (e.key === 'Home') rail.goTo(0);
    else if (e.key === 'End') rail.goTo(-1);
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= rail.stops.length) rail.goTo(Number(e.key) - 1);
    else done = false;
    if (done) e.preventDefault();
  };
  const keyTarget = options.keyTarget || element;
  if (keyTarget === element && !element.hasAttribute('tabindex')) element.tabIndex = 0;
  const onMotion = () => { if (rail) rail.reducedMotion = reduced(); };
  const onLost = (e) => { e.preventDefault(); fail(new Error('The graphics context was lost.')); };

  /** Back to the still: the canvas fades out and drawing stops. */
  function giveUp(reason, detail) {
    if (disposed) return;
    live = false;
    cancelAnimationFrame(frame);
    canvas.style.opacity = '0';
    element.dataset.setState = 'still';
    rest();
    emit('fallback', { reason, detail });
  }

  function fail(err) {
    if (disposed) return;
    canvas.style.opacity = '0';
    element.dataset.setState = 'error';
    rest();
    emit('error', err);
  }

  // Started on the next turn, so the caller's on('error') and on('fallback') are in place first.
  const ready = Promise.resolve().then(async () => {
    if (disposed) return null;
    renderer = createRenderer({ canvas, maxPixelRatio: options.maxPixelRatio });
    canvas.addEventListener('webglcontextlost', onLost);
    if (options.fallback !== false && options.fallback !== 'speed' && SOFTWARE.test(rendererName(renderer))) {
      // No graphics card: do not download the set at all.
      giveUp('software', rendererName(renderer));
      return null;
    }
    fit();
    set = await loadSet({
      setUrl: options.setUrl, sidecarUrl: options.sidecarUrl, renderer, camera, anisotropy: options.anisotropy,
      onProgress: (loaded, total) => emit('progress', { loaded, total }),
    });
    if (disposed) { set.dispose(); return null; }
    const route = options.stops && options.stops.length ? options.stops : stopsFromSidecar(set.info);
    rail = createRail(camera, route, {
      reducedMotion: reduced(),
      loop: !!options.loop,
      links: options.links,
      seconds: options.seconds,
      ease: options.ease,
      level: options.level,
      onStop: (s) => { if (labelEl) labelEl.textContent = s.label; element.dataset.setStop = s.id; emit('stop', s); },
      onMove: (s) => emit('move', s),
    });
    rail.goTo(options.start ?? 0, { immediate: true });
    resizer.observe(element);
    watcher.observe(element);
    keyTarget.addEventListener('keydown', onKey);
    motionQuery?.addEventListener?.('change', onMotion);

    // One frame drawn and on the glass before the still is covered.
    renderer.render(set.scene, camera);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    if (disposed) return null;
    timing.firstFrameMs = Math.round(performance.now() - timing.start);
    canvas.style.opacity = '1';
    element.dataset.setState = 'live';
    live = true;
    if (!probe) rest();
    last = performance.now();
    frame = requestAnimationFrame(tick);
    const report = { ...set.stats, firstFrameMs: timing.firstFrameMs, renderer: rendererName(renderer), info: set.info };
    emit('ready', report);
    return report;
  });
  ready.catch(fail);

  return {
    ready,
    on,
    goTo: (id, o) => (rail ? rail.goTo(id, o) : false),
    /** The move between two stops, as points: see rail.js. */
    plan: (from, to, step) => (rail ? rail.plan(from, to, step) : null),
    next: () => rail?.next(),
    previous: () => rail?.previous(),
    /** Draw again on the next frame (after moving the camera by hand). */
    invalidate() { dirty = true; },
    /** Per-frame work added by the lab page; return true when the view changed. */
    addHook(fn) { hooks.push(fn); return () => { hooks = hooks.filter((h) => h !== fn); }; },
    get stops() { return rail ? rail.stops : []; },
    get current() { return rail ? rail.current : null; },
    get moving() { return rail ? rail.moving : false; },
    get set() { return set; },
    get renderer() { return renderer; },
    camera,
    canvas,
    frames: { read: () => meter.read(), reset: () => { meter.reset(); drawMeter.reset(); }, readDraw: () => drawMeter.read() },
    dispose() {
      disposed = true;
      rest();
      cancelAnimationFrame(frame);
      resizer.disconnect();
      watcher.disconnect();
      keyTarget.removeEventListener('keydown', onKey);
      motionQuery?.removeEventListener?.('change', onMotion);
      canvas.removeEventListener('webglcontextlost', onLost);
      set?.dispose();
      renderer?.dispose();
      canvas.remove();
      labelEl?.remove();
      delete element.dataset.setState;
      delete element.dataset.setStop;
      listeners.clear();
    },
  };
}
