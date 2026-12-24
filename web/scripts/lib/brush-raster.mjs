// For build-brush-engine.mjs only: a small software painter, and the fit of a brush to its own stroke picture.
//
// The painter is ported from brushes/app/js/engine/raster.js and mips.js in this repository (the same owner). It
// is slow and exact, so it runs here and never on the page. The page paints with canvases (engine/paint.js).
//
// The fit. A brush file does not say how thick or how strong its stroke is in the picture, and the designer
// app's own guess is off by up to a factor of two. The picture itself says it. So three numbers are measured
// for each brush: the stamp's diameter, its strength and the size of its grain.
import { dried, readModel, CALIBRATION as C } from '../../site/src/tools/brushes/engine/model.js';
import { sCurve, tap, VIEW_W, VIEW_H } from '../../site/src/tools/brushes/engine/path.js';
import { buildStamps } from '../../site/src/tools/brushes/engine/stamps.js';

function halve({ data, w, h }) {
  const nw = Math.max(1, w >> 1);
  const nh = Math.max(1, h >> 1);
  const out = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y += 1) {
    const y0 = Math.min(h - 1, y * 2) * w;
    const y1 = Math.min(h - 1, y * 2 + 1) * w;
    for (let x = 0; x < nw; x += 1) {
      const x0 = Math.min(w - 1, x * 2);
      const x1 = Math.min(w - 1, x * 2 + 1);
      out[y * nw + x] = (data[y0 + x0] + data[y0 + x1] + data[y1 + x0] + data[y1 + x1] + 2) >> 2;
    }
  }
  return { data: out, w: nw, h: nh };
}

/** An image {data, w, h} with its half-size copies. */
export function mips(image, min = 6) {
  const levels = [image];
  while (Math.min(levels.at(-1).w, levels.at(-1).h) > min) levels.push(halve(levels.at(-1)));
  return levels;
}

/** Paint stamps into a new w x h coverage buffer (0 to 1). shape and grain are mips(); grain may be null. */
export function raster(stamps, model, shape, grain, w, h) {
  const acc = new Float32Array(w * h);
  const k = w / VIEW_W;
  const side = Math.max(shape[0].w, shape[0].h);
  const fx = shape[0].w / side;
  const fy = shape[0].h / side;
  for (const st of stamps) {
    let D = st.d * k;
    let { alpha } = st;
    if (D < 1.2) { alpha *= (D / 1.2) ** 2; D = 1.2; }
    let m = shape[0];
    for (const l of shape) if (Math.max(l.w, l.h) >= D) m = l;
    const cos = Math.cos(st.angle); const sin = Math.sin(st.angle);
    const hx = 0.5 * fx * D; const hy = 0.5 * fy * D * st.sy;
    const bx = Math.abs(cos) * hx + Math.abs(sin) * hy; const by = Math.abs(sin) * hx + Math.abs(cos) * hy;
    const cx = st.x * k; const cy = st.y * k;
    const x0 = Math.max(0, Math.floor(cx - bx)); const x1 = Math.min(w - 1, Math.ceil(cx + bx));
    const y0 = Math.max(0, Math.floor(cy - by)); const y1 = Math.min(h - 1, Math.ceil(cy + by));
    let g = null; let gs = 1; let gx = 0; let gy = 0;
    if (grain) {
      const texel = model.grain.tile / grain[0].w;
      let l = 0;
      while (l < grain.length - 1 && texel * k * 2 ** (l + 1) <= 1.0001) l += 1;
      g = grain[l];
      gs = 1 / (texel * 2 ** l * k);
      gx = -(1 - model.grain.movement) * st.x * k * gs; gy = -(1 - model.grain.movement) * st.y * k * gs;
    }
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = x + 0.5 - cx; const dy = y + 0.5 - cy;
        const u = (st.fx ? -1 : 1) * (cos * dx + sin * dy) / (2 * hx) + 0.5;
        const v = (st.fy ? -1 : 1) * (cos * dy - sin * dx) / (2 * hy) + 0.5;
        if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
        const c = m.data[Math.floor(v * m.h) * m.w + Math.floor(u * m.w)];
        let a = alpha * (st.dry ? dried(c, st.dry) : c) / 255;
        if (a <= 0) continue;
        if (g) {
          const ix = Math.floor((x + 0.5) * gs + gx); const iy = Math.floor((y + 0.5) * gs + gy);
          const t = g.data[(((iy % g.h) + g.h) % g.h) * g.w + (((ix % g.w) + g.w) % g.w)];
          const kept = model.grain.inverted ? 255 - t : t;
          a *= (st.dry ? dried(kept, st.dry) : kept) / 255;
        }
        const i = y * w + x;
        acc[i] += a * (1 - acc[i]);
      }
    }
  }
  return acc;
}

