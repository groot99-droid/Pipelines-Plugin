// Ported from brushes/app/js/engine/stamps.js in this repository (the same owner).
// Changed here: the work for one stamp is its own function, so a stroke a visitor is still drawing can be
// stamped as it grows; the measured strength (fitAlpha) and the wet approximation are applied; the finger and
// "max transfer" branches are gone.
//
// Where the stamps of a stroke go, and how big, turned and strong each one is. Pure: no canvas, no page.
// A stamp's random values depend only on (seed, stamp number), so the same stroke is always the same.

import { CALIBRATION as C, baseDiameter, dryOf } from './model.js';
import { dynamicsFactor } from './curves.js';
import { sampleAt } from './path.js';
import { STAMP_DRAWS, stampRandoms } from './rng.js';

/** Which random draw feeds what. The slots never move. */
export const R = { SIZE: 0, OPACITY: 1, JITTER_ANGLE: 2, JITTER_RADIUS: 3, SCATTER: 4, RANDOMISE: 5, FLIP_X: 6, FLIP_Y: 7 };
export const MAX_STAMPS = 6000;
const MIN_STEP = 0.025;      // a step is never finer than this many diameters: the flow rule keeps the density
const STRONG = 0.3;          // ... unless a stamp of this strength or more is big enough for its steps to show
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const rnd = new Float64Array(STAMP_DRAWS);

/** Faster means smaller, or bigger when the amount is negative. */
export function speedFactor(d, v) {
  return d >= 0 ? 1 - d * v : 1 + d * (1 - v);
}

/** 1 in the middle of a stroke of length L, down to (1 - amount) at its two ends. */
export function taperFactor(s, L, Lref, taper, amount) {
  if (!(L > 0) || !(amount > 0)) return 1;
  const a = taper.start > 0 ? clamp01(s / (taper.start * Lref)) : 1;
  const b = taper.end > 0 ? clamp01((L - s) / (taper.end * Lref)) : 1;
  return (1 - amount * (1 - a)) * (1 - amount * (1 - b));
}

/** The measured strength applied to one stamp: below 1 it thins the stamp, above 1 it acts like more passes. */
export function strengthen(alpha, fit) {
  return fit <= 1 ? alpha * fit : 1 - Math.pow(1 - Math.min(alpha, 0.98), fit);
}

/**
 * APPROXIMATION of wet mix. Wet paint pools where the hand is slow: up to 6 percent wider and somewhat
 * stronger. The soft edge that spreads behind the tip is drawn by the painter (halo). There is no water
 * simulation and no pick-up of colour already on the paper.
 */
export function soak(wet, v) {
  const slow = 1 - clamp01(v / 0.5);
  return { size: 1 + 0.06 * wet * slow, alpha: 1 + 0.6 * wet * slow };
}

/** The fixed facts of a stroke with this brush. Give L = Infinity for a stroke that is still being drawn. */
export function strokeSetup(model, L, cfg = {}) {
  const D0 = cfg.diameter || baseDiameter(model);
  return {
    D0, L, taper: model.taper, Lref: Math.min(L, C.TAPER_LEN_K * D0),
    seed: cfg.seed ?? 1, minStep: Math.max(C.MIN_STEP_U, cfg.minStepU || 0),
    // A thin stamp keeps the coarse step: cut any finer, its ink would be lost in the rounding of the canvas.
    fineStep: cfg.fineStepU && !model.stamp && strengthen(model.flow, model.fitAlpha) >= STRONG ? cfg.fineStepU : Infinity,
  };
}

