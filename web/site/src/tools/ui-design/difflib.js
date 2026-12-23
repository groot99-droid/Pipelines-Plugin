// The similarity ratio of Python's difflib.SequenceMatcher, which the catalogue tool
// uses to offer near words when a search finds nothing. Only what the tool needs:
// ratio() of two short strings, with no junk rule (difflib's automatic junk rule
// starts at 200 characters; a word is never that long, and longer text is not sent here).

/** Total length of the matching blocks of a and b (arrays of characters). */
function matches(a, b) {
  const b2j = new Map();
  for (let j = 0; j < b.length; j++) {
    const list = b2j.get(b[j]);
    if (list) list.push(j); else b2j.set(b[j], [j]);
  }
  let total = 0;
  const queue = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    // The longest block; of equal ones the earliest in a, then the earliest in b.
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const next = new Map();
      const places = b2j.get(a[i]);
      if (places) {
        for (const j of places) {
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j2len.get(j - 1) || 0) + 1;
          next.set(j, k);
          if (k > bestsize) {
            besti = i - k + 1;
            bestj = j - k + 1;
            bestsize = k;
          }
        }
      }
      j2len = next;
    }
    if (bestsize) {
      total += bestsize;
      if (alo < besti && blo < bestj) queue.push([alo, besti, blo, bestj]);
      if (besti + bestsize < ahi && bestj + bestsize < bhi) queue.push([besti + bestsize, ahi, bestj + bestsize, bhi]);
    }
  }
  return total;
}

/** SequenceMatcher(None, a, b).ratio() for two arrays of characters. */
export function ratio(a, b) {
  const length = a.length + b.length;
  if (length >= 400) throw new Error('ratio() is for short strings only');
  return length ? (2.0 * matches(a, b)) / length : 1.0;
}

/** The most ratio() could be for these lengths; used to skip hopeless pairs without changing any result. */
export function ratioCeiling(la, lb) {
  const length = la + lb;
  return length ? (2.0 * Math.min(la, lb)) / length : 1.0;
}
