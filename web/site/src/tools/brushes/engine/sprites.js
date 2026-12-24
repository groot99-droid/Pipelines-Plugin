// The pictures the painter stamps with, made from a brush's shape and grain. Needs a page (canvases).
//
// The half-size copies follow brushes/app/js/engine/mips.js in this repository (the same owner).

import { dried } from './model.js';

function canvasOf(w, h, options) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d', options) };
}

/** The grey values of a loaded image. */
export function greyOf(image) {
  const w = image.naturalWidth || image.width;
  const h = image.naturalHeight || image.height;
  const { ctx } = canvasOf(w, h, { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i += 1) data[i] = px[i * 4];
  return { data, w, h };
}

/** Where the ink sits in a shape, as shares of its longest side: centre x, y and size w, h. */
export function extentOf({ data, w, h }) {
  let x0 = w; let x1 = -1; let y0 = h; let y1 = -1;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (data[y * w + x] > 24) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return { x: 0.5, y: 0.5, w: 1, h: 1 };
  const side = Math.max(w, h);
  return { x: 0.5 + ((x0 + x1 + 1) / 2 - w / 2) / side, y: 0.5 + ((y0 + y1 + 1) / 2 - h / 2) / side, w: (x1 - x0 + 1) / side, h: (y1 - y0 + 1) / side };
}

// A black picture whose see-through part is `data`. The ink's colour comes last, when the sheet is shown.
function masked(data, w, h) {
  const { canvas, ctx } = canvasOf(w, h);
  const image = ctx.createImageData(w, h);
  for (let i = 0; i < data.length; i += 1) image.data[i * 4 + 3] = data[i];
  ctx.putImageData(image, 0, 0);
  return canvas;
}

// The picture and its half-size copies, so a small stamp is drawn from a small picture.
function levelsOf(canvas, min) {
  const levels = [canvas];
  while (Math.min(levels.at(-1).width, levels.at(-1).height) >= min * 2) {
    const last = levels.at(-1);
    const { canvas: half, ctx } = canvasOf(last.width >> 1, last.height >> 1);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(last, 0, 0, half.width, half.height);
    levels.push(half);
  }
  return levels;
}

/** The stamp: its levels, a soft edge for wet paint, and a solid silhouette that wipes all it ever inked. */
export function shapeSprites({ data, w, h }, wet) {
  const side = Math.max(w, h);
  const clean = Uint8Array.from(data, (v) => (v < 5 ? 0 : v));
  const levels = levelsOf(masked(clean, w, h), 6);

  // The silhouette: every spot with any ink, grown by a little.
  const sw = Math.max(1, Math.round(w / side * 96));
  const sh = Math.max(1, Math.round(h / side * 96));
  const solid = new Uint8Array(sw * sh);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (clean[y * w + x]) {
    const cx = Math.floor(x * sw / w); const cy = Math.floor(y * sh / h);
    for (let j = Math.max(0, cy - 2); j <= Math.min(sh - 1, cy + 2); j += 1) solid.fill(255, j * sw + Math.max(0, cx - 2), j * sw + Math.min(sw - 1, cx + 2) + 1);
  }

  let halo = null;
  if (wet > 0) {
    // A blur made by shrinking to a few pixels and growing back.
    const { canvas: tiny, ctx } = canvasOf(Math.max(1, Math.round(w / side * 12)), Math.max(1, Math.round(h / side * 12)));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(levels.at(-1), 1, 1, Math.max(1, tiny.width - 2), Math.max(1, tiny.height - 2));
    const big = canvasOf(Math.max(1, Math.round(w / side * 64)), Math.max(1, Math.round(h / side * 64)));
    big.ctx.imageSmoothingQuality = 'high';
    big.ctx.drawImage(tiny, 0, 0, big.canvas.width, big.canvas.height);
    halo = big.canvas;
  }
  // Drier versions of the stamp, each made the first time it is asked for.
  const dry = [levels];
  const levelsAt = (step) => (dry[step] ||= levelsOf(masked(Uint8Array.from(clean, (v) => dried(v, step)), w, h), 6));
  // How crisp the shape is: the share of its ink that is full ink. The soft edge of wet paint suits soft shapes only.
  let inked = 0; let full = 0;
  for (const v of clean) { if (v > 24) inked += 1; if (v > 200) full += 1; }
  return { levels, levelsAt, solid: masked(solid, sw, sh), halo, soft: 1 - (inked ? full / inked : 0), fx: w / side, fy: h / side };
}

/**
 * The grain as what it takes away: solid where the grain keeps no ink. A spot that keeps next to nothing keeps
 * nothing, or a hundred stamps over it would add up to a grey ghost.
 */
export function grainSprites({ data, w, h }, inverted) {
  const gone = (v) => (v > 246 ? 255 : v);
  const at = (step) => levelsOf(masked(Uint8Array.from(data, (v) => gone(255 - dried(inverted ? 255 - v : v, step))), w, h), 8);
  const dry = [at(0)];
  // A light hand marks only the high spots of the grain, so each dryness has its own, made when it is asked for.
  return { levels: dry[0], levelsAt: (step) => (dry[step] ||= at(step)) };
}
