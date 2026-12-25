// The asset library: plain functions over the slim index. No page and no network in here.
// packIndex runs at build time (pages/scenes/library/index.json.ts); the rest runs in the page, and in the tests.

export const PER_PAGE = 48;
export const KINDS = [
  { key: 'model', one: 'Model', more: 'Models' },
  { key: 'hdri', one: 'HDRI', more: 'HDRIs' },
  { key: 'texture', one: 'Texture', more: 'Textures' },
];
export const SOURCES = [
  { key: 'own', name: 'Made by the studio' },
  { key: 'polyhaven', name: 'Poly Haven' },
  { key: 'smithsonian', name: 'Smithsonian Open Access' },
];
const BASIS = ['real', 'as stored', 'catalogue'];
/** The filters that take more than one answer, in the order of the page. The kind takes one. */
export const FILTERS = ['source', 'project', 'group', 'licence'];

const sourceOf = (e) => (e.link ? 1 : /Smithsonian/.test(e.licence) ? 2 : 0);
const idOf = (title) => title.toLowerCase().replaceAll(' ', '_');

/**
 * The snapshot as columns, with every repeated word as a number into a list.
 *   sizes   asset-sizes.json: kind/id -> [[width, height, bytes], ...]
 *   cutouts asset-sizes.json: the kind/id of every asset whose picture is a cutout
 *   models  the slugs of the models page, by the id the snapshot gives them
 */
export function packIndex(assets, sizes = {}, models = new Map(), cutouts = []) {
  const cut = new Set(cutouts);
  const list = () => { const at = new Map(); return { of: (v) => { if (!at.has(v)) at.set(v, at.size); return at.get(v); }, all: () => [...at.keys()] }; };
  const projects = list(), licences = list(), authors = list(), tags = list(), groups = list();
  const x = { v: 2, title: [], id: [], group: [], licence: [], author: [], tag: [], link: [], tri: [], size: [], basis: [], pic: [], cut: [], model: {}, made: {} };
  assets.forEach((e, i) => {
    x.title.push(e.title);
    x.id.push(e.id === idOf(e.title) ? 0 : e.id);
    x.group.push(groups.of(JSON.stringify([KINDS.findIndex((k) => k.key === e.kind), projects.of(e.project), e.group])));
    x.licence.push(licences.of(e.licence));
    x.author.push((e.authors ?? []).map(authors.of));
    x.tag.push((e.tags ?? []).map(tags.of));
    const page = e.link?.split('/').pop();
    x.link.push(!page ? 0 : page === e.id ? 1 : page);
    x.tri.push(e.triangles ?? 0);
    x.size.push(e.size_m ?? 0);
    x.basis.push(e.size_m ? Math.max(0, BASIS.indexOf(e.size_basis)) : 0);
    // The height of the picture at its smallest width, or 0 when there is none.
    x.pic.push(sizes[`${e.kind}/${e.id}`]?.[0]?.[1] ?? 0);
    x.cut.push(cut.has(`${e.kind}/${e.id}`) ? 1 : 0);
    // Only the film-set models are the ones on the models page; an asset of another project may share a name.
    const slug = e.project === 'SCP-049 sets' && models.get(e.listed ?? e.id);
    if (slug) x.model[i] = slug;
    if (e.made_with) x.made[i] = e.made_with;
  });
  return { ...x, projects: projects.all(), licences: licences.all(), authors: authors.all(), tags: tags.all(), groups: groups.all().map((g) => JSON.parse(g)) };
}

/**
 * Lower case, without accents, and with every sign (brackets, quotes, - and _) read as a space. Colour and color are one
 * word here, and so are grey and gray, as in the brush search. Titles and tags keep their own spelling on the card.
 */
export const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/colour/g, 'color').replace(/grey/g, 'gray').trim();