/** One stamp at arc length s, from the pen's state q ({x, y, p, v, tilt, az, dir}). Returns {stamp or null, step}. */
export function stampAt(model, setup, q, s, index) {
  const { D0, L, Lref, taper } = setup;
  stampRandoms(setup.seed, index, rnd);
  const wet = model.wet > 0 ? soak(model.wet, q.v) : null;
  const size = dynamicsFactor(model.pressureSize, model.sizeCurve.at(q.p)) * speedFactor(model.speedSize, q.v)
    * (1 + model.tiltSize * q.tilt * C.TILT_SIZE_K) * taperFactor(s, L, Lref, taper, taper.size) * (wet ? wet.size : 1);
  const nominal = D0 * Math.max(0, size);
  const d = nominal * (1 - model.jitterSize * rnd[R.SIZE]);
  const opacity = dynamicsFactor(model.pressureOpacity, model.opacityCurve.at(q.p)) * speedFactor(model.speedOpacity, q.v)
    * (1 - model.tiltOpacity * q.tilt) * (1 - model.jitterOpacity * rnd[R.OPACITY])
    * taperFactor(s, L, Lref, taper, taper.opacity) * Math.max(0, 1 - model.falloff * s / (C.FALLOFF_LEN * Math.max(D0, 1)));
  const plain = Math.max(setup.minStep, MIN_STEP * nominal, C.SPACING_K * model.spacing * nominal);
  const step = Math.max(setup.minStep, Math.min(setup.fineStep, MIN_STEP * nominal), C.SPACING_K * model.spacing * nominal);
  if (!(d > 0.05) || !(opacity > 0)) return { stamp: null, step };

  let angle = model.shapeAngle;
  if (model.randomise) angle += rnd[R.RANDOMISE] * 2 * Math.PI;
  if (model.azimuth && q.tilt > 0.02) angle += q.az; else angle += model.rotation * q.dir;
  angle += (rnd[R.SCATTER] - 0.5) * 2 * Math.PI * model.scatter;
  const radius = model.jitter * C.JITTER_K * nominal * Math.sqrt(rnd[R.JITTER_RADIUS]);
  const around = rnd[R.JITTER_ANGLE] * 2 * Math.PI;
  const base = clamp01(strengthen(clamp01(opacity) * model.flow, model.fitAlpha) * (wet ? wet.alpha : 1));
  const keep = Math.min(1, step / (C.FLOW_REF_STEP * d));
  return {
    step,
    stamp: {
      part: step / plain,      // the share of a plain step, so the soft edge does not add up to more
      x: q.x + radius * Math.cos(around), y: q.y + radius * Math.sin(around), d, angle, s,
      alpha: base >= 1 || keep >= 1 ? base : 1 - Math.pow(1 - base, keep),
      dry: dryOf(model, q.p), sy: model.roundness, fx: model.flipX && rnd[R.FLIP_X] < 0.5, fy: model.flipY && rnd[R.FLIP_Y] < 0.5,
    },
  };
}

/** Every stamp of a finished path. cfg: {seed, minStepU, fineStepU (how far apart big stamps may lie, in U), diameter}. */
export function buildStamps(model, path, cfg = {}) {
  const L = path.length;
  const setup = strokeSetup(model, L, cfg);
  const stamps = [];
  const q = {};
  let s = 0;
  for (let index = 0; index < MAX_STAMPS; index += 1) {
    const { stamp, step } = stampAt(model, setup, sampleAt(path, s, q), s, index);
    if (stamp) stamps.push(stamp);
    s += step;
    if (!(L > 0) || s > L + 1e-9) break;
  }
  return { stamps, D0: setup.D0, length: L };
}

/**
 * A stroke that is still growing. add(q) takes the pen's next state, a short step from the last one, and
 * calls emit(stamp) for each stamp that falls on the way.
 */
export function growingStroke(model, cfg, emit) {
  const setup = strokeSetup(model, Infinity, cfg);
  let last = null;
  let s = 0;
  let next = 0;
  let index = 0;
  return {
    D0: setup.D0,
    add(q) {
      const from = last || q;
      const gap = Math.hypot(q.x - from.x, q.y - from.y);
      while (next <= s + gap) {
        const t = gap > 0 ? (next - s) / gap : 0;
        const at = {};
        for (const k of ['x', 'y', 'p', 'v', 'tilt', 'az', 'dir']) at[k] = from[k] + (q[k] - from[k]) * t;
        const { stamp, step } = stampAt(model, setup, at, next, index);
        index += 1;
        if (stamp) emit(stamp);
        next += step;
      }
      s += gap;
      last = { ...q };
    },
  };
}
