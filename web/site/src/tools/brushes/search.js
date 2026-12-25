// The brush search: plain functions over the slim index that
// web/scripts/build-brush-data.mjs writes. No page and no network in here.

export const PER_PAGE = 24;
/** On a phone the cards stand one below the other, so a page holds half as many. */
export const PER_PAGE_PHONE = 12;
/** Words to begin with: what a brush imitates. Each one runs the search. */
export const START_WITH = ['Ink', 'Pencil', 'Watercolour', 'Charcoal', 'Texture'];

/** Facet groups the page does not offer: their words are codes of the brush file, and no plain name for them is known. */
export const CODED_GROUPS = ['File version', 'Blend mode'];

/** Marks the owner's brushes the engine has no entry for: they show their stroke picture and are not counted as live. */
export function markStill(index, ids) {
  const still = new Set(ids);
  for (const b of index.brushes) b.still = still.has(b.i);
  return index;
}

/** Marks the brushes that draw with a made shape or grain, from "id:shape id:shape+grain ...". Their cards say so. */
export function markMade(index, list) {
  const made = new Map(list.split(' ').filter(Boolean).map((t) => t.split(':')));
  for (const b of index.brushes) b.made = made.get(b.i)?.split('+') ?? [];
  return index;
}

/**
 * Lower case, with the British spellings turned into the American ones: colour and color are one word here, and so are
 * grey and gray. The maker's own spelling stays on the card; only what the search compares is folded.
 */
export const fold = (t) => t.toLowerCase().replace(/colour/g, 'color').replace(/grey/g, 'gray');

/** Adds to each brush the text the search reads, folded: name, set, pack, seller, facet words. */
export function prepare(index) {
  for (const b of index.brushes) {
    const set = index.sets[b.s];
    const pack = index.packs[set.pack];
    b.name = fold(b.n);
    b.setText = fold(set.title);
    b.packText = fold(`${pack.name} ${pack.seller ?? ''}`);
    b.facetText = fold(b.f.map((i) => index.facets[i].word).join(' '));
  }
  return index;
}

/** How well one word fits a brush, 0 when it is nowhere in it. */
function rank(b, w) {
  if (b.name.startsWith(w)) return 8;
  if (b.name.includes(' ' + w)) return 6;
  if (b.name.includes(w)) return 4;
  if (b.setText.includes(w)) return 3;
  if (b.packText.includes(w)) return 2;
  return b.facetText.includes(w) ? 1 : 0;
}

/**
 * Brushes that match every word of the query and the chosen facets: any one of a group, in every group.
 * So "fine" and "medium" together give both sizes, and "fine" and "tilt" give the fine brushes that read the tilt.
 *   options: { q, facets: [facet index], kind: '' | 'procreate' | 'own' | 'seller', pack: pack index or null }
 * The live brushes come first, then the brushes shown by name. In each of the two the best match
 * leads: a name that starts with a word, then a name that holds it, then the set, the pack and the
 * facet words. Ties keep the index order.
 */
export function search(index, { q = '', facets = [], kind = '', pack: only = null } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean).map((w) => w.replace(/colou$/, 'colo')); // still being typed
  const names = [...new Set(facets.map((f) => index.facets[f].group))];
  const groups = names.map((n) => facets.filter((f) => index.facets[f].group === n));
  const out = [];
  index.brushes.forEach((b, at) => {
    const pack = index.packs[index.sets[b.s].pack];
    if (kind && pack.kind !== kind) return;
    if (only !== null && index.sets[b.s].pack !== only) return;
    for (const g of groups) if (!g.some((f) => b.f.includes(f))) return;
    let score = 0;
    for (const w of words) {
      const s = rank(b, w);
      if (!s) return;
      score += s;
    }
    out.push({ b, score, at, live: pack.shown === 'live' ? 1 : 0 });
  });
  out.sort((x, y) => y.live - x.live || y.score - x.score || x.at - y.at);
  return out.map((r) => r.b);
}

/** One page of a result list. */
export function page(list, n, size = PER_PAGE) {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const at = Math.min(Math.max(1, n), pages);
  return { at, pages, items: list.slice((at - 1) * size, at * size), first: (at - 1) * size + 1 };
}

/** How many brushes of a list carry each facet, in the order of index.facets. */
export function tally(index, list) {
  const out = index.facets.map(() => 0);
  for (const b of list) for (const f of b.f) out[f] += 1;
  return out;
}

/**
 * The number on each filter chip: how many brushes it would give or keep. A group with a choice in it is counted
 * without that choice, because a second one in the same group adds brushes.
 */
