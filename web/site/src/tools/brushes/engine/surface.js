// One canvas a brush draws on: it plays the test stroke, can be scrubbed, and takes a visitor's own strokes.

import { fittedDiameter, planDemo } from './demo.js';
import { createFree } from './free.js';
import { createLayers, dropScratch } from './paint.js';
import { createPlayer } from './player.js';
import { VIEW_W } from './path.js';
import { scheduler } from './scheduler.js';

const TIME = { draw: 2600, hold: 1500, erase: 1900, rest: 300 };     // milliseconds at speed 1
const NEXT = { draw: 'hold', hold: 'erase', erase: 'rest', rest: 'draw' };
let alive = 0;
let seeds = 1;

/** opts: {ink (any css colour), dprCap (2), tall (a taller stroke for a tall canvas), seed}. */
export function createSurface(canvas, opts = {}) {
  const { ink = '#1c1a17', dprCap = 2, tall = false, seed = 1 } = opts;
  const listeners = new Map();
  const layers = createLayers(canvas, ink);
  let brush = null;
  let plan = null;
  let player = null;
  let free = null;                 // the stroke under the visitor's pointer
  let rect = null;
  let ownInk = false;              // the visitor has drawn: the test stroke is no longer what is shown
  let tool = 'draw';
  let phase = 'rest';
  let playing = false;
  let speed = 1;
  let clock = 0;                   // milliseconds into the phase
  let onScreen = false;
  let gone = false;
  alive += 1;

  function emit(name, ...args) {
    for (const fn of listeners.get(name) || []) { try { fn(...args); } catch (e) { console.error(e); } }
  }
  const progress = () => (player ? player.t : 0);
  const tell = () => emit('progress', progress(), phase);
  const unit = () => canvas.width / VIEW_W;
  // Two pixels, so a big stamp leaves a streak and not a row of teeth; but never more than some 700 stamps a stroke.
  const steps = () => ({ minStepU: 0.45 / unit(), fineStepU: Math.max(2 / unit(), 1.3) });

  function replan() {
    if (!brush) return;
    plan = planDemo(brush.model, { height: canvas.height / unit(), tall, seed, extent: brush.extent, ...steps() });
    const at = progress();
    player = createPlayer(plan, layers);
    if (at > 0 && !ownInk) player.seek(at);
  }

  function fit() {
    if (gone) return;
    const cssW = canvas.clientWidth || canvas.width;
    const cssH = canvas.clientHeight || canvas.height;
    const dpr = Math.min(dprCap, globalThis.devicePixelRatio || 1);
    const w = Math.max(16, Math.min(4096, Math.round(cssW * dpr)));
    const h = Math.max(16, Math.min(4096, Math.round(cssH * dpr)));
    if (w === canvas.width && h === canvas.height) return;
    layers.resize(w, h);
    // A canvas with no size in the page's styles would grow with its own pixels: hold it at the size it had.
    if (canvas.clientWidth && Math.abs(canvas.clientWidth - cssW) > 1) { canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`; }
    free = null;
    replan();
    layers.show();
  }

  // Forget the visitor's drawing and start the test stroke from a blank sheet.
  function blank() {
    free = null;
    ownInk = false;
    layers.clear();
    layers.clearKept();
    if (plan) player = createPlayer(plan, layers);
    layers.show();
  }

  function step(ms) {
    if (!player) return;
    clock += ms * speed;
    const f = Math.min(1, clock / TIME[phase]);
    const t = phase === 'draw' ? (f >= 1 ? 1 : plan.timing.lengthAt(f))
      : phase === 'erase' ? 1 - f * f * (3 - 2 * f)
        : phase === 'hold' ? 1 : 0;
    if (player.seek(t)) layers.show();
    if (f >= 1) { phase = NEXT[phase]; clock = 0; }
    tell();
  }
  function run() {
    if (playing && onScreen && brush && !gone) scheduler.add(step); else scheduler.remove(step);
  }

  const seen = new IntersectionObserver((list) => { onScreen = list.at(-1).isIntersecting; run(); });
  seen.observe(canvas);
  const sized = new ResizeObserver(fit);
  sized.observe(canvas);
  const restored = () => { if (player && !ownInk) { player.repaint(); layers.show(); } };
  canvas.addEventListener('contextrestored', restored);
  fit();

  function pointsOf(e) {
    const all = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    return (all.length ? all : [e]).map((c) => {
      const pen = c.pointerType === 'pen' && c.pressure > 0;
      const tilt = pen ? Math.min(1, Math.hypot(c.tiltX || 0, c.tiltY || 0) / 60) : 0;
      return {
        x: (c.clientX - rect.left) / rect.width * VIEW_W, y: (c.clientY - rect.top) / rect.width * VIEW_W,
        time: c.timeStamp, pressure: pen ? c.pressure : null, tilt, az: tilt ? Math.atan2(c.tiltY, c.tiltX) : 0,
      };
    });
  }
  function lay(stamps) {
    if (!stamps.length) return;
    if (free.tool === 'erase') layers.rub(stamps); else layers.stamp(stamps);
    layers.show();
  }

  const surface = {
    /** Clears the canvas. A surface that was playing plays on with the new brush. A brush that did not load leaves it blank. */
    setBrush(next) {
      if (gone) return;
      brush = null; plan = null; player = null; phase = 'rest'; clock = 0;
      blank();
      const ok = next && !next.error && next.model;
      if (ok) {
        try {
          layers.use(next);
          brush = next;
          replan();
          if (playing) phase = 'draw';
        } catch (error) { brush = null; plan = null; player = null; next = { error }; }
      }
      run();
      queueMicrotask(() => { if (gone) return; if (brush) emit('ready'); else emit('error', (next && next.error) || new Error('no brush')); });
    },
    /**
     * Draw, hold, erase, hold, again and again, from where the stroke stands. For a visitor who asks for less motion
     * it shows the finished stroke instead, unless force is true (their own press on a play button).
     */
    play({ speed: next = 1, force = false } = {}) {
      if (gone) return;
      speed = Math.min(8, Math.max(0.1, Number(next) || 1));
      if (!force && globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { playing = false; run(); this.seek(1); return; }
      if (free) this.pointerUp();
      if (ownInk) { blank(); phase = 'rest'; }
      if (!playing) {
        playing = true;
        const t = progress();
        if (t >= 1) { phase = 'hold'; clock = 0; } else { phase = 'draw'; clock = plan ? plan.timing.timeAt(t) * TIME.draw : 0; if (t <= 0) clock = 0; }
      }
      run();
    },
    pause() { playing = false; run(); },
    /** Go to t: up draws to the right, down erases to the left. It pauses a stroke that is playing. */
    seek(t) {
      if (gone) return;
      playing = false; run();
      if (!player) return;
      if (free) this.pointerUp();
      if (ownInk) blank();
      const before = player.t;
      if (player.seek(t)) { phase = player.t > before ? 'draw' : 'erase'; layers.show(); }
      if (player.t >= 1) phase = 'hold'; else if (player.t <= 0) phase = 'rest';
      tell();
    },
    get progress() { return progress(); },
    get phase() { return phase; },
    setTool(next) { tool = next === 'erase' ? 'erase' : 'draw'; },
    pointerDown(e) {
      if (gone || !brush || free) return;
      if (e.button > 0) return;
      playing = false; run();
      if (!ownInk) { layers.keep(); ownInk = true; }      // what the test stroke has drawn stays, and can be rubbed out
      rect = canvas.getBoundingClientRect();
      try { canvas.setPointerCapture?.(e.pointerId); } catch { /* the pointer is already gone */ }
      seeds += 1;
      free = createFree(brush.model, { seed: seeds, ...steps(), diameter: fittedDiameter(brush.model, canvas.height / unit()) });
      free.tool = tool;
      free.pointer = e.pointerId;
      phase = tool;
      lay(free.down(pointsOf(e).at(-1)));
    },
    pointerMove(e) {
      if (!free || e.pointerId !== free.pointer) return;
      const stamps = [];
      for (const point of pointsOf(e)) stamps.push(...free.move(point));
      lay(stamps);
    },
    pointerUp(e) {
      if (!free || (e && e.pointerId !== free.pointer)) return;
      lay(free.up());
      if (free.tool === 'draw') { layers.keep(); layers.show(); }
      free = null;
      phase = 'rest';
    },
    clear() {
      if (gone) return;
      playing = false; run();
      phase = 'rest';
      blank();
      tell();
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    destroy() {
      if (gone) return;
      playing = false; run();
      gone = true;
      seen.disconnect();
      sized.disconnect();
      canvas.removeEventListener('contextrestored', restored);
      listeners.clear();
      brush = null; plan = null; player = null; free = null;
      layers.clearKept();
      canvas.width = 1; canvas.height = 1;                // lets the pixels go
      alive -= 1;
      if (!alive) dropScratch();
    },
  };
  return surface;
}
