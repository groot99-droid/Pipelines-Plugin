// The domain search and the stack search of the ui-design catalogue, carried over
// from the Python tool (search() and search_stack() in core.py) function by function.
// Pure functions: no DOM, no network, no clock. The same file runs in Node for the
// parity test and in the browser.
//
// Out of scope here, as in the brief: the automatic choice of a domain and the
// design-system generator.
import {
  DOMAINS, MAX_RESULTS, STACKS, STACK_COLS, STACK_CURRENT_VERSIONS, LEGACY_ONLY_STACKS, STACK_QUERY_NAMES,
  SEARCH_THRESHOLDS, STACK_THRESHOLD, NO_THRESHOLD, STYLE_IDENTITY_FIELDS, LANDING_IDENTITY_FIELDS,
  DOMAIN_QUERY_REWRITES, DOMAIN_KEYWORDS,
} from './config.js';
import { BM25, normalize, tokenize } from './bm25.js';
import { W, S, B, D, casefold, cmpTuple, cpCompare, cpLen, hasPySpace, pyInt, pyLower, pyStrip, reEscape } from './pytext.js';
import { ratio, ratioCeiling } from './difflib.js';

const text = (v) => (v === null || v === undefined || v === false || v === '' || v === 0 ? '' : String(v));

function validMaxResults(n) {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 20;
}

// ---- index cache: one fitted index per data file, column list and row filter ----
const indexCache = new WeakMap();

function getIndex(table, searchCols, ids, variant) {
  let perTable = indexCache.get(table);
  if (!perTable) indexCache.set(table, (perTable = new Map()));
  const key = `${searchCols.join('\u001f')}\u001e${variant}`;
  let index = perTable.get(key);
  if (!index) {
    const documents = ids.map((id) => searchCols.map((c) => table.cell(id, c)).join(' '));
    index = new BM25().fit(documents);
    perTable.set(key, index);
  }
  return index;
}

function queryCoverage(index, query) {
  const tokens = new Set(tokenize(query));
  if (!tokens.size) return 0.0;
  let known = 0;
  for (const t of tokens) if (index.has(t)) known++;
  return known / tokens.size;
}

const RE_ANY_WORD = new RegExp(`[${W}]`, 'u');

function containsPhrase(haystack, phrase) {
  if (RE_ANY_WORD.test(phrase)) {
    return new RegExp(`(?<![${W}])${reEscape(phrase)}(?![${W}])`, 'u').test(haystack);
  }
  return haystack.includes(phrase);
}

/** Add a replacement word for a routing word the domain's rows do not contain (_rewrite_query_for_domain). */
function rewriteQueryForDomain(query, domain, index) {
  if (!domain || !(domain in DOMAIN_KEYWORDS)) return [query, []];
  const normalized = normalize(pyLower(query));
  const rewrites = [];
  const replacements = [];
  for (const keyword of DOMAIN_KEYWORDS[domain]) {
    if (!containsPhrase(normalized, keyword)) continue;
    if (tokenize(keyword).some((t) => index.has(t))) continue;
    const replacement = (DOMAIN_QUERY_REWRITES[domain] || {})[keyword];
    if (replacement) {
      rewrites.push(`${keyword}->${replacement}`);
      replacements.push(replacement);
    }
  }
  if (!replacements.length) return [query, []];
  const uniq = (list) => [...new Set(list)].sort();
  return [`${query} ${uniq(replacements).join(' ')}`, uniq(rewrites)];
}

/** Rank the rows of one file and decide whether the best one is good enough (_search_csv_detailed). */
function searchDetailed(table, searchCols, query, maxResults, threshold, routingDomain, rowFilter, variant) {
  const all = table.rows.map((_, id) => id);
  if (!all.length) return { results: [], diag: { reason: 'empty-data' } };
  const ids = rowFilter ? all.filter(rowFilter) : all;
  if (!ids.length) return { results: [], diag: { reason: 'empty-data' } };

  const index = getIndex(table, searchCols, ids, variant);
  const [searchQuery, rewrites] = rewriteQueryForDomain(query, routingDomain, index);
  const ranked = index.score(searchQuery);
  const t = threshold || NO_THRESHOLD;
  const topScore = ranked.length ? ranked[0][1] : 0.0;
  const runnerUpScore = ranked.length > 1 ? ranked[1][1] : 0.0;
  const coverage = queryCoverage(index, searchQuery);
  const abstained = topScore <= t.minScore || coverage < t.minCoverage
    || (t.minMargin > 0 && topScore - runnerUpScore < t.minMargin);

  const results = [];
  if (!abstained) {
    for (const [idx, score] of ranked.slice(0, maxResults)) {
      if (score <= 0) continue;
      results.push({ id: ids[idx], score });
    }
  }
  let matched = 0;
  for (const [, score] of ranked) if (score > 0) matched++;
  return {
    results,
    index,
    diag: {
      searchQuery, rewrites, topScore, runnerUpScore, coverage, abstained, matched,
      reason: abstained ? 'low-confidence' : 'matched',
    },
  };
}

