// The one door between the brush page and the brush engine. Page code imports the engine from here and
// from nowhere else (web/scripts/tests/brush-page.test.mjs checks that).
//
// This body is a stand-in: it shows the brush's own stroke picture, cut from the left by t. It draws no
// strokes of the visitor's. When the engine is there, the whole file becomes:
//   export * from './engine/index.js';

const DRAW = 2.4, HOLD = 1.1, ERASE = 1.7, REST = 0.35; // seconds at speed 1

/** The stand-in's manifest: every live brush of the index that has a picture. */
export async function loadManifest(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`brush manifest: ${r.status}`);
  const index = await r.json();
  const brushes = {};
  for (const b of index.brushes ?? []) if (b.p && index.packs[index.sets[b.s].pack].shown === 'live') brushes[b.i] = {};
  return { version: 0, folder: index.preview?.folder ?? '', brushes };
}
export const hasBrush = (manifest, id) => Object.hasOwn(manifest.brushes, id);

const cache = new Map();
export function loadBrush(manifest, id, mediaBase) {
  if (!cache.has(id)) {
    const job = picture(`${mediaBase}/${manifest.folder}/${id}.webp`).then((ink) => ({ id, ink }));
    job.catch(() => cache.delete(id));
    cache.set(id, job);
  }
  return cache.get(id);
}
/** White on near black becomes a mask: how much ink lies at each place. */
async function picture(src) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = src;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, c.width, c.height);
  for (let i = 0; i < px.data.length; i += 4) {
    px.data[i + 3] = Math.max(0, (px.data[i] - 30) * 255 / 225);
    px.data[i] = 20; px.data[i + 1] = 18; px.data[i + 2] = 14;
  }
  g.putImageData(px, 0, 0);
  return c;
}

// One frame loop for every surface. When more want to move than may, they take turns, one loop each.
const waiting = [];
let most = 6, frame = 0, last = 0, stopped = false;
function tick(now) {
  frame = 0;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  for (const s of waiting.slice(0, most)) s._step(dt);
  wake();
}
function wake() {
  if (frame || stopped || !waiting.length) return;
  if (!last || performance.now() - last > 200) last = performance.now();
  frame = requestAnimationFrame(tick);
}
export const scheduler = {
  pauseAll() { stopped = true; cancelAnimationFrame(frame); frame = 0; },
  resumeAll() { stopped = false; last = 0; wake(); },
  setMaxActive(n) { most = Math.max(1, n); },
  get paused() { return stopped; },
};

export function createSurface(canvas, { dprCap = 2, tall = false } = {}) {
  const g = canvas.getContext('2d');
  const heard = {};
  const tell = (name, ...a) => (heard[name] ?? []).forEach((fn) => fn(...a));
  let brush = null, t = 0, phase = 'rest', speed = 1, held = 0;

  function paint() {
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (!brush || t <= 0) return;
    const { ink } = brush;
    const k = Math.min(canvas.width / ink.width, canvas.height / ink.height);
    const w = ink.width * k, h = ink.height * k;
    g.drawImage(ink, 0, 0, ink.width * t, ink.height, (canvas.width - w) / 2, (canvas.height - h) / 2, w * t, h);
  }
  function fit() {
    const d = Math.min(dprCap, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * d), h = Math.round(canvas.clientHeight * d);
    if (w && h && (w !== canvas.width || h !== canvas.height)) { canvas.width = w; canvas.height = h; paint(); }
  }
  const watch = new ResizeObserver(fit);
  watch.observe(canvas);
  const leave = () => { const i = waiting.indexOf(self); if (i >= 0) waiting.splice(i, 1); };
  const go = (p) => { phase = p; held = 0; };

  const self = {
    get progress() { return t; },
    get phase() { return phase; },
    setBrush(b) { brush = b; t = 0; phase = 'rest'; held = 0; fit(); paint(); tell('ready'); },
    play({ speed: s = 1 } = {}) {
      speed = s;
      if (phase === 'rest' && t >= 1) go('hold');
      // The big one never waits for a turn.
      if (!waiting.includes(self)) { if (tall) waiting.unshift(self); else waiting.push(self); }
      wake();
    },
    pause: leave,
    seek(to) {
      const was = t;
      t = Math.min(1, Math.max(0, to));
      phase = t >= 1 ? 'hold' : t <= 0 ? 'rest' : t >= was ? 'draw' : 'erase';
      held = 0;
      paint();
      tell('progress', t, phase);
    },
    setTool() {}, pointerDown() {}, pointerMove() {}, pointerUp() {},
    clear() { leave(); t = 0; phase = 'rest'; paint(); tell('progress', t, phase); },
    on(name, fn) { (heard[name] ??= []).push(fn); },
    destroy() { leave(); watch.disconnect(); brush = null; for (const k in heard) delete heard[k]; canvas.width = canvas.height = 0; },
    _step(dt) {
      dt *= speed;
      if (phase === 'draw') { t = Math.min(1, t + dt / DRAW); if (t >= 1) go('hold'); }
      else if (phase === 'erase') { t = Math.max(0, t - dt / ERASE); if (t <= 0) go('rest'); }
      else {
        held += dt;
        if (phase === 'rest' && held >= REST) go('draw');
        else if (phase === 'hold' && held >= HOLD) {
          go('erase');
          // A full turn is over, and the stroke is whole: the next in line may move.
          if (!tall && waiting.length > most) { leave(); waiting.push(self); }
        }
        return;
      }
      paint();
      tell('progress', t, phase);
    },
  };
  return self;
}
