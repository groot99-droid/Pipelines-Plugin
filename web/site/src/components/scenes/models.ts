// What the model library reads: the models, their groups, and the film sets a group was made for.
// Every count shown on a page is worked out here from the data at build time.
import modelsFile from '../../data/models.json';
import cutsFile from '../../data/model-cuts.json';
import { FILM_SETS, MEDIA_BASE, shareAlike, usable } from './data';
import type { FilmSet, Picture, ShareAlike } from './data';

export type Kind = 'character' | 'prop';

interface RawModel {
  slug: string;
  kind: string;
  name: string;
  group: string;
  description?: string;
  triangles?: number;
  joints?: number;
  cloth?: string;
  clips?: { id: string; label: string }[];
  thumb_web?: Picture;
}

export interface Model extends Omit<RawModel, 'thumb_web' | 'kind' | 'clips'> {
  kind: Kind;
  /** Its number on the library page, in the order of the page. */
  no: string;
  thumb: Picture | null;
  /** The model cut out of its backdrop, for paper: its own file on this site, or the asset library's cutout. */
  cut: Cut | null;
  moves: string[];
  /** Set when a film set's credits name this model as somebody else's work, with its licence. */
  licence: ShareAlike | null;
  href: string;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The film sets a group is named after: the set's own name, the first part of it, or a part of its story line. */
export function setsOf(group: string, sets: FilmSet[] = FILM_SETS): FilmSet[] {
  const want = squash(group);
  return sets.filter((s) => [s.name, s.name.split(',')[0], ...s.story.split('·')].some((t) => squash(t) === want));
}

// A set's credits name the SCP Foundation entry it builds on. A model of that name carries the same licence,
// and so does every other character of a story set inside the Foundation itself: they wear its marks.
function licenceOf(m: RawModel): ShareAlike | null {
  for (const s of FILM_SETS) {
    const sa = shareAlike(s);
    if (sa?.entry && squash(sa.entry) === squash(m.name)) return sa;
  }
  if (m.kind !== 'character') return null;
  const sets = setsOf(m.group);
  if (sets.length === 0 || !sets.every((s) => /SCP Foundation/i.test(s.story))) return null;
  const sa = shareAlike(sets[0]);
  return sa ? { ...sa, entry: '', entryHref: 'https://scp-wiki.wikidot.com/' } : null;
}

export interface Cut { src: string; srcset?: string; w: number; h: number }
type RawCut = { file: string; w: number; h: number } | { media: string; sizes: number[][] };
function cutOf(slug: string): Cut | null {
  const c = (cutsFile.cuts as unknown as Record<string, RawCut>)[slug];
  if (!c) return null;
  if ('file' in c) return { src: `/${c.file}`, w: c.w, h: c.h };
  const at = (w: number) => `${MEDIA_BASE}/${c.media}-${w}.webp`;
  const [w, h] = c.sizes[0];
  return { src: at(w), srcset: c.sizes.map(([x]) => `${at(x)} ${x}w`).join(', '), w, h };
}

export const MODELS: Model[] = (modelsFile.models as unknown as RawModel[]).map((m) => ({
  ...m,
  kind: m.kind === 'character' ? 'character' : 'prop',
  no: '',
  thumb: usable(m.thumb_web) ? m.thumb_web : null,
  cut: cutOf(m.slug),
  moves: (m.clips ?? []).map((c) => c.label),
  licence: licenceOf(m),
  href: `/scenes/models/#${m.slug}`,
}));

export interface ModelGroup { id: string; name: string; kind: Kind; models: Model[]; sets: FilmSet[] }
export interface ModelKind { id: string; kind: Kind; name: string; one: string; models: Model[]; groups: ModelGroup[] }

const KINDS: { kind: Kind; id: string; name: string; one: string }[] = [
  { kind: 'character', id: 'characters', name: 'Characters', one: 'Character' },
  { kind: 'prop', id: 'props', name: 'Props', one: 'Prop' },
];

export const MODEL_KINDS: ModelKind[] = KINDS.map((k) => {
  const models = MODELS.filter((m) => m.kind === k.kind);
  const names = [...new Set(models.map((m) => m.group))];
  return {
    ...k,
    models,
    groups: names.map((name) => ({
      id: `${k.id}-${name.toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, '-')}`,
      name,
      kind: k.kind,
      models: models.filter((m) => m.group === name),
      sets: setsOf(name),
    })),
  };
}).filter((k) => k.models.length > 0);

MODEL_KINDS.flatMap((k) => k.groups.flatMap((g) => g.models)).forEach((m, i) => { m.no = String(i + 1).padStart(3, '0'); });

/** The groups made for one film set, for that set's own page. */
export const groupsFor = (set: FilmSet): ModelGroup[] =>
  MODEL_KINDS.flatMap((k) => k.groups).filter((g) => g.sets.some((s) => s.slug === set.slug));

/** "84,000" or "1.5 million". */
export function round(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} million`;
  return (Math.round(n / 1000) * 1000).toLocaleString('en-GB');
}

export const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