export function render(params, stamp, shape, grain, w, h) {
  const model = readModel(params, stamp);
  const height = h * VIEW_W / w;
  const { stamps } = buildStamps(model, stamp ? tap({ height }) : sCurve({ height }), { minStepU: 0.6 * VIEW_W / w });
  return raster(stamps, model, shape, grain, w, h);
}

const INK = 0.08;
const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(q * list.length))] ?? 0;

/** What the fit compares: thickness of the inked band and the mean strength inside it. */
export function measure(acc, w, h, stamp) {
  const thick = [];
  let sum = 0; let count = 0; let left = w; let right = -1;
  for (let x = 0; x < w; x += 1) {
    let top = -1; let bottom = -1;
    for (let y = 0; y < h; y += 1) if (acc[y * w + x] > INK) { if (top < 0) top = y; bottom = y; }
    if (top < 0) continue;
    left = Math.min(left, x); right = x;
    if (!stamp && (x < w * 0.25 || x > w * 0.75)) continue;
    thick.push(bottom - top + 1);
    for (let y = top; y <= bottom; y += 1) {
      const i = y * w + x;
      sum += acc[i]; count += 1;
    }
  }
  if (!count) return { size: 0, mean: 0 };
  const mean = sum / count;
  const size = stamp ? Math.hypot(right - left + 1, quantile(thick, 1)) : quantile(thick, 0.8);
  return { size, mean, clipped: quantile(thick, 0.8) > h * 0.97 };
}

/** How alike two strokes are once both are blurred to a coarse grid: 1 is the same, 0 unrelated. */
export function likeness(a, b, w, h, cell = 10) {
  const small = (acc) => {
    const out = [];
    for (let y = 0; y + cell <= h; y += cell) for (let x = 0; x + cell <= w; x += cell) {
      let s = 0;
      for (let j = 0; j < cell; j += 1) for (let i = 0; i < cell; i += 1) s += acc[(y + j) * w + x + i];
      out.push(s / cell / cell);
    }
    return out;
  };
  const p = small(a); const q = small(b);
  let pq = 0; let pp = 0; let qq = 0;
  for (let i = 0; i < p.length; i += 1) { pq += p[i] * q[i]; pp += p[i] ** 2; qq += q[i] ** 2; }
  return pp && qq ? pq / Math.sqrt(pp * qq) : 0;
}

/** How alike the two ends of a stroke are, the outer sixth of its width at each side, on a finer grid. */
export function endLikeness(a, b, w, h) {
  let left = w; let right = -1;
  for (let x = 0; x < w; x += 1) for (let y = 0; y < h; y += 1) if (b[y * w + x] > INK) { left = Math.min(left, x); right = x; break; }
  if (right < 0) return 0;
  const cut = Math.round((right - left) / 6);
  const part = (acc, from) => { const out = new Float32Array(2 * cut * h); for (let y = 0; y < h; y += 1) for (let x = 0; x < 2 * cut; x += 1) out[y * 2 * cut + x] = acc[y * w + Math.min(w - 1, Math.max(0, from + x))]; return out; };
  // Each window reaches as far outside the stroke as inside it, so an end that is too long or too short counts too.
  return [left - cut, right - cut].reduce((s, from) => s + likeness(part(a, from), part(b, from), 2 * cut, h, 6) / 2, 0);
}

// How an image resembles itself when moved by a few pixels, inside a mask: it says how big a pattern is, not where it lies.
const REACH = 20;
function echo(img, mask, w, h) {
  let mean = 0; let n = 0;
  for (let i = 0; i < img.length; i += 1) if (mask[i]) { mean += img[i]; n += 1; }
  mean /= n || 1;
  const out = [];
  for (let dy = 0; dy <= REACH; dy += 2) for (let dx = -REACH; dx <= REACH; dx += 2) {
    let s = 0; let c = 0;
    for (let y = 0; y + dy < h; y += 1) for (let x = Math.max(0, -dx); x < Math.min(w, w - dx); x += 1) {
      const i = y * w + x; const j = i + dy * w + dx;
      if (mask[i] && mask[j]) { s += (img[i] - mean) * (img[j] - mean); c += 1; }
    }
    out.push(c > 200 ? s / c : 0);
  }
  const whole = out[REACH / 2] || 1;
  return out.map((v) => v / whole);
}

/**
 * The size of the grain in the picture, as a factor on the plain rule: the size at which the grain echoes itself the
 * way the inside of the stroke does. The rule wins unless another size is clearly better.
 */