export function chipCounts(index, options, found = search(index, options)) {
  const out = tally(index, found);
  for (const group of new Set(options.facets.map((f) => index.facets[f].group))) {
    const rest = tally(index, search(index, { ...options, facets: options.facets.filter((f) => index.facets[f].group !== group) }));
    index.facets.forEach((f, i) => { if (f.group === group) out[i] = rest[i]; });
  }
  return out;
}

/** How many brushes of a list each library holds: { own, procreate, seller }, and how many of the own ones draw live. */
export function split(index, list) {
  const out = { own: 0, live: 0, procreate: 0, seller: 0 };
  for (const b of list) {
    const { kind } = index.packs[index.sets[b.s].pack];
    out[kind] += 1;
    if (kind === 'own' && !b.still) out.live += 1;
  }
  return out;
}

/** The three parts of a result in words: "352 live, 1 as a picture, 393 Procreate, 244 from sellers". Empty parts are left out. */
export function splitLine(n) {
  return [n.live && `${n.live} live`, n.own > n.live && `${n.own - n.live} as a picture`, n.procreate && `${n.procreate} Procreate`, n.seller && `${n.seller} from sellers`].filter(Boolean).join(', ');
}

/** The heading over the cards and its hint, true for the brushes in it: live ones, stroke pictures, or both. */
export function cardsHead(list) {
  const live = list.some((b) => !b.still), pictures = list.some((b) => b.still);
  if (live && pictures) return ['Live brushes and stroke pictures', 'Move across a live brush: right draws, left erases'];
  return pictures ? ['Stroke pictures', 'Shown as a picture only'] : ['Live brushes', 'Move across a stroke: right draws, left erases'];
}

/** Who a brush is from, and its licence. */
export function creditLine(pack) {
  return pack.licence ? `${pack.credit}. ${pack.licence}.` : `${pack.credit}.`;
}

/** Set and pack. The pack is left out when its name only says the set again. */
export function fromLine(set, pack) {
  const plain = (t) => t.toLowerCase().replaceAll('\u2019', "'");
  return plain(pack.name).startsWith(plain(set.title)) ? [set.title] : [set.title, pack.name];
}

// Facet words that say nothing to a visitor, in plain words.
const PLAIN = { azimuth: 'pen direction', randomised: 'random turn', scatter: 'scattered turn', streamline: 'steadied line', 'color-dynamics': 'colour dynamics' };

/** A facet word without its group, for a chip: "spacing-tight" in the group Spacing reads "tight". */
export function chipLabel(facet) {
  if (PLAIN[facet.word]) return PLAIN[facet.word];
  const head = facet.group.toLowerCase() + '-';
  return (facet.word.startsWith(head) ? facet.word.slice(head.length) : facet.word).replaceAll('-', ' ');
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const no = (n) => String(n).padStart(2, '0');

/**
 * One brush as HTML. The page is built with this and the script uses it too, so both make the same card.
 *   picture: the address of the stroke picture, or '' when the page may not link it
 * A brush shown by name is a row with no frame: nothing in it looks like a missing picture.
 */
export function cardHtml(index, b, n, picture) {
  const set = index.sets[b.s];
  const pack = index.packs[set.pack];
  if (pack.shown !== 'live') {
    return `<li class="b-name"><b class="b-name__no">${no(n)}</b><h4 class="b-name__name">${esc(b.n)}</h4><span class="b-name__set">${esc(set.title)}</span><span class="b-name__pack">${esc(pack.name)}</span><span class="b-name__from">${esc(creditLine(pack))}</span></li>`;
  }
  const from = fromLine(set, pack);
  const { width, height } = index.preview;
  const still = !b.p ? '<span class="b-live__word">No stroke picture in the brush file.</span>'
    : picture ? `<img src="${esc(picture)}" width="${width}" height="${height}" alt="Stroke of ${esc(b.n)}" loading="lazy" decoding="async" />`
      : '<span class="b-live__word">The stroke picture loads with scripts.</span>';
  return `<li class="b-card${b.still ? ' is-picture' : ''}" data-id="${esc(b.i)}"><div class="frame b-live">${still}</div>`
    + `<div class="b-card__edge"><b>${no(n)}</b><span>${b.still ? 'Stroke picture' : b.made?.length ? `Live brush, made ${b.made.join(' and ')}` : 'Live brush'}</span></div>`
    + `<h4 class="b-card__name">${esc(b.n)}</h4>`
    + `<p class="b-card__meta"><strong>${esc(from[0])}</strong>${from[1] ? ` / ${esc(from[1])}` : ''}<br />${esc(creditLine(pack))}</p>`
    + (b.still ? '</li>' : `<button type="button" class="b-put b-js">On the bench<span class="vh">: ${esc(b.n)}</span></button></li>`);
}