/** The packed index as one object per asset, with the text the search reads. */
export function openIndex(x) {
  const tagText = x.tags.map(fold), authorText = x.authors.map(fold), projectText = x.projects.map(fold), groupText = x.groups.map((g) => fold(g[2]));
  const items = x.title.map((title, i) => {
    const g = x.group[i];
    const [kind, project, group] = x.groups[g];
    const id = x.id[i] || idOf(title);
    const link = x.link[i] ? `https://polyhaven.com/a/${x.link[i] === 1 ? id : x.link[i]}` : '';
    const licence = x.licences[x.licence[i]];
    return {
      id, title, kind, group: g, groupName: group, project, projectName: x.projects[project], licence: x.licence[i], licenceName: licence,
      source: sourceOf({ link, licence }), link, authors: x.author[i].map((n) => x.authors[n]), triangles: x.tri[i], size: x.size[i] || null, basis: BASIS[x.basis[i]],
      pic: x.pic[i], cut: !!x.cut[i], model: x.model[i] ?? '', made: x.made?.[i] ?? '',
      // What stands in brackets says where a thing is from, so it counts for less than its name.
      _t: ` ${fold(title.split(' (')[0])} `, _n: ` ${fold(title)}`, _g: ` ${groupText[g]} `, _k: x.tag[i].map((n) => ` ${tagText[n]} `).join(','), _p: ` ${projectText[project]} ${fold(id)}`, _a: [...x.author[i].map((n) => ` ${authorText[n]}`), ...(x.made?.[i] ? [` ${fold(x.made[i])}`] : [])].join(','),
    };
  });
  return { items, groups: x.groups, projects: x.projects, licences: x.licences };
}

/** The word as typed, and what it may be one or many of: "lamps" also looks for "lamp", "shelves" for "shelf", "sky" for "skies". */
export function forms(w) {
  const out = [w];
  if (w.length > 2 && /[^aeiou]y$/.test(w)) out.push(`${w.slice(0, -1)}ies`);
  if (w.length < 4 || !/[^su]s$/.test(w)) return out;
  out.push(w.slice(0, -1));
  if (/ies$/.test(w)) out.push(`${w.slice(0, -3)}y`);
  if (/ves$/.test(w)) out.push(`${w.slice(0, -3)}f`, `${w.slice(0, -3)}fe`);
  if (/(ss|x|z|ch|sh|o)es$/.test(w)) out.push(w.slice(0, -2));
  return out;
}

/** How well one word fits an asset: 0 is not at all. A whole word counts for more than its start, and that for more than its middle. */
function fit(it, w) {
  const s = ` ${w}`, whole = (text) => text.includes(`${s} `) || text.includes(`${s}s `);
  if (whole(it._t)) return it._t.startsWith(s) ? 12 : 11;
  if (whole(it._k)) return 9;
  if (whole(it._g)) return 8;
  if (it._t.startsWith(s)) return 7;
  if (it._t.includes(s)) return 6;
  if (it._k.includes(s)) return 5;
  if (it._g.includes(s)) return 4;
  if (it._n.includes(s)) return 4;
  if (it._t.includes(w)) return 3;
  if (it._p.includes(s) || it._a.includes(s)) return 2;
  return 0;
}

export const emptyState = () => ({ q: '', kind: -1, source: new Set(), project: new Set(), group: new Set(), licence: new Set() });

/**
 * The assets that fit every word, the kind, and one of the answers in each filter used. Best match first; ties keep
 * the order of the index. counts says, for every answer of a filter, how many assets it would show with the other
 * filters as they are.
 */
export function search(index, state) {
  const words = fold(state.q ?? '').split(/\s+/).filter(Boolean).map((w) => forms(w.replace(/colou$/, 'colo'))); // still being typed
  const counts = { kind: KINDS.map(() => 0), any: 0, source: SOURCES.map(() => 0), project: index.projects.map(() => 0), group: index.groups.map(() => 0), licence: index.licences.map(() => 0) };
  const out = [];
  index.items.forEach((it, at) => {
    let score = 0;
    for (const w of words) { const s = Math.max(...w.map((f) => fit(it, f))); if (!s) return; score += s; }
    const no = [];
    if (state.kind >= 0 && it.kind !== state.kind) no.push('kind');
    for (const f of FILTERS) if (state[f].size && !state[f].has(it[f])) no.push(f);
    if (no.length > 1) return;
    if (!no.length || no[0] === 'kind') { counts.kind[it.kind]++; counts.any++; }
    for (const f of FILTERS) if (!no.length || no[0] === f) counts[f][it[f]]++;
    if (!no.length) out.push({ it, score, at });
  });
  if (words.length) out.sort((a, b) => b.score - a.score || a.at - b.at);
  return { found: out.map((r) => r.it), counts };
}

