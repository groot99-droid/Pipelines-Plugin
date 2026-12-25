// The stroke the page plays, as plain data. Pure.
//
// An ordinary brush draws the S-curve of Procreate's stroke pictures with a hand that starts light, is slow and heavy
// in the middle and flicks out. A stamp brush (its file says it shows one stamp) presses a row of stamps instead.

import { baseDiameter } from './model.js';
import { DEMO_HAND, VIEW_H, VIEW_W, sCurve, timing } from './path.js';
import { buildStamps, stampAt, strokeSetup } from './stamps.js';

const WHOLE = { x: 0.5, y: 0.5, w: 1, h: 1 };

/** The brush's diameter in a view `height` U tall: its own size, or less in a view that is lower than a stroke picture. */
export const fittedDiameter = (model, height) => baseDiameter(model) * Math.min(1, height / VIEW_H);

/** cfg: {height (of the view, in U), tall, seed, minStepU, extent (where the ink sits in the shape, 0 to 1)}. */
export function planDemo(model, cfg = {}) {
  const height = cfg.height || VIEW_H;
  if (model.stamp) return planRow(model, height, cfg);
  const path = sCurve({ height, tall: cfg.tall, hand: DEMO_HAND });
  const { stamps, D0, length } = buildStamps(model, path, { ...cfg, diameter: fittedDiameter(model, height) });
  return { row: false, stamps, D0, length, lag: Math.min(0.32 * D0, 40), timing: timing(path), wet: model.wet };
}

function planRow(model, height, cfg) {
  const box = cfg.extent || WHOLE;
  let D0 = baseDiameter(model);
  // As big as in the brush's own picture, but never so big that a row does not fit.
  D0 *= Math.min(1, 250 / (box.w * D0), 0.76 * height / (box.h * D0));
  D0 *= Math.max(1, 80 / (Math.max(box.w, box.h) * D0));
  const wide = box.w * D0;
  const room = VIEW_W - 60 - wide;
  const count = Math.max(1, Math.min(5, Math.floor(room / Math.max(wide * 1.2, 150)) + 1));
  const gap = count > 1 ? Math.min(room / (count - 1), Math.max(wide * 1.45, 190)) : 0;
  const setup = strokeSetup(model, 0, { ...cfg, diameter: D0 });
  const stamps = [];
  for (let i = 0; i < count; i += 1) {
    const x = VIEW_W / 2 + (i - (count - 1) / 2) * gap - (box.x - 0.5) * D0;
    const y = height / 2 - (box.y - 0.5) * D0;
    const { stamp } = stampAt(model, setup, { x, y, p: 1, v: 0, tilt: 0, az: 0, dir: 0 }, 0, i);
    if (stamp) stamps.push({ ...stamp, s: i / count, until: (i + 0.75) / count });
  }
  const even = { lengthAt: (t) => t, timeAt: (t) => t };
  return { row: true, stamps, D0, length: 1, lag: 0, timing: even, wet: 0 };
}

/** How far one stamp of a row is pressed at t: 0 not yet, 1 fully. */
export function pressAt(stamp, t) {
  const f = Math.min(1, Math.max(0, (t - stamp.s) / (stamp.until - stamp.s)));
  return f * f * (3 - 2 * f);
}
