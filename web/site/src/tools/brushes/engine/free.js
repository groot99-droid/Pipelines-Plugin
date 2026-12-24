// A visitor's own stroke, stamped as the pointer moves. Pure: it takes points in U and gives back stamps.

import { growingStroke } from './stamps.js';

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const FULL_SPEED = 6;             // U per millisecond that counts as speed 1 (the designer app's number)

/** Pressure of a hand whose device gives none: light when fast, firm when slow. */
export const pressureFromSpeed = (v) => 0.95 - 0.6 * clamp01(v);

/** point: {x, y, time (ms), pressure (0 to 1, or null when the device gives none), tilt, az}. */
export function createFree(model, cfg = {}) {
  let batch = [];
  const stroke = growingStroke(model, cfg, (stamp) => batch.push(stamp));
  let a = null;                   // the last raw point
  let mid = null;                 // the last point on the smoothed line
  let v = 0;
  let p = null;
  let dir = 0;

  const state = (x, y, point) => ({ x, y, p, v, tilt: point.tilt || 0, az: point.az || 0, dir });
  const flush = () => { const out = batch; batch = []; return out; };

  // A smooth bend from the last middle point, round the raw point, to the next middle point.
  function bend(to, point) {
    const n = Math.max(1, Math.ceil((Math.hypot(a.x - mid.x, a.y - mid.y) + Math.hypot(to.x - a.x, to.y - a.y)) / 3));
    for (let i = 1; i <= n; i += 1) {
      const t = i / n;
      const x = (1 - t) ** 2 * mid.x + 2 * t * (1 - t) * a.x + t * t * to.x;
      const y = (1 - t) ** 2 * mid.y + 2 * t * (1 - t) * a.y + t * t * to.y;
      stroke.add(state(x, y, point));
    }
    mid = to;
  }

  return {
    down(point) {
      a = point;
      mid = { x: point.x, y: point.y };
      p = point.pressure ?? pressureFromSpeed(0.45);
      // An ordinary brush waits for the first move, so it knows which way the stroke goes. A stamp lands at once.
      if (model.stamp) stroke.add(state(point.x, point.y, point));
      return flush();
    },
    move(point) {
      if (!a) return [];
      const far = Math.hypot(point.x - a.x, point.y - a.y);
      if (far < 1.5) return [];
      const now = clamp01(far / Math.max(1, point.time - a.time) / FULL_SPEED);
      v += (now - v) * 0.35;
      p += ((point.pressure ?? pressureFromSpeed(v * 2)) - p) * (point.pressure === null || point.pressure === undefined ? 0.25 : 0.7);
      dir = Math.atan2(point.y - a.y, point.x - a.x);
      bend({ x: (a.x + point.x) / 2, y: (a.y + point.y) / 2 }, point);
      a = point;
      return flush();
    },
    up() {
      if (!a) return [];
      // The last half step; or, for a tap that never moved, one stamp.
      stroke.add(state(a.x, a.y, a));
      a = null;
      return flush();
    },
  };
}
