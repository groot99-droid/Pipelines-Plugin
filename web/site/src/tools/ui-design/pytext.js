// Text handling that behaves as Python's does, because the catalogue search was
// written in Python and its ranking depends on these details.
//
//   \w in Python is every Unicode letter and number plus "_"; in JavaScript it is ASCII only.
//   \s, str.split() and str.strip() in Python use Python's own list of white space.
//   str.casefold() has no JavaScript equal; the table in casefold-table.js fills the gap.
//   len() counts characters (code points), not UTF-16 units.
//
// Known limit: Python and the browser may carry different Unicode versions, so a
// letter added to Unicode after Python's version can be treated differently.
import { CASEFOLD_SOURCE } from './casefold-table.js';

/** Inside a character class: Python's \w. */
export const W = '\\p{L}\\p{N}_';
/** Inside a character class: Python's \s (what str.isspace() accepts). */
export const S = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
/** Python's \b: the place between a word character and anything else. */
export const B = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;
/** Python's \d: any Unicode decimal digit. */
export const D = '\\p{Nd}';

const RE_SPACE_RUN = new RegExp(`[${S}]+`, 'u');
const RE_STRIP = new RegExp(`^[${S}]+|[${S}]+$`, 'gu');
const RE_HAS_SPACE = new RegExp(`[${S}]`, 'u');
const RE_ND = /\p{Nd}/u;

/** str.split() with no argument. */
export function pySplit(s) {
  return s.split(RE_SPACE_RUN).filter((p) => p !== '');
}

/** str.strip() with no argument. */
export function pyStrip(s) {
  return s.replace(RE_STRIP, '');
}

export function hasPySpace(s) {
  return RE_HAS_SPACE.test(s);
}

/** len(): the number of code points. */
export function cpLen(s) {
  let n = 0;
  for (const _ of s) n++; // eslint-disable-line no-unused-vars
  return n;
}

/** str.lower(). JavaScript applies the same full mapping, final sigma included. */
export function pyLower(s) {
  return s.toLowerCase();
}

let foldTable = null;
function table() {
  if (!foldTable) {
    foldTable = new Map();
    for (const entry of CASEFOLD_SOURCE.split(' ')) {
      const [cp, to] = entry.split('=');
      foldTable.set(parseInt(cp, 16), String.fromCodePoint(...to.split('+').map((h) => parseInt(h, 16))));
    }
  }
  return foldTable;
}

/** str.casefold(): folded one character at a time, with no regard to what stands beside it. */
export function casefold(s) {
  const t = table();
  let out = '';
  let plain = true;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x7f) { plain = false; break; }
  }
  if (plain) return s.toLowerCase();
  for (const ch of s) {
    const folded = t.get(ch.codePointAt(0));
    out += folded !== undefined ? folded : ch.toLowerCase();
  }
  return out;
}

/** re.escape() for a pattern compiled with the "u" flag: only syntax characters may be escaped. */
export function reEscape(s) {
  return s.replace(/[\\^$.*+?()[\]{}|/-]/g, (c) => (c === '-' ? '\\x2d' : `\\${c}`));
}

/** int() of a run of Unicode decimal digits, as a BigInt (Python integers have no upper limit). */
export function pyInt(digits) {
  let ascii = '';
  for (const ch of digits) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x30 && cp <= 0x39) { ascii += ch; continue; }
    // Every block of decimal digits in Unicode runs zero to nine in order, and blocks
    // that touch are whole tens, so the digit's value is its distance from the block start.
    let back = 0;
    while (cp - back - 1 >= 0 && RE_ND.test(String.fromCodePoint(cp - back - 1))) back++;
    ascii += String(back % 10);
  }
  return BigInt(ascii);
}

/** Compare two version tuples the way Python compares tuples. Returns -1, 0 or 1. */
export function cmpTuple(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = BigInt(a[i]);
    const y = BigInt(b[i]);
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

/** Order two strings as Python does: by code point, not by UTF-16 unit. */
export function cpCompare(a, b) {
  if (a === b) return 0;
  const x = Array.from(a);
  const y = Array.from(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d < 0 ? -1 : 1;
  }
  return x.length < y.length ? -1 : x.length > y.length ? 1 : 0;
}
