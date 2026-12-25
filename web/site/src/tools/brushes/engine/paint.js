// Puts stamps on a canvas. Needs a page (canvases).
//
// The designer app works out every pixel in script (brushes/app/js/engine/raster.js), which is far too slow for a
// page of cards. Here each stamp is a picture drawn with the canvas's own drawImage, turned, sized and see-through as
// the stamp says; where stamps overlap the ink builds up by the same rule, a + b (1 - a). A brush with a grain is
// stamped into a shared scratch canvas first, the grain is taken out of it there, and the result goes on the paper.
// The settings give 5 to a few hundred stamps a stroke, a few per frame, so plain 2D canvases are enough: no WebGL, no
// limit on how many canvases a page may have, and nothing to fall back from.

import { VIEW_W } from './path.js';

const MIN_PX = 1.2;
let scratch = null;                              // shared by every surface

function scratchOf(need) {
  const size = need <= 1024 ? 1024 : need <= 2048 ? 2048 : 4096;
  if (!scratch || scratch.canvas.width < size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    scratch = { canvas, ctx: canvas.getContext('2d'), size };
  }
  return scratch;
}

/** Forget the scratch canvas (when the last surface goes). */
export function dropScratch() { scratch = null; }

function put(ctx, image, sprites, st, D, x, y) {
  const w = D * sprites.fx;
  const h = D * sprites.fy * st.sy;
  const cos = Math.cos(st.angle);
  const sin = Math.sin(st.angle);
  const sx = st.fx ? -1 : 1;
  const sy = st.fy ? -1 : 1;
  ctx.setTransform(cos * sx, sin * sx, -sin * sy, cos * sy, x, y);
  ctx.drawImage(image, -w / 2, -h / 2, w, h);
}

function levelFor(levels, px) {
  for (let i = levels.length - 1; i > 0; i -= 1) if (Math.max(levels[i].width, levels[i].height) >= px) return levels[i];
  return levels[0];
}