// ---- near words, offered when a search finds nothing ----
const SUGGEST_AT = 0.72;

function passesThreshold(index, query, t) {
  const ranked = index.score(query);
  const topScore = ranked.length ? ranked[0][1] : 0.0;
  const runnerUpScore = ranked.length > 1 ? ranked[1][1] : 0.0;
  return topScore > t.minScore && queryCoverage(index, query) >= t.minCoverage
    && (t.minMargin <= 0 || topScore - runnerUpScore >= t.minMargin);
}

/** How alike a word is to the nearest of the query's words. */
function nearest(queryChars, target) {
  let best = -1;
  for (const source of queryChars) {
    if (ratioCeiling(source.length, target.length) <= best) continue;
    const r = ratio(source, target);
    if (r > best) best = r;
  }
  return best;
}

/** Words of the list that are close to a query word and would themselves find something (_suggest_terms). */
function suggestTerms(index, query, threshold, limit = 6) {
  if (!index) return [];
  const queryTokens = new Set(tokenize(query));
  if (!queryTokens.size) return [];
  const queryChars = [...queryTokens].map((t) => Array.from(t));
  const candidates = [];
  for (const term of index.idf.keys()) {
    if (queryTokens.has(term)) continue;
    const chars = Array.from(term);
    if (!queryChars.some((q) => ratioCeiling(q.length, chars.length) >= SUGGEST_AT)) continue;
    const similarity = nearest(queryChars, chars);
    if (similarity >= SUGGEST_AT && (!threshold || passesThreshold(index, term, threshold))) {
      candidates.push([similarity, index.docFreqs.get(term) || 0, term]);
    }
  }
  candidates.sort((x, y) => y[0] - x[0] || y[1] - x[1] || cpCompare(x[2], y[2]));
  return candidates.slice(0, limit).map((c) => c[2]);
}

