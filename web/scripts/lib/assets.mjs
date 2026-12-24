// The rules for the asset index (assets.json): what is refused, what is left out, and what the library page needs.
import { LOCAL_PATH, STILLS_HOSTS, neverListed } from './common.mjs';
import { plainAddress } from './blends.mjs';

export const KINDS = ['model', 'hdri', 'texture'];
/** A list shorter than this is a mistake, not a library. */
export const LEAST = 1000;
/** The licences the page can explain. A new one is refused until somebody has read it and added it here. */
export const OWN = "owner's own";
export const POLY_HAVEN = 'CC0 1.0';
export const SMITHSONIAN = 'CC0, Smithsonian Open Access';
export const LICENCES = [OWN, POLY_HAVEN, SMITHSONIAN];

/** The held project, however it is written: "Man eater", "man-eater/bunk-bed", "ManEater". */
export const HELD_PROJECT = /man[\W_]*eater/i;
/** An asset's page on polyhaven.com, the one outside site an entry may link to. */
const ASSET_PAGE = /^https:\/\/polyhaven\.com\/a\/[A-Za-z0-9_-]+$/;
/** An id is also a file name: letters, digits, dot, dash and underscore, in parts divided by "/". */
const ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

/** Why an entry is not shown, in the order they are asked. An entry can have more than one. */
export const REASONS = {
  hidden: 'marked "hide"',
  still: 'no still',
  nsfw: 'marked "nsfw"',
  flag: 'carries a "flag"',
  project: 'of the held project',
  name: 'a file name the site never lists',
  hold: 'named in assets-hold.json',
  twice: 'the same Poly Haven asset, listed on two shelves under one id',
};

const words = (e) => [e.group, e.project, e.id, e.title, e.path, e.still, e.link, ...(Array.isArray(e.tags) ? e.tags : [])];
function whyNot(e, onHold) {
  const out = [];
  if (e.hide) out.push('hidden');
  if (e.still === null) out.push('still');
  if (e.nsfw) out.push('nsfw');
  if (e.flag) out.push('flag');
  if (words(e).some((w) => typeof w === 'string' && HELD_PROJECT.test(w))) out.push('project');
  if ([e.id, e.path, e.still].some((w) => typeof w === 'string' && neverListed(w))) out.push('name');
  if (onHold.has(`${e.kind}/${e.id}`)) out.push('hold');
  return out;
}

const text = (v, most) => typeof v === 'string' && v.trim().length > 0 && v.length <= most;
const texts = (v, most) => Array.isArray(v) && v.every((x) => text(x, most));
const whole = (n) => Number.isSafeInteger(n) && n > 0;

// Pages show the owner's own work first, then the Smithsonian scans, then Poly Haven.
const rank = (e) => KINDS.indexOf(e.kind) * LICENCES.length + [OWN, SMITHSONIAN, POLY_HAVEN].indexOf(e.licence);
const by = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Checks an index. Returns the reasons to refuse it, the rows to show, and what was left out:
 * left[reason] = { first: entries that fell out for this reason, all: every entry it is true of }.
 */
