// Moves a planned stroke to any point between blank (0) and fully drawn (1). Pure: it only tells a painter what to do.
//
// Moving up lays the stamps from left to right. Moving down really erases: the brush's own stamps take the ink away
// from right to left. A thin or grainy brush cannot clear the paper in one pass, so a second pass follows a third of a
// stamp behind and wipes what is left. Turning round from erasing to drawing lays the stamps so far again on a clean
// sheet, so what is on the canvas at t, on the way up, never depends on what happened before.

import { pressAt } from './demo.js';

/** painter: {clear(), stamp(list), halo(list), erase(list), wipe(list), press([{stamp, press}])}. */
export function createPlayer(plan, painter) {
  const { stamps, length, lag } = plan;
  const total = stamps.length;
  const far = length > 0 ? lag / length : 0;
  let t = 0;
  let laid = 0;          // stamps on the canvas: 0 .. laid - 1
  let soaked = 0;        // stamps whose soft edge is on the canvas
  let wiped = 0;         // while erasing: stamps from this one on are wiped clean
  let erasing = false;

  // How many stamps lie at or before t.
  function countAt(at) {
    if (at <= 0) return 0;
    if (at >= 1) return total;
    let lo = 0; let hi = total;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (stamps[mid].s <= at * length) lo = mid + 1; else hi = mid; }
    return lo;
  }

  function layTo(count, at) {
    if (count > laid) { painter.stamp(stamps.slice(laid, count)); laid = count; }
    if (plan.wet > 0) {
      const edge = at >= 1 ? total : Math.min(laid, countAt(at - far));
      if (edge > soaked) { painter.halo(stamps.slice(soaked, edge)); soaked = edge; }
    }
  }

  return {
    get t() { return t; },
    get laid() { return laid; },
    get erasing() { return erasing; },
    seek(next) {
      const to = Math.min(1, Math.max(0, Number(next) || 0));
      if (to === t) return false;
      if (plan.row) {
        painter.press(stamps.map((stamp) => ({ stamp, press: pressAt(stamp, to) })).filter((p) => p.press > 0));
        laid = countAt(to);
        erasing = to < t;
        t = to;
        return true;
      }
      if (to > t) {
        if (erasing) {
          const again = laid;
          painter.clear();
          erasing = false; laid = 0; soaked = 0;
          layTo(again, t);
        }
        layTo(countAt(to), to);
      } else {
        if (!erasing) { erasing = true; wiped = laid; }
        const count = countAt(to);
        if (count < laid) { painter.erase(stamps.slice(count, laid).reverse()); laid = count; }
        const clean = to <= 0 ? 0 : Math.min(wiped, Math.max(count, countAt(to + far)));
        if (clean < wiped) { painter.wipe(stamps.slice(clean, wiped).reverse()); wiped = clean; }
        if (to <= 0) { painter.clear(); erasing = false; laid = 0; soaked = 0; }
      }
      t = to;
      return true;
    },
    /** The canvas was lost or resized: put the stroke back as it stood. */
    repaint() {
      painter.clear();
      const at = t;
      t = 0; laid = 0; soaked = 0; erasing = false;
      if (at > 0) this.seek(at);
    },
  };
}
