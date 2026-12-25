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

/** The held project, however it is written: "Man eater", "man-eater/bunk-bed", "ManEater", "Man's eater". */
export const HELD_PROJECT = /man(?:\W?s)?[\W_]*eater/i;
const plain = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '');
/** Is the held project named anywhere in this value: in a text, a list or an entry, with or without accents? */
export const ofHeldProject = (v) => (typeof v === 'string' ? HELD_PROJECT.test(plain(v)) : !!v && typeof v === 'object' && Object.values(v).some(ofHeldProject));
/** An asset's page on polyhaven.com, the one outside site an entry may link to. */
const ASSET_PAGE = /^https:\/\/polyhaven\.com\/a\/[A-Za-z0-9_-]+$/;
/** An id is also a file name: letters, digits, dot, dash and underscore, in parts divided by "/". */
const ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
/** Windows, where the media is made, drops a dot at the end of a name and keeps these names for itself. */
const ODD_NAME = /(^|\/)(con|prn|aux|nul|com\d|lpt\d)(\.[^/]*)?(\/|$)|\.(\/|$)/i;

/** Why an entry is not shown, in the order they are asked. An entry can have more than one. */
export const REASONS = {
  hidden: 'marked "hide"',
  still: 'no still',
  nsfw: 'marked "nsfw"',
  flag: 'carries a "flag"',
  project: 'of the held project',
  name: 'a file name the site never lists',
  hold: 'named in assets-hold.json',
  twin: 'shares its id or its Poly Haven page with an entry that is left out',
  twice: 'a Poly Haven asset that is already shown',
};

const has = (v) => v !== undefined && v !== null && v !== false;
function whyNot(e, onHold) {
  const out = [];
  // A reason to hide without the mark is taken as a slip, and the entry stays off.
  if (e.hide || has(e.hide_reason)) out.push('hidden');
  if (e.still === null) out.push('still');
  if (e.nsfw) out.push('nsfw');
  if (has(e.flag)) out.push('flag');
  if (ofHeldProject(e)) out.push('project');
  if ([e.id, e.path, e.still, e.cutout].some((w) => typeof w === 'string' && neverListed(w))) out.push('name');
  if (onHold.has(`${e.kind}/${e.id}`)) out.push('hold');
  return out;
}

const text = (v, most) => typeof v === 'string' && v.trim().length > 0 && v.length <= most;
const texts = (v, most) => Array.isArray(v) && v.every((x) => text(x, most));
const whole = (n) => Number.isSafeInteger(n) && n > 0;

const by = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Working files and what no scene uses: shown, but after everything else. */
const SPARE = /\([^)]*\b(source|not in the game)\b[^)]*\)|, unused$/i;
/** Takes one from each list in turn until all are empty. */
function turns(lists) {
  const out = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}
const split = (rows, key) => { const m = new Map(); for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]); return [...m.values()]; };
/**
 * The order of the sheet when nobody searches: two models, an HDRI, a texture, and so on. The models come from each
 * project in turn, and every project and kind goes through its groups in turn, so a page is a mix and not one shelf.
 */
function mix(rows) {
  const sorted = [...rows].sort((a, b) => LICENCES.indexOf(a.licence) - LICENCES.indexOf(b.licence) || by(a.project, b.project) || by(a.group.toLowerCase(), b.group.toLowerCase()) || by(a.title.toLowerCase(), b.title.toLowerCase()) || by(a.id, b.id));
  const spare = (r) => r.spare || SPARE.test(r.group);
  const lane = (kind) => turns(split(sorted.filter((r) => r.kind === kind && !spare(r)), (r) => r.project).map((p) => turns(split(p, (r) => r.group))));
  const models = lane('model');
  return [...turns([models.filter((_, i) => i % 2 === 0), lane('hdri'), models.filter((_, i) => i % 2 === 1), lane('texture')]), ...sorted.filter(spare)];
}

