// The brush search: plain functions over the slim index that
// web/scripts/build-brush-data.mjs writes. No page and no network in here.

export const PER_PAGE = 24;

/** Adds to each brush the lower-case text the search reads: name, set, pack, seller, facet words. */
export function prepare(index) {
  for (const b of index.brushes) {
    const set = index.sets[b.s];
    const pack = index.packs[set.pack];
    b.name = b.n.toLowerCase();
    b.setText = set.title.toLowerCase();
    b.packText = `${pack.name} ${pack.seller ?? ''}`.toLowerCase();
    b.facetText = b.f.map((i) => index.facets[i].word).join(' ');
  }
  return index;
}

/**
 * Brushes that match every word of the query and carry every chosen facet.
 *   options: { q, facets: [facet index], kind: '' | 'procreate' | 'own' | 'seller' }
 * Best match first: a name that starts with a word, then a name that holds it,
 * then the set, the pack and the facet words. Ties keep the index order.
 */
export function search(index, { q = '', facets = [], kind = '' } = {}) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  index.brushes.forEach((b, at) => {
    if (kind && index.packs[index.sets[b.s].pack].kind !== kind) return;
    for (const f of facets) if (!b.f.includes(f)) return;
    let score = 0;
    for (const w of words) {
      let s = 0;
      if (b.name.startsWith(w)) s = 8;
      else if (b.name.includes(' ' + w)) s = 6;
      else if (b.name.includes(w)) s = 4;
      else if (b.setText.includes(w)) s = 3;
      else if (b.packText.includes(w)) s = 2;
      else if (b.facetText.includes(w)) s = 1;
      if (!s) return;
      score += s;
    }
    out.push({ b, score, at });
  });
  out.sort((x, y) => y.score - x.score || x.at - y.at);
  return out.map((r) => r.b);
}

/** One page of a result list. */
export function page(list, n) {
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const at = Math.min(Math.max(1, n), pages);
  return { at, pages, items: list.slice((at - 1) * PER_PAGE, at * PER_PAGE), first: (at - 1) * PER_PAGE + 1 };
}

/** What a card says under the name. */
export function creditLine(pack) {
  return pack.kind === 'seller' ? `${pack.credit}. Shown by name only.` : `${pack.credit}. ${pack.licence}.`;
}
export const KIND_LABEL = { procreate: 'Procreate', own: "Owner's pack", seller: 'Seller pack' };
/** A facet word without its group, for a chip: "spacing-tight" in the group Spacing reads "tight". */
export function chipLabel(facet) {
  const head = facet.group.toLowerCase() + '-';
  return (facet.word.startsWith(head) ? facet.word.slice(head.length) : facet.word).replaceAll('-', ' ');
}