export function grainSize(picture, w, h, grain, model) {
  const mask = new Uint8Array(w * h);
  let total = 0; let columns = 0;
  for (let x = Math.floor(w * 0.3); x < w * 0.7; x += 1) {
    let top = -1; let bottom = -1;
    for (let y = 0; y < h; y += 1) if (picture[y * w + x] > 0.15) { if (top < 0) top = y; bottom = y; }
    if (top < 0) continue;
    const thick = bottom - top + 1;
    total += thick; columns += 1;
    for (let y = Math.floor(top + thick * 0.2); y <= bottom - thick * 0.2; y += 1) mask[y * w + x] = 1;
  }
  if (!columns || total / columns < 16) return 1;
  const target = echo(picture, mask, w, h);
  const W = 140; const H = 100;
  const all = new Uint8Array(W * H).fill(1);
  let best = { g: 1, score: -1 };
  for (let e = -12; e <= 9; e += 1) {
    const g = 1.08 ** e;
    const step = grain.w / (model.tile * g * w / VIEW_W);            // texels per pixel
    const q = Math.max(1, Math.min(6, Math.round(step)));
    const img = new Float32Array(W * H);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
      let s = 0;
      for (let j = 0; j < q; j += 1) for (let i = 0; i < q; i += 1) s += grain.data[(Math.floor((y + 21 + (j + 0.5) / q) * step) % grain.h) * grain.w + (Math.floor((x + 37 + (i + 0.5) / q) * step) % grain.w)];
      img[y * W + x] = s / (q * q * 255);
    }
    const mine = echo(img, all, W, H);
    let ab = 0; let aa = 0; let bb = 0;
    for (let i = 0; i < mine.length; i += 1) { ab += mine[i] * target[i]; aa += mine[i] ** 2; bb += target[i] ** 2; }
    const score = ab / Math.sqrt(aa * bb || 1) - 0.2 * Math.abs(Math.log(g));
    if (score > best.score) best = { g, score };
  }
  return best.g;
}

/** Fit one brush to its picture. picture: Float32Array w*h, 0 to 1. Returns {fitDiameter, fitAlpha, fitGrain, like, ends}. */
export function fitBrush(params, stamp, shape, grain, picture, w, h) {
  const target = measure(picture, w, h, stamp);
  const start = readModel(params, stamp);
  const plain = stamp ? C.UNIT * (start.minSize + (start.maxSize - start.minSize) * start.previewSize) : C.STROKE_K * Math.max(1e-4, start.maxSize) ** C.STROKE_EXP;
  const fit = { fitDiameter: plain, fitAlpha: 1, fitGrain: 1 };
  const look = (more = {}) => render({ ...params, ...fit, ...more }, stamp, shape, grain, w, h);
  if (!(target.size > 0)) return { ...fit, like: 0, ends: 0 };
  const size = () => {
    if (target.clipped && stamp) return;
    for (let i = 0; i < 5; i += 1) {
      const now = measure(look(), w, h, stamp).size;
      if (!now) { fit.fitDiameter *= 1.6; continue; }
      const by = Math.min(2, Math.max(0.5, target.size / now));
      fit.fitDiameter = Math.min(900, Math.max(1.5, fit.fitDiameter * by));
      if (Math.abs(by - 1) < 0.015) break;
    }
  };
  const strength = () => {
    let lo = Math.log(0.04); let hi = Math.log(12);
    for (let i = 0; i < 8; i += 1) {
      const mid = (lo + hi) / 2;
      if (measure(look({ fitAlpha: Math.exp(mid) }), w, h, stamp).mean < target.mean) lo = mid; else hi = mid;
    }
    fit.fitAlpha = Math.exp((lo + hi) / 2);
    if (Math.abs(Math.log(fit.fitAlpha)) < 0.06) fit.fitAlpha = 1;
  };
  size();
  if (grain && !stamp) fit.fitGrain = grainSize(picture, w, h, grain[0], start.grain);
  strength(); size(); strength();
  const round = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, Number(v.toPrecision(3))]));
  const best = { ...round(fit), like: likeness(look(round(fit)), picture, w, h), ends: endLikeness(look(round(fit)), picture, w, h) };
  // A sparse pattern can lead the thickness astray. The plain rule for the diameter gets a chance too.
  if (best.like < 0.9) {
    fit.fitDiameter = plain;
    strength();
    const like = likeness(look(round(fit)), picture, w, h);
    if (like > best.like + 0.03) return { ...round(fit), like, ends: endLikeness(look(round(fit)), picture, w, h) };
  }
  return best;
}