export function checkAssets(doc, { hold = [] } = {}) {
  const reasons = [];
  const left = Object.fromEntries(Object.keys(REASONS).map((k) => [k, { first: 0, all: 0 }]));
  const notes = { renamed: [], credited: 0, uncredited: [] };
  const none = { reasons, rows: [], left, notes };
  if (!Array.isArray(doc?.assets)) { reasons.push('no "assets" list'); return none; }
  if (doc.assets.length < LEAST) reasons.push(`only ${doc.assets.length} entries: a whole index has at least ${LEAST}`);

  // A path from someone's machine is reported by place, never quoted.
  (function walk(v, where) {
    if (typeof v === 'string') { if (LOCAL_PATH.test(v)) reasons.push(`${where}: a path from someone's machine (drive letter or user folder)`); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, where === 'file.assets' ? `entry ${i + 1}` : where));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (LOCAL_PATH.test(k)) reasons.push(`${where}: a field name holds a path from someone's machine`);
      else walk(x, where.startsWith('entry ') ? `${where}, ${k}` : `${where}.${k}`);
    }
  })(doc, 'file');
  // With such a path in it, nothing else of the file is printed.
  if (reasons.length) return none;

  // Every entry is checked whole, also one that is left out below: one bad entry makes the list suspect.
  const seen = new Map(); // kind/id -> entries
  const lower = new Map();
  for (const [i, e] of doc.assets.entries()) {
    const at = `entry ${i + 1}`;
    if (!e || typeof e !== 'object') { reasons.push(`${at}: not an entry`); continue; }
    if (!text(e.id, 160) || !ID.test(e.id)) { reasons.push(`${at}: the id is missing or could not be a file name`); continue; }
    const bad = (why) => reasons.push(`${at}, ${e.id}: ${why}`);
    if (!KINDS.includes(e.kind)) { bad('the kind is not model, hdri or texture'); continue; }
    if (e.still !== null && !plainAddress(e.still)) bad(`the still is not a plain https address in ${STILLS_HOSTS.map((h) => h.split('/').pop()).join(' or ')}`);
    if (e.link !== undefined && !(typeof e.link === 'string' && ASSET_PAGE.test(e.link))) bad('the link is not the page of an asset on polyhaven.com');
    if (!text(e.title, 200) || !text(e.project, 80) || !text(e.group, 80)) bad('title, project or group is missing or too long');
    if (!LICENCES.includes(e.licence)) bad('a licence the page does not know');
    if ((e.link !== undefined) !== (e.licence === POLY_HAVEN)) bad('the licence and the Poly Haven link do not agree');
    if (!texts(e.authors, 80) || !texts(e.tags, 80)) bad('authors and tags are not lists of short words');
    if (e.still !== null && !(whole(e.width) && whole(e.height))) bad('the still has no width and height');
    if (e.triangles !== undefined && !whole(e.triangles)) bad('triangles is not a whole number');
    if (e.size_m !== undefined && !(Array.isArray(e.size_m) && e.size_m.length === 3 && e.size_m.every((n) => Number.isFinite(n) && n >= 0))) bad('size_m is not three numbers');
    const key = `${e.kind}/${e.id}`;
    const low = key.toLowerCase();
    if (lower.has(low) && lower.get(low) !== key) bad('differs from another id only in capitals, so both would be one file');
    lower.set(low, key);
    seen.set(key, [...(seen.get(key) ?? []), e]);
  }

  // An id that comes twice within a kind is refused. The index is put together from shelves ("source") that number their
  // own things, so two cases are not a mistake, and only across shelves: the same Poly Haven asset on both, which is
  // shown once; and two things that share a name, where the second gets its shelf added to its id.
  const twice = new Set();
  const ids = new Map();
  for (const [key, list] of seen) {
    if (list.length === 1) { ids.set(list[0], list[0].id); continue; }
    const shelves = new Set(list.map((e) => e.source));
    if (shelves.size !== list.length || ![...shelves].every((s) => /^[a-z]+$/.test(s ?? ''))) { reasons.push(`listed twice: ${key}`); continue; }
    const [first, ...rest] = [...list].sort((a, b) => (b.source === 'polyhaven') - (a.source === 'polyhaven') || by(a.source, b.source));
    ids.set(first, first.id);
    for (const e of rest) {
      if (e.link && e.link === first.link) {
        if (e.triangles === first.triangles) twice.add(e);
        else reasons.push(`listed twice: ${key}, with another triangle count the second time`);
        continue;
      }
      const id = `${e.id}--${e.source}`;
      if (seen.has(`${e.kind}/${id}`)) { reasons.push(`listed twice: ${key}`); continue; }
      ids.set(e, id);
      notes.renamed.push(`${key} (${e.project}) as ${id}`);
    }
  }

  const onHold = new Set(hold.map((h) => `${h.kind}/${h.id}`));
  for (const k of onHold) if (!seen.has(k)) reasons.push(`the hold list names ${k}, which is not in the index`);
  if (reasons.length) return { ...none, notes };

  // An asset used in a scene is listed again under a name of its own, without its authors: they come from the other entry.
  const credit = new Map();
  for (const e of doc.assets) if (e.link && e.authors.length) credit.set(`${e.kind} ${e.link}`, e.authors);

  const rows = [];
  for (const e of doc.assets) {
    const why = whyNot(e, onHold);
    if (twice.has(e)) why.push('twice');
    why.forEach((w, i) => { left[w].all++; if (!i) left[w].first++; });
    if (why.length) continue;
    let authors = e.authors;
    if (e.link && !authors.length) {
      authors = credit.get(`${e.kind} ${e.link}`) ?? [];
      if (authors.length) notes.credited++; else notes.uncredited.push(e.id);
    }
    const id = ids.get(e);
    rows.push({
      kind: e.kind, id, ...(id !== e.id && { listed: e.id }), title: e.title.trim(), project: e.project, group: e.group, licence: e.licence,
      ...(authors.length && { authors }), ...(e.tags.length && { tags: e.tags }), ...(e.link && { link: e.link }),
      ...(e.triangles && { triangles: e.triangles }), ...(e.size_m && { size_m: e.size_m, size_basis: e.size_basis ?? 'as stored' }),
      still: e.still, width: e.width, height: e.height,
    });
  }
  rows.sort((a, b) => rank(a) - rank(b) || by(a.project, b.project) || by(a.group.toLowerCase(), b.group.toLowerCase()) || by(a.title.toLowerCase(), b.title.toLowerCase()) || by(a.id, b.id));
  return { reasons, rows, left, notes };
}
