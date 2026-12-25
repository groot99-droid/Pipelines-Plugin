// Ported from brushes/app/js/engine/path.js in this repository (the same owner).
// Changed here: only the S-curve and the single tap are kept; the pressure and speed of the page's own test
// stroke are new (demoStroke); a drawn stroke is stamped as it grows, in free.js.
//
// A path is a line sampled every U along its length, each sample with the pressure p (0 to 1), speed v (0 to 1),
// tilt, pen direction az and the direction of travel.

export const VIEW_W = 1060;
export const VIEW_H = 324;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Pressure and speed of the hand as they read in Procreate's own stroke pictures (measured on the pictures' thickness). */
export const PICTURE_HAND = {
  pressure: (u) => Math.max(0.02, Math.pow(Math.sin(Math.PI * clamp01(u)), 1.4)),
  speed: (u) => 0.12 + 0.18 * Math.pow(Math.sin(Math.PI * clamp01(u)), 0.8),
};

/** The hand of the page's stroke: a light start, a slow and heavy middle, a fast flick out. */
export const DEMO_HAND = {
  pressure: (u) => Math.max(0.02, Math.pow(smooth(-0.02, 0.42, u), 1.15) * (1 - Math.pow(smooth(0.66, 1.02, u), 1.2))),
  speed: (u) => 0.3 - 0.18 * smooth(0, 0.4, u) + 0.68 * Math.pow(smooth(0.58, 1, u), 1.5),
};

function resample(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i += 1) cum.push(cum[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  const length = cum[cum.length - 1];
  const n = Math.max(2, Math.floor(length) + 1);
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  let j = 0;
  for (let i = 0; i < n; i += 1) {
    const s = length * i / (n - 1);
    while (j < cum.length - 2 && cum[j + 1] < s) j += 1;
    const t = (s - cum[j]) / (cum[j + 1] - cum[j] || 1);
    xs[i] = points[j][0] + (points[j + 1][0] - points[j][0]) * t;
    ys[i] = points[j][1] + (points[j + 1][1] - points[j][1]) * t;
  }
  return { xs, ys, n, length };
}

/** The S-curve of Procreate's stroke pictures (measured), centred in a view `height` U tall. A tall view gets a deeper curve. */
export function sCurve({ height = VIEW_H, tall = false, hand = PICTURE_HAND } = {}) {
  // In a view lower than a stroke picture the curve is flatter and lies in the middle, so the stroke keeps clear of the frame.
  const low = height < VIEW_H;
  const amp = tall ? Math.max(28.8, height * 0.16) : 28.8 * Math.min(1, height / VIEW_H);
  const mid = height / 2 + (tall || low ? 0 : 17.2);
  const points = [];
  for (let x = 87; x <= 975; x += 2) points.push([x, mid + amp * Math.sin(2 * Math.PI * (x - 55) / 1050)]);
  const { xs, ys, n, length } = resample(points);
  const make = (f) => Float32Array.from({ length: n }, (_, i) => f(i / (n - 1), i));
  const dir = make((u, i) => Math.atan2(ys[Math.min(n - 1, i + 1)] - ys[Math.max(0, i - 1)], xs[Math.min(n - 1, i + 1)] - xs[Math.max(0, i - 1)]));
  return { n, length, xs, ys, dir, p: make(hand.pressure), v: make(hand.speed), tilt: make(() => 0), az: make(() => 0) };
}

/** One press of the brush in the middle. */
export function tap({ height = VIEW_H } = {}) {
  const one = (v) => new Float32Array([v]);
  return { n: 1, length: 0, xs: one(VIEW_W / 2), ys: one(height / 2), dir: one(0), p: one(1), v: one(0), tilt: one(0), az: one(0) };
}

/** Read the path at arc length s into out. */
export function sampleAt(path, s, out) {
  const f = path.length > 0 ? clamp01(s / path.length) * (path.n - 1) : 0;
  const i = Math.floor(f);
  const j = Math.min(path.n - 1, i + 1);
  const t = f - i;
  const mix = (a) => a[i] + (a[j] - a[i]) * t;
  out.x = mix(path.xs); out.y = mix(path.ys); out.p = mix(path.p); out.v = mix(path.v);
  out.tilt = mix(path.tilt); out.az = mix(path.az); out.dir = mix(path.dir);
  return out;
}

/** How far along the stroke (0 to 1) the hand is after each share of the time, from its own speed: the pen really is slow where v is low. */
export function timing(path) {
  const N = 200;
  const at = new Float32Array(N + 1);
  const time = new Float32Array(path.n);
  for (let i = 1; i < path.n; i += 1) time[i] = time[i - 1] + 1 / (0.1 + path.v[i]);
  const total = time[path.n - 1] || 1;
  let j = 0;
  for (let k = 0; k <= N; k += 1) {
    while (j < path.n - 2 && time[j + 1] < total * k / N) j += 1;
    at[k] = path.n > 1 ? clamp01((j + (total * k / N - time[j]) / (time[j + 1] - time[j])) / (path.n - 1)) : k / N;
  }
  const read = (a, x) => { const f = clamp01(x) * N; const i = Math.min(N - 1, Math.floor(f)); return a[i] + (a[i + 1] - a[i]) * (f - i); };
  return {
    lengthAt: (time01) => read(at, time01),
    timeAt(length01) {
      let lo = 0; let hi = 1;
      for (let i = 0; i < 24; i += 1) { const mid = (lo + hi) / 2; if (read(at, mid) < length01) lo = mid; else hi = mid; }
      return (lo + hi) / 2;
    },
  };
}