const keyOf = (index, f, v) => (f === 'source' ? SOURCES[v].key : f === 'project' ? index.projects[v] : f === 'licence' ? index.licences[v] : [KINDS[index.groups[v][0]].key, index.projects[index.groups[v][1]], index.groups[v][2]].join('~'));

/** The search, the kind, the filters and the page as they stand in the address. Answers go by name, so a link outlives a new index. */
export function toQuery(index, state, at, params = new URLSearchParams()) {
  const out = new URLSearchParams(params);
  for (const k of ['q', 'kind', 'page', ...FILTERS]) out.delete(k);
  if (state.q.trim()) out.set('q', state.q.trim());
  if (state.kind >= 0) out.set('kind', KINDS[state.kind].key);
  for (const f of FILTERS) for (const v of state[f]) out.append(f, keyOf(index, f, v));
  if (at > 1) out.set('page', String(at));
  return out;
}

/** The same, read back. What the index does not know is passed over. */
export function fromQuery(index, params) {
  const state = emptyState();
  state.q = (params.get('q') ?? '').slice(0, 80);
  state.kind = KINDS.findIndex((k) => k.key === params.get('kind'));
  const many = { source: SOURCES.length, project: index.projects.length, group: index.groups.length, licence: index.licences.length };
  for (const f of FILTERS) {
    const asked = new Set(params.getAll(f));
    for (let v = 0; asked.size && v < many[f]; v++) if (asked.has(keyOf(index, f, v))) state[f].add(v);
  }
  const at = Number(params.get('page'));
  return { state, at: Number.isSafeInteger(at) && at > 0 ? at : 1 };
}

/** One page of a result list. */
export function page(list, n) {
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  const at = Math.min(Math.max(1, n), pages);
  return { at, pages, items: list.slice((at - 1) * PER_PAGE, at * PER_PAGE), first: (at - 1) * PER_PAGE + 1 };
}

export const figure = (n) => n.toLocaleString('en-GB');
/** "0.85 x 0.77 x 1.07": two decimals, and more only for what is smaller than ten centimetres. */
const metres = (n) => (n === 0 ? '0' : n < 0.1 ? String(Number(n.toPrecision(2))) : n.toFixed(2));

/** The words on a card, the same in the HTML and in the script. */
export function cardText(it) {
  const facts = [];
  if (it.triangles) facts.push(`${figure(it.triangles)} ${it.triangles === 1 ? 'triangle' : 'triangles'}`);
  if (it.size) facts.push(`${it.size.map(metres).join(' × ')} m${it.basis === 'as stored' ? ', as stored' : ''}`);
  return {
    kind: KINDS[it.kind].one,
    from: SOURCES[it.source].name,
    alt: `${it.title}, ${it.kind === 1 ? 'an' : 'a'} ${it.kind === 1 ? 'HDRI' : KINDS[it.kind].one.toLowerCase()}.`,
    where: it.projectName === it.groupName ? it.projectName : `${it.projectName} / ${it.groupName}`,
    facts,
    made: it.made ? `Made with ${it.made}` : '',
    // For the studio's own that is the licence too, and it already stands beside the kind.
    licence: it.source === 0 ? '' : it.licenceName,
    by: it.authors.length ? `By ${it.authors.join(', ')}` : '',
  };
}

export const WIDTHS = [320, 640];
/** The addresses and the size of a card's picture, or null. */
export function picture(it, media) {
  if (!it.pic) return null;
  const base = `${media}/asset-stills/${KINDS[it.kind].key}/${it.id}`;
  return { src: `${base}-320.webp`, srcset: WIDTHS.map((w) => `${base}-${w}.webp ${w}w`).join(', '), width: 320, height: it.pic, whole: it.pic !== 320 };
}
/** The class of a card's frame: a cutout lies on plain paper, any other still on its mount, and a slate has no picture. */
export const frameClass = (it) => (!it.pic ? 'frame frame--slate' : it.cut ? 'frame a-cut' : it.pic !== 320 ? 'frame a-whole' : 'frame');
export const SIZES = '(max-width: 720px) 46vw, (max-width: 1100px) 24vw, 19vw';