/** Draw a list of stamps into ctx. opts: {k (pixels per U), op, alpha(st), grain (false to leave it out)}. */
export function paintStamps(ctx, brush, sprites, list, opts) {
  const { k, op = 'source-over', alpha = (st) => st.alpha } = opts;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const grain = opts.grain === false ? null : brush.grain;
  const levels = (st) => (st.dry && opts.grain !== false ? sprites.levelsAt(st.dry) : sprites.levels);
  ctx.globalCompositeOperation = op;
  ctx.imageSmoothingEnabled = true;

  if (!grain) {
    for (const st of list) {
      const px = st.d * k;
      const D = Math.max(MIN_PX, px);
      ctx.globalAlpha = Math.min(1, alpha(st)) * (px < MIN_PX ? (px / MIN_PX) ** 2 : 1);
      put(ctx, levelFor(levels(st), D), sprites, st, D, st.x * k, st.y * k);
    }
  } else {
    const cells = [];
    let largest = 1;
    for (const st of list) {
      const px = st.d * k;
      const D = Math.max(MIN_PX, px);
      const cos = Math.abs(Math.cos(st.angle)); const sin = Math.abs(Math.sin(st.angle));
      const hx = (cos * sprites.fx + sin * sprites.fy * st.sy) * D / 2 + 1;
      const hy = (sin * sprites.fx + cos * sprites.fy * st.sy) * D / 2 + 1;
      const x = Math.max(0, Math.floor(st.x * k - hx)); const y = Math.max(0, Math.floor(st.y * k - hy));
      const w = Math.min(W, Math.ceil(st.x * k + hx)) - x; const h = Math.min(H, Math.ceil(st.y * k + hy)) - y;
      if (w <= 0 || h <= 0) continue;
      cells.push({ st, D, x, y, w, h, cut: w < 2 * hx - 2 || h < 2 * hy - 2, a: Math.min(1, alpha(st)) * (px < MIN_PX ? (px / MIN_PX) ** 2 : 1) });
      largest = Math.max(largest, w, h);
    }
    const { canvas, ctx: s, size } = scratchOf(largest);
    let from = 0;
    while (from < cells.length) {
      // Fill the scratch canvas with as many stamps as fit, side by side, then move them over together.
      let cx = 0; let cy = 0; let row = 0; let to = from;
      s.setTransform(1, 0, 0, 1, 0, 0);
      s.clearRect(0, 0, size, size);
      for (; to < cells.length; to += 1) {
        const c = cells[to];
        if (cx + c.w > size) { cx = 0; cy += row; row = 0; }
        if (cy + c.h > size) break;
        c.sx = cx; c.sy = cy;
        cx += c.w; row = Math.max(row, c.h);
        if (c.cut) { s.save(); s.setTransform(1, 0, 0, 1, 0, 0); s.beginPath(); s.rect(c.sx, c.sy, c.w, c.h); s.clip(); }
        s.globalCompositeOperation = 'source-over';
        put(s, levelFor(levels(c.st), c.D), sprites, c.st, c.D, c.st.x * k - c.x + c.sx, c.st.y * k - c.y + c.sy);
        takeGrain(s, brush, c, k);
        if (c.cut) s.restore();
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      for (let i = from; i < to; i += 1) {
        const c = cells[i];
        ctx.globalAlpha = c.a;
        ctx.drawImage(canvas, c.sx, c.sy, c.w, c.h, c.x, c.y, c.w, c.h);
      }
      from = to;
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

// Take the grain out of one stamp. With movement 1 the grain lies still under the stroke (texturised); below 1 it is
// carried along with the stamp by the rest.
function takeGrain(s, brush, c, k) {
  const g = brush.model.grain;
  const grain = brush.grain.levelsAt(c.st.dry || 0);
  const base = grain[0].width;
  const texel = g.tile * k / base;
  let l = 0;
  while (l < grain.length - 1 && texel * 2 ** (l + 1) <= 1.0001) l += 1;
  const scale = texel * base / grain[l].width;
  const tx = (1 - g.movement) * c.st.x * k - c.x + c.sx;
  const ty = (1 - g.movement) * c.st.y * k - c.y + c.sy;
  s.setTransform(scale, 0, 0, scale, tx, ty);
  s.globalCompositeOperation = 'destination-out';
  s.fillStyle = s.createPattern(grain[l], 'repeat');
  s.fillRect((c.sx - tx) / scale, (c.sy - ty) / scale, c.w / scale, c.h / scale);
}

const ERASE = (st) => 0.55 + 0.45 * st.alpha;   // the eraser is the same brush, pressed harder

/**
 * The layers of one surface: the stroke being drawn on its own layer, and under it whatever the visitor has already
 * drawn. show() puts them on the visible
 * canvas in the ink's colour. Until then all is black: thin ink keeps its exact colour that way.
 */
export function createLayers(canvas, ink) {
  const out = canvas.getContext('2d');
  const make = () => {
    const c = document.createElement('canvas');
    c.width = canvas.width;
    c.height = canvas.height;
    return c.getContext('2d');
  };
  let live = make();
  let kept = null;
  let brush = null;
  let sprites = null;
  const wipe = (ctx) => { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); };
  const k = () => canvas.width / VIEW_W;

  return {
    use(next) {
      brush = next;
      sprites = next ? next.sprites() : null;
    },
    resize(w, h) {
      const old = kept;
      canvas.width = w;
      canvas.height = h;
      live = make();
      kept = null;
      if (old) { kept = make(); kept.drawImage(old.canvas, 0, 0, w, h); }
    },
    clear() { wipe(live); },
    clearKept() { kept = null; },
    stamp(list) { paintStamps(live, brush, sprites, list, { k: k() }); },
    // Approximation of a wet edge: a faint, blurred, slightly wider copy of the stamp that arrives behind the tip.
    halo(list) {
      if (!sprites.halo) return;
      const soft = { ...sprites, levels: [sprites.halo] };
      const amount = 0.05 * brush.model.wet * sprites.soft;
      paintStamps(live, brush, soft, list.map((st) => ({ ...st, d: st.d * 1.22 })), { k: k(), grain: false, alpha: (st) => amount * st.alpha * st.part });
    },
    erase(list) { paintStamps(live, brush, sprites, list, { k: k(), op: 'destination-out', alpha: ERASE }); },
    wipe(list) {
      const grow = sprites.halo ? 1.36 : 1.05;
      paintStamps(live, brush, { ...sprites, levels: [sprites.solid] }, list.map((st) => ({ ...st, d: st.d * grow + 2 / k() })), { k: k(), op: 'destination-out', grain: false, alpha: () => 1 });
    },
    press(list) {
      wipe(live);
      paintStamps(live, brush, sprites, list.map(({ stamp, press }) => ({ ...stamp, d: stamp.d * (1.07 - 0.07 * press), alpha: stamp.alpha * press })), { k: k() });
    },
    /** The visitor's eraser works on everything already on the paper. */
    rub(list) { if (kept) paintStamps(kept, brush, sprites, list, { k: k(), op: 'destination-out', alpha: ERASE }); },
    /** Put the live stroke down for good. */
    keep() {
      kept ||= make();
      kept.drawImage(live.canvas, 0, 0);
      wipe(live);
    },
    show() {
      out.setTransform(1, 0, 0, 1, 0, 0);
      out.clearRect(0, 0, canvas.width, canvas.height);
      if (kept) out.drawImage(kept.canvas, 0, 0);
      out.drawImage(live.canvas, 0, 0);
      out.globalCompositeOperation = 'source-in';
      out.fillStyle = ink;
      out.fillRect(0, 0, canvas.width, canvas.height);
      out.globalCompositeOperation = 'source-over';
    },
  };
}