/** Whole names close to the query, so that a second try can be an exact one (_suggest_identities). */
function suggestIdentities(table, query, fields, limit = 6) {
  const queryTokens = new Set(tokenize(query));
  if (!queryTokens.size) return [];
  const queryChars = [...queryTokens].map((t) => Array.from(t));
  const asked = casefold(pyStrip(String(query)));
  const seen = new Set();
  const candidates = [];
  for (let id = 0; id < table.rows.length; id++) {
    for (const identity of rowIdentities(table, id, fields)) {
      const identityTokens = new Set(tokenize(identity));
      if (!identityTokens.size) continue;
      let similarity = -1;
      for (const target of identityTokens) {
        const r = nearest(queryChars, Array.from(target));
        if (r > similarity) similarity = r;
      }
      if (similarity >= SUGGEST_AT && casefold(identity) !== asked) {
        const key = `${similarity}\u001f${identityTokens.size}\u001f${identity}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push([similarity, identityTokens.size, identity]);
      }
    }
  }
  candidates.sort((x, y) => y[0] - x[0] || x[1] - y[1] || cpCompare(x[2], y[2]));
  return candidates.slice(0, limit).map((c) => c[2]);
}

// ---- identities: a style or a landing pattern asked for by its own name ----
function rowIdentities(table, id, fields) {
  const out = [];
  for (const field of fields) {
    const raw = table.cell(id, field);
    const values = field === 'Aliases' ? raw.split('|') : [raw];
    for (const v of values) {
      const s = pyStrip(v);
      if (s) out.push(s);
    }
  }
  return out;
}

const RE_WORDS = new RegExp(`[${W}]+`, 'gu');
const wordSet = (s) => new Set(s.match(RE_WORDS) || []);
const GENERIC_TOKENS = new Set(['app', 'design', 'interface', 'style', 'system', 'ui']);

/** A style named outright, or the one style whose whole name sits inside the query (_style_identity). */
function styleIdentity(table, query) {
  const folded = casefold(pyStrip(text(query)));
  const queryTokens = wordSet(normalize(folded));
  const candidates = [];
  for (let id = 0; id < table.rows.length; id++) {
    const identities = rowIdentities(table, id, STYLE_IDENTITY_FIELDS);
    if (identities.some((identity) => casefold(identity) === folded)) return id;
    for (const identity of identities) {
      const identityTokens = wordSet(normalize(casefold(identity)));
      if (!identityTokens.size) continue;
      let inside = true;
      let long = false;
      let distinctive = 0;
      for (const token of identityTokens) {
        if (!queryTokens.has(token)) { inside = false; break; }
        if (cpLen(token) >= 4) long = true;
        if (!GENERIC_TOKENS.has(token)) distinctive++;
      }
      if (inside && long) candidates.push([distinctive, identityTokens.size, cpLen(identity), id]);
    }
  }
  if (!candidates.length) return null;
  // Best first by the first two numbers; equal ones keep their order.
  candidates.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const best = candidates[0];
  const styleIds = new Map();
  for (const c of candidates) {
    if (c[0] === best[0] && c[1] === best[1] && c[2] === best[2]) styleIds.set(table.cell(c[3], 'Style ID'), c[3]);
  }
  return styleIds.size === 1 ? styleIds.values().next().value : null;
}

function exactRowIdentity(table, query, fields) {
  const folded = casefold(pyStrip(text(query)));
  const matches = [];
  for (let id = 0; id < table.rows.length; id++) {
    if (rowIdentities(table, id, fields).some((identity) => casefold(identity) === folded)) matches.push(id);
  }
  return matches.length === 1 ? matches[0] : null;
}

/** Follow a retired style to its parent or replacement (_style_search_destination). */
function styleSearchDestination(table, matched) {
  if (matched === null || table.cell(matched, 'Status') !== 'deprecated') return [matched, null];
  const findStyle = (styleId) => {
    for (let id = 0; id < table.rows.length; id++) if (table.cell(id, 'Style ID') === styleId) return id;
    return null;
  };
  const parentId = pyStrip(table.cell(matched, 'Parent Style ID'));
  if (parentId) return [findStyle(parentId), null];
  const domain = pyStrip(table.cell(matched, 'Replacement Domain'));
  const replacementId = pyStrip(table.cell(matched, 'Replacement ID'));
  if (domain === 'style' && replacementId) return [findStyle(replacementId), null];
  if (domain && replacementId) return [null, { domain, id: replacementId }];
  return [null, null];
}

function exactAnswer(key, value, query, id, reason) {
  return {
    [key]: value, query, count: 1, results: [{ id, score: null }], abstained: false, reason,
    searchQuery: query, rewrites: [], topScore: 0.0, runnerUpScore: 0.0, coverage: 1.0, matched: 1, redirect: null,
    suggestions: [],
  };
}

function answer(key, value, query, found, extra = {}) {
  const d = found.diag;
  return {
    [key]: value,
    query,
    count: found.results.length,
    results: found.results,
    abstained: Boolean(d.abstained),
    reason: d.reason,
    searchQuery: d.searchQuery ?? query,
    rewrites: d.rewrites ?? [],
    topScore: d.topScore ?? 0.0,
    runnerUpScore: d.runnerUpScore ?? 0.0,
    coverage: d.coverage ?? 0.0,
    matched: d.matched ?? 0,
    redirect: null,
    suggestions: [],
    ...extra,
  };
}

/**
 * Search one domain of the catalogue.
 * @param table  the domain's data file, wrapped by makeTable()
 * @returns { domain, query, count, results: [{ id, score }], abstained, reason, ... };
 *          "score" is null for a row found by its own name rather than by ranking.
 */
export function searchDomain(table, query, domain, maxResults = MAX_RESULTS) {
  if (!validMaxResults(maxResults)) return { error: 'max_results must be an integer from 1 to 20', domain };
  if (!(domain in DOMAINS)) return { error: `Unknown domain: ${domain}`, domain };
  query = String(query);
  const cfg = DOMAINS[domain];

  let exact = null;
  let redirect = null;
  if (domain === 'style') {
    [exact, redirect] = styleSearchDestination(table, styleIdentity(table, query));
  } else if (domain === 'landing') {
    exact = exactRowIdentity(table, query, LANDING_IDENTITY_FIELDS);
  }

  let out;
  let index = null;
  if (exact !== null) {
    out = exactAnswer('domain', domain, query, exact, 'exact-identity');
  } else if (redirect !== null) {
    out = answer('domain', domain, query, { results: [], diag: { abstained: true, reason: 'cross-domain-redirect' } }, { redirect });
  } else {
    const activeOnly = domain === 'style' ? (id) => table.cell(id, 'Status') === 'active' : null;
    const found = searchDetailed(
      table, cfg.searchCols, query, maxResults, SEARCH_THRESHOLDS[domain], domain,
      activeOnly, domain === 'style' ? 'active-only' : '',
    );
    index = found.index || null;
    out = answer('domain', domain, query, found);
  }

  if (domain === 'icons' && containsPhrase(normalize(pyLower(query)), 'lucide')) {
    out.results = [];
    out.count = 0;
    out.abstained = true;
    out.reason = 'unsupported-library';
  }
  if (!out.count) {
    out.suggestions = domain === 'landing'
      ? suggestIdentities(table, query, LANDING_IDENTITY_FIELDS)
      : suggestTerms(index, query, SEARCH_THRESHOLDS[domain]);
  }
  return out;
}

// ---- stacks ----
const RE_MIGRATION = new RegExp(`${B}(?:migrat[${W}]*|upgrad[${W}]*|replac[${W}]*|instead|modern|current)${B}`, 'u');
const RE_LEGACY = new RegExp(`${B}(?:legacy|deprecated)${B}`, 'u');
const RE_THREE_RELEASE = new RegExp(`${B}r(${D}+)${B}`, 'gu');
const RE_NEW_APP = new RegExp(`${B}(?:brand new|new)[${S}]+(?:app|application|project)${B}`, 'u');
const RE_SUCCESSOR = new RegExp(`${B}(?:prefer|choose|use)${B}[^\\n]*${B}new (?:apps?|projects?)${B}`, 'u');
const RE_BASE = new RegExp(`${B}base=([^;]+)`, 'u');
const versionPatterns = new Map();

function versionPattern(stack) {
  let re = versionPatterns.get(stack);
  if (!re) {
    const name = STACK_QUERY_NAMES[stack].replace(/\\s/g, `[${S}]`);
    re = new RegExp(
      `${B}(?:${name})[${S}]*(?:sdk|ui)?[${S}]*(?:[@(][${S}]*)?(?:v(?:ersion)?[${S}]*)?(${D}+)(?:\\.(${D}+))?[${S}]*\\)?`,
      'gu',
    );
    versionPatterns.set(stack, re);
  }
  return re;
}

/** Does the query ask for an older generation of the stack (_stack_query_requests_legacy)? */
function stackQueryRequestsLegacy(query, stack) {
  const normalized = normalize(casefold(text(query)));
  if (LEGACY_ONLY_STACKS.includes(stack)) return true;

  const current = STACK_CURRENT_VERSIONS[stack];
  if (current !== undefined && STACK_QUERY_NAMES[stack] !== undefined) {
    const requested = [];
    for (const m of normalized.matchAll(versionPattern(stack))) {
      requested.push([m[1], m[2]].filter((v) => v !== undefined).map(pyInt));
    }
    if (stack === 'threejs') {
      for (const m of normalized.matchAll(RE_THREE_RELEASE)) requested.push([0n, pyInt(m[1])]);
    }
    const migrationIntent = RE_MIGRATION.test(normalized);
    if (requested.length) {
      if (migrationIntent && requested.some((r) => cmpTuple(r, current.slice(0, r.length)) >= 0)) return false;
      return requested.every((r) => cmpTuple(r, current.slice(0, r.length)) < 0);
    }
  }
  if (RE_MIGRATION.test(normalized)) return false;
  return RE_LEGACY.test(normalized);
}

/** Pick one generation of a stack's rows to search (_stack_row_filter). */
function stackRowFilter(table, query, stack) {
  const status = (id) => (table.has('Status') ? table.cell(id, 'Status') : 'unverified');
  const statuses = new Set(table.rows.map((_, id) => status(id)));
  const hasLegacy = statuses.has('deprecated');
  const requestsLegacy = stackQueryRequestsLegacy(query, stack);
  let statusFilter;
  let variant;
  if (hasLegacy && requestsLegacy) {
    statusFilter = (id) => status(id) === 'deprecated';
    variant = 'legacy-only';
  } else if (requestsLegacy && stack in STACK_CURRENT_VERSIONS) {
    return [() => false, 'legacy-unavailable'];
  } else if (statuses.has('active')) {
    statusFilter = (id) => status(id) === 'active';
    variant = 'current-only';
  } else {
    statusFilter = (id) => status(id) !== 'deprecated';
    variant = 'non-legacy';
  }

  if (stack !== 'shadcn') return [statusFilter, variant];
  const normalized = normalize(casefold(text(query)));
  let requestedBase;
  if (normalized.includes('base ui')) requestedBase = 'base';
  else if (normalized.includes('react aria')) requestedBase = 'aria';
  else if (normalized.includes('radix') || normalized.includes('aschild')) requestedBase = 'radix';
  else return [statusFilter, variant];

  const matchesBase = (id) => {
    const m = RE_BASE.exec(casefold(table.cell(id, 'Applies To')));
    const bases = m ? m[1].split('|') : [];
    return statusFilter(id) && bases.includes(requestedBase);
  };
  return [matchesBase, `${variant};base=${requestedBase}`];
}

/** One row that holds the query as a whole identifier, such as an API name (_exact_stack_identifier). */
function exactStackIdentifier(table, query, rowFilter) {
  const identifier = pyStrip(text(query));
  if (cpLen(identifier) < 6 || hasPySpace(identifier)) return null;
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${reEscape(identifier)}(?![A-Za-z0-9_])`, 'iu');
  const fields = ['Guideline', 'Description', 'Do', "Don't", 'Code Good', 'Code Bad'];
  const matches = [];
  for (let id = 0; id < table.rows.length; id++) {
    if (rowFilter(id) && fields.some((f) => pattern.test(table.cell(id, f)))) matches.push(id);
  }
  return matches.length === 1 ? matches[0] : null;
}

/** On a legacy-only stack, a query about a new app gets the row that names the successor. */
function legacySuccessorGuidance(table, query, stack, rowFilter) {
  const normalized = normalize(casefold(text(query)));
  if (!LEGACY_ONLY_STACKS.includes(stack) || !RE_NEW_APP.test(normalized)) return null;
  const matches = [];
  for (let id = 0; id < table.rows.length; id++) {
    const joined = casefold(['Guideline', 'Description', 'Do'].map((f) => table.cell(id, f)).join(' '));
    if (rowFilter(id) && RE_SUCCESSOR.test(joined)) matches.push(id);
  }
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Search the guidelines of one stack.
 * @param table  the stack's data file, wrapped by makeTable()
 */
export function searchStack(table, query, stack, maxResults = MAX_RESULTS) {
  if (!validMaxResults(maxResults)) return { error: 'max_results must be an integer from 1 to 20', stack };
  if (!STACKS.includes(stack)) return { error: `Unknown stack: ${stack}. Available: ${STACKS.join(', ')}` };
  query = String(query);

  const [rowFilter, variant] = stackRowFilter(table, query, stack);
  const threshold = variant === 'legacy-only' ? NO_THRESHOLD : STACK_THRESHOLD;
  let exact = legacySuccessorGuidance(table, query, stack, rowFilter);
  if (exact === null) exact = exactStackIdentifier(table, query, rowFilter);
  if (exact !== null) return { ...exactAnswer('stack', stack, query, exact, 'exact-identifier'), domain: 'stack' };
  const found = searchDetailed(table, STACK_COLS.searchCols, query, maxResults, threshold, null, rowFilter, variant);
  const out = { ...answer('stack', stack, query, found), domain: 'stack' };
  if (!out.count) out.suggestions = suggestTerms(found.index || null, query, threshold);
  return out;
}

// ---- for this page only ----
// The command-line tool gives no rows when its best one is under the floor. This page shows the nearest ones too,
// apart from the results and labelled as weak. These two functions add to the answers above and change none of them.

/** The nearest rows of a search that found no confident match: [{ id, score }], none when no word of it is in the list. */
export function weakMatches(table, query, domain, stack, maxResults = MAX_RESULTS) {
  query = String(query);
  if (domain === 'stack') {
    const [rowFilter, variant] = stackRowFilter(table, query, stack);
    return searchDetailed(table, STACK_COLS.searchCols, query, maxResults, NO_THRESHOLD, null, rowFilter, variant).results;
  }
  const activeOnly = domain === 'style' ? (id) => table.cell(id, 'Status') === 'active' : null;
  return searchDetailed(
    table, DOMAINS[domain].searchCols, query, maxResults, NO_THRESHOLD, domain,
    activeOnly, domain === 'style' ? 'active-only' : '',
  ).results;
}

/**
 * The best row of another list, when that list is worth a look: it gives a confident match, and the row holds every
 * word of the query. Some lists have no floor, so the first alone would offer them for any common word. Else null.
 */
export function goodElsewhere(table, query, domain) {
  const found = searchDomain(table, query, domain, 1);
  if (found.error || !found.count) return null;
  const { id } = found.results[0];
  const words = new Set(tokenize(DOMAINS[domain].searchCols.map((c) => table.cell(id, c)).join(' ')));
  return tokenize(found.query).every((w) => words.has(w)) ? id : null;
}