/** The three creatures nobody has named yet. */
const PLAIN = { lot_entity_tripod: 'Tripod creature', lot_entity_crouched_beast: 'Long-armed beast', lot_entity_hunched_biped: 'Hunched creature' };
/** A bracket that says how a thing was made or stored, not what it is. */
const NOTE = / \((?:Meshy|Higgsfield|procedural toon look)\b[^)]*\)$/i;
/** The title as a visitor reads it: no build note, and a capital in front ("the Baker (procedural toon look)" -> "The Baker"). */
export function plainTitle(id, t) {
  const s = PLAIN[id] ?? t.replace(NOTE, '').trim();
  return s[0].toUpperCase() + s.slice(1);
}
/** The program a model was made with, where its title, its id or a tag says so. It is shown as a line of its own. */
export function madeWith(e) {
  if (/\(Meshy\b/i.test(e.title) || /_meshy_/i.test(e.id) || (e.tags ?? []).some((t) => /^meshy$/i.test(t))) return 'Meshy';
  return /\(Higgsfield\b/i.test(e.title) ? 'Higgsfield' : '';
}

/** A title made from a file name keeps the code of its shelf in front ("Esc bear bin", "HY 00 Hypnos Lamp"). It goes. */
function title(e) {
  const t = e.title.trim(), leaf = e.id.split('/').pop();
  const code = /^(esc|lot|wdi)_/i.exec(leaf)?.[1] ?? /^([A-Z]{2}-\d\d)_/.exec(leaf)?.[1].replace('-', ' ');
  if (!code || !t.toLowerCase().startsWith(`${code.toLowerCase()} `)) return t;
  const rest = t.slice(code.length + 1).trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : t;
}

/**
 * Checks an index. Returns the reasons to refuse it, the rows to show, and what was left out:
 * left[reason] = { first: entries that fell out for this reason, all: every entry it is true of }.
 */
export function checkAssets(doc, { hold = [] } = {}) {
  const reasons = [];
  const left = Object.fromEntries(Object.keys(REASONS).map((k) => [k, { first: 0, all: 0 }]));
  const notes = { renamed: [], retitled: 0, credited: 0, uncredited: [] };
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
    if (!text(e.id, 160) || !ID.test(e.id) || ODD_NAME.test(e.id)) { reasons.push(`${at}: the id is missing or could not be a file name`); continue; }
    const bad = (why) => reasons.push(`${at}, ${e.id}: ${why}`);
    if (!KINDS.includes(e.kind)) { bad('the kind is not model, hdri or texture'); continue; }
    if (e.still !== null && !plainAddress(e.still)) bad(`the still is not a plain https address in ${STILLS_HOSTS.map((h) => h.split('/').pop()).join(' or ')}`);
    // The cutout is the same picture on a see-through ground. A bad one is as bad as a bad still.
    if (has(e.cutout) && !plainAddress(e.cutout)) bad(`the cutout is not a plain https address in ${STILLS_HOSTS.map((h) => h.split('/').pop()).join(' or ')}`);
    if (has(e.cutout) && e.kind === 'hdri') bad('an HDRI has a cutout: its picture is the sky or room itself and is shown as it is');
    if (has(e.cutout) && e.cutout_bytes !== undefined && !whole(e.cutout_bytes)) bad('cutout_bytes is not a whole number');
    if (e.link !== undefined && !(typeof e.link === 'string' && ASSET_PAGE.test(e.link))) bad('the link is not the page of an asset on polyhaven.com');
    if (!text(e.title, 200) || !text(e.project, 80) || !text(e.group, 80)) bad('title, project or group is missing or too long');
    if (!LICENCES.includes(e.licence)) bad('a licence the page does not know');
    if ((e.link !== undefined) !== (e.licence === POLY_HAVEN)) bad('the licence and the Poly Haven link do not agree');
    if (!texts(e.authors, 80) || !texts(e.tags, 80)) bad('authors and tags are not lists of short words');
    if (e.still !== null && !(whole(e.width) && whole(e.height))) bad('the still has no width and height');
    if (e.bytes !== undefined && !whole(e.bytes)) bad('bytes is not a whole number');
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
  const shelfOrder = (a, b) => (b.source === 'polyhaven') - (a.source === 'polyhaven') || by(a.source ?? '', b.source ?? '') || by(a.id, b.id);
  // A Poly Haven asset is known by its page, whatever id a shelf gives it. The entry of the Poly Haven shelf is shown.
  const pages = new Map();
  for (const e of doc.assets) if (e?.link) { const k = `${e.kind} ${e.link}`; pages.set(k, [...(pages.get(k) ?? []), e]); }
  const twice = new Set([...pages.values()].flatMap((list) => [...list].sort(shelfOrder).slice(1)));
  const ids = new Map();
  for (const [key, list] of seen) {
    if (list.length === 1) { ids.set(list[0], list[0].id); continue; }
    const shelves = new Set(list.map((e) => e.source));
    if (shelves.size !== list.length || ![...shelves].every((s) => /^[a-z]+$/.test(s ?? ''))) { reasons.push(`listed twice: ${key}`); continue; }
    const [first, ...rest] = [...list].sort(shelfOrder);
    ids.set(first, first.id);
    for (const e of rest) {
      if (e.link && e.link === first.link) {
        if (e.triangles !== first.triangles) reasons.push(`listed twice: ${key}, with another triangle count the second time`);
        continue;
      }
      const id = `${e.id}--${e.source}`;
      if (lower.has(`${e.kind}/${id}`.toLowerCase())) { reasons.push(`listed twice: ${key}`); continue; }
      ids.set(e, id);
      notes.renamed.push(`${key} (${e.project}) as ${id}`);
    }
  }

  const onHold = new Set(hold.map((h) => `${h.kind}/${h.id}`));
  for (const k of onHold) if (!seen.has(k)) reasons.push(`the hold list names ${k}, which is not in the index`);
  if (reasons.length) return { ...none, notes };

  // What is left out takes with it every entry of the same id or the same Poly Haven page, so that no copy on another
  // shelf shows what was to stay off. It goes on until nothing more falls out.
  const why = new Map(doc.assets.map((e) => [e, whyNot(e, onHold)]));
  const twins = [...seen.values(), ...pages.values()].filter((l) => l.length > 1);
  for (let more = true; more;) {
    more = false;
    for (const l of twins) if (l.some((e) => why.get(e).length)) for (const e of l) if (!why.get(e).length) { why.get(e).push('twin'); more = true; }
  }

  // The entry that is shown may name no author where its other copy does.
  const credit = new Map();
  for (const e of doc.assets) if (e.link && e.authors.length) credit.set(`${e.kind} ${e.link}`, e.authors);

  const rows = [];
  for (const e of doc.assets) {
    const off = why.get(e);
    if (twice.has(e)) off.push('twice');
    off.forEach((w, i) => { left[w].all++; if (!i) left[w].first++; });
    if (off.length) continue;
    let authors = e.authors;
    if (e.link && !authors.length) {
      authors = credit.get(`${e.kind} ${e.link}`) ?? [];
      if (authors.length) notes.credited++; else notes.uncredited.push(e.id);
    }
    const id = ids.get(e), name = title(e), made = madeWith(e);
    if (name !== e.title.trim()) notes.retitled++;
    rows.push({
      kind: e.kind, id, ...(id !== e.id && { listed: e.id }), title: plainTitle(e.id, name), ...(SPARE.test(name) && { spare: true }), project: e.project, group: e.group, licence: e.licence,
      ...(made && { made_with: made }), ...(authors.length && { authors }), ...(e.tags.length && { tags: e.tags }), ...(e.link && { link: e.link }),
      ...(e.triangles && { triangles: e.triangles }), ...(e.size_m && { size_m: e.size_m, size_basis: e.size_basis ?? 'as stored' }),
      still: e.still, width: e.width, height: e.height, ...(e.bytes && { bytes: e.bytes }),
      ...(has(e.cutout) && { cutout: e.cutout, ...(e.cutout_bytes && { cutout_bytes: e.cutout_bytes }) }),
    });
  }
  return { reasons, rows: mix(rows).map(({ spare, ...r }) => r), left, notes };
}
