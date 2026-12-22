// Frame times over a sliding window: the average, the worst, and how many
// frames took longer than a 30-frames-a-second budget.
export function createMeter(windowMs = 5000) {
  let frames = []; // [time, duration]
  return {
    push(now, ms) {
      frames.push([now, ms]);
      const cut = now - windowMs;
      while (frames.length && frames[0][0] < cut) frames.shift();
    },
    reset() { frames = []; },
    read() {
      if (!frames.length) return { frames: 0, averageMs: 0, worstMs: 0, p95Ms: 0, fps: 0, over33: 0, spanMs: 0 };
      const ms = frames.map((f) => f[1]);
      const sum = ms.reduce((a, b) => a + b, 0);
      const sorted = [...ms].sort((a, b) => a - b);
      const r = (n) => Math.round(n * 10) / 10;
      return {
        frames: ms.length,
        averageMs: r(sum / ms.length),
        worstMs: r(sorted[sorted.length - 1]),
        p95Ms: r(sorted[Math.floor(sorted.length * 0.95)] ?? sorted[sorted.length - 1]),
        fps: r(1000 / (sum / ms.length)),
        over33: ms.filter((m) => m > 33.4).length,
        spanMs: Math.round(frames[frames.length - 1][0] - frames[0][0]),
      };
    },
  };
}
