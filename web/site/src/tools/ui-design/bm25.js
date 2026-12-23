// The tokeniser and the BM25 ranking of the catalogue search (class BM25 in core.py).
// k1 = 1.5, b = 0.75. The arithmetic is written in the same order as the tool's so
// that scores agree to the last digits.
import { STOPWORDS, SYNONYMS } from './config.js';
import { W, cpLen, pyLower, reEscape } from './pytext.js';

// Longest variant first, each replaced only where it stands as a whole word.
const SYNONYM_PATTERNS = Object.entries(SYNONYMS)
  .map(([variant, canonical], order) => ({ variant, canonical, order }))
  .sort((a, b) => b.variant.length - a.variant.length || a.order - b.order)
  .map(({ variant, canonical }) => [new RegExp(`(?<![${W}])${reEscape(variant)}(?![${W}])`, 'giu'), canonical]);

/** Fold spelling variants to one form (_normalize). */
export function normalize(text) {
  let out = String(text);
  for (const [pattern, canonical] of SYNONYM_PATTERNS) out = out.replace(pattern, () => canonical);
  return out;
}

const NOT_WORD = new RegExp(`[^${W}]`, 'gu');

/** Lower case, fold variants, drop punctuation, split, drop one-letter words and stop words. */
export function tokenize(text) {
  const clean = normalize(pyLower(String(text))).replace(NOT_WORD, ' ');
  const out = [];
  for (const w of clean.split(' ')) {
    if (w === '' || STOPWORDS.has(w)) continue;
    if (w.length < 2 || (w.length === 2 && cpLen(w) < 2)) continue;
    out.push(w);
  }
  return out;
}

export class BM25 {
  constructor(k1 = 1.5, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.N = 0;
    this.docLengths = [];
    this.avgdl = 0;
    this.idf = new Map();
    this.docFreqs = new Map();
    this.termFreqs = [];
  }

  fit(documents) {
    const corpus = documents.map((doc) => tokenize(doc));
    this.N = corpus.length;
    if (this.N === 0) return this;
    this.docLengths = corpus.map((doc) => doc.length);
    let total = 0;
    for (const n of this.docLengths) total += n;
    this.avgdl = total / this.N || 1.0;
    for (const doc of corpus) {
      const tf = new Map();
      for (const word of doc) tf.set(word, (tf.get(word) || 0) + 1);
      this.termFreqs.push(tf);
      for (const word of tf.keys()) this.docFreqs.set(word, (this.docFreqs.get(word) || 0) + 1);
    }
    for (const [word, freq] of this.docFreqs) {
      this.idf.set(word, Math.log((this.N - freq + 0.5) / (freq + 0.5) + 1));
    }
    return this;
  }

  /** Every document with its score, best first; equal scores keep the order of the rows. */
  score(query) {
    const queryTokens = tokenize(query);
    const scores = new Array(this.N);
    for (let idx = 0; idx < this.N; idx++) {
      let score = 0;
      const docLen = this.docLengths[idx];
      const termFreqs = this.termFreqs[idx];
      for (const token of queryTokens) {
        const idf = this.idf.get(token);
        if (idf === undefined) continue;
        const tf = termFreqs.get(token) || 0;
        const numerator = tf * (this.k1 + 1);
        const denominator = tf + this.k1 * (1 - this.b + (this.b * docLen) / this.avgdl);
        score += (idf * numerator) / denominator;
      }
      scores[idx] = [idx, score];
    }
    return scores.sort((x, y) => y[1] - x[1]);
  }

  has(term) {
    return this.idf.has(term);
  }
}
