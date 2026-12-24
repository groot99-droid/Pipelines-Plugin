// The rules for the list of Blender files (blends.json): what is refused, what is left out, and what a page needs.
import { HELD_FAMILIES, LOCAL_PATH, STILLS_HOSTS, onStillsHost } from './common.mjs';

/** The name a file is saved under: <project>_<scene>.blend, with letters, digits, dash and underscore only. */
export const blendName = (project, scene) =>
  `${`${project}_${scene}`.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')}.blend`;

/** An address in one of the two public repositories, written plainly: no "..", no escapes, no query. */
export const plainAddress = (url) =>
  onStillsHost(url) && /^https:\/\/[A-Za-z0-9._/-]+$/.test(url) && !/\/\.{0,2}(\/|$)/.test(url.slice('https://'.length));

/** Why a scene is held by the site, or ''. A held scene is a title slate or has no page, and never gets a download. */
export function heldBySite(cat, scene) {
  if (HELD_FAMILIES.has(`${cat.project}/${cat.family}`)) return 'held family';
  if (!scene) return 'not in scenes.json';
  if (scene.state === 'in-production-slate') return 'title slate';
  if (!scene.cover?.sizes?.length) return 'no page';
  return '';
}

/** How the address of piece n (from 0) of a scene's file must end. The number in it is the joining order. */
export const addressEnd = (id, n, pieces) => `/out/${id}/refined.blend${pieces > 1 ? `.part${String(n).padStart(3, '0')}` : ''}`;

/** GitHub takes no file over 100 MB, so a bigger piece, or a very long list of them, is a mistake in the list. */
const MOST_BYTES = 100 * 1048576;
const MOST_PIECES = 50;

/** A line to print when the list of Blender files is older than the delivery the site shows, else ''. */
export const olderThanDelivery = (blends, delivery) =>
  Date.parse(blends?.generated) < Date.parse(delivery?.generated)
    ? `the list of Blender files (${blends.generated}) is older than the delivery (${delivery.generated}): scenes made again since then would offer their old file. Run take-blends.mjs on a new list.`
    : '';

const whole = (n) => Number.isSafeInteger(n) && n > 0;

/** Checks a list against the site's scenes. Returns the reasons to refuse it, the rows to offer, and what was left out. */
export function checkBlends(doc, { catalogue, scenes, hold }) {
  const reasons = [];
  const left = { held: [], hold: [], stale: [], none: [] };
  const rows = [];
  if (!Array.isArray(doc?.scenes)) return { reasons: ['no "scenes" list'], rows, left, missing: [] };

  // A path from someone's machine is reported by place, never quoted.
  (function walk(v, where) {
    if (typeof v === 'string') { if (LOCAL_PATH.test(v)) reasons.push(`${where}: a path from someone's machine (drive letter or user folder)`); }
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, where === 'file.scenes' ? `row ${i + 1}` : where));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (LOCAL_PATH.test(k)) reasons.push(`${where}: a field name holds a path from someone's machine`);
      else walk(x, where.startsWith('row ') ? `${where}, ${k}` : `${where}.${k}`);
    }
  })(doc, 'file');
  // With such a path in it, nothing else of the file is printed.
  if (reasons.length) return { reasons, rows, left, missing: [] };

  const cats = new Map(catalogue.map((c) => [c.id, c]));
  const site = new Map(scenes.map((s) => [s.id, s]));
  const onHold = new Map(hold.map((h) => [h.id, h.reason]));
  for (const id of onHold.keys()) if (!cats.has(id)) reasons.push(`the hold list names ${id}, which is not in the catalogue`);

  const seen = new Set();
  const names = new Map();
  for (const [i, row] of doc.scenes.entries()) {
    const id = row?.id;
    if (typeof id !== 'string') { reasons.push(`row ${i + 1}: no id`); continue; }
    if (seen.has(id)) { reasons.push(`listed twice: ${id}`); continue; }
    seen.add(id);
    const cat = cats.get(id);
    if (!cat) { reasons.push(`${id}: not in the site's scene catalogue`); continue; }
    const b = row.blend ?? null;

    // A row with a file is checked whole, also when it is left out below: one bad row makes the list suspect.
    if (b !== null) {
      const bad = (why) => reasons.push(`${id}: ${why}`);
      const urls = Array.isArray(b.urls) ? b.urls : [];
      const sizes = Array.isArray(b.piece_bytes) ? b.piece_bytes : [];
      if (!urls.length) bad('no address');
      for (const [n, u] of urls.entries()) {
        if (!plainAddress(u)) bad(`address ${n + 1} is not a plain https address in ${STILLS_HOSTS.map((h) => h.split('/').pop()).join(' or ')}`);
        else if (!u.endsWith(addressEnd(id, n, urls.length))) bad(`address ${n + 1} does not end in ${addressEnd(id, n, urls.length)}`);
      }
      if (new Set(urls).size !== urls.length) bad('an address comes twice');
      if (urls.length !== b.pieces || sizes.length !== b.pieces) bad(`says ${b.pieces} piece(s), lists ${urls.length} address(es) and ${sizes.length} size(s)`);
      if (urls.length > MOST_PIECES || sizes.length > MOST_PIECES) bad(`more than ${MOST_PIECES} pieces`);
      if (sizes.some((x) => x > MOST_BYTES)) bad('a piece is over 100 MB, more than GitHub takes');
      if (!whole(b.bytes) || !sizes.every(whole)) bad('a size is not a whole number of bytes');
      else if (sizes.reduce((n, x) => n + x, 0) !== b.bytes) bad('the piece sizes do not add up to the size of the file');
      if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) bad('the sha256 is not 64 hex characters');
      if (![true, false, null].includes(b.self_contained ?? null)) bad('self_contained is not true, false or null');
      if (b.needs !== undefined && !(Array.isArray(b.needs) && b.needs.every((n) => typeof n === 'string' && n.length <= 400))) bad('needs is not a list of short notes');
    }

    if (heldBySite(cat, site.get(id))) { left.held.push(id); continue; }
    if (onHold.has(id)) { left.hold.push(id); continue; }
    if (row.stale || b?.stale) { left.stale.push(id); continue; }
    if (b === null) { left.none.push(id); continue; }

    const name = blendName(cat.project, cat.scene);
    const twin = names.get(name.toLowerCase());
    if (twin) reasons.push(`${id}: would be saved under the same name as ${twin}`);
    names.set(name.toLowerCase(), id);
    const out = { id, name, bytes: b.bytes, sha256: b.sha256, urls: b.urls, piece_bytes: b.piece_bytes, complete: b.self_contained ?? null };
    // The note is kept only where the page says what is missing. "Not known" stays without a claim.
    if (out.complete === false) out.needs = b.needs ?? [];
    rows.push(out);
  }
  return { reasons, rows: reasons.length ? [] : rows, left, missing: catalogue.filter((c) => !seen.has(c.id)).map((c) => c.id) };
}
