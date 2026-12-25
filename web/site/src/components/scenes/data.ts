// What the Scenes pages read: the scenes, the film sets, and the small rules
// that turn them into frames, slates and pages. Every count shown on a page is
// worked out here from the data files at build time.
import scenesFile from '../../data/scenes.json';
import setsFile from '../../data/film-sets.json';
import leadsFile from '../../data/scene-leads.json';
import type { Status } from '../site';

/** Where stills and clips are served from. */
export const MEDIA_BASE: string = (import.meta.env.PUBLIC_MEDIA_BASE || '/media').replace(/\/+$/, '');

export interface Size { w: number; h: number; bytes: number }
export interface Picture {
  media: string;
  label?: string;
  camera?: string;
  name?: string;
  width?: number;
  height?: number;
  sizes?: Size[];
}

/** A picture can be shown only when its resized files exist. */
export const usable = (p: Picture | null | undefined): p is Picture & { sizes: Size[] } =>
  Boolean(p && p.media && Array.isArray(p.sizes) && p.sizes.length > 0);

const byWidth = (p: Picture) => [...(p.sizes ?? [])].sort((a, b) => a.w - b.w);

/** The resized file nearest to the wanted width: the smallest one at least that wide, else the widest. */
export function pick(p: Picture, want: number): { src: string; w: number; h: number; bytes: number } {
  const all = byWidth(p);
  const s = all.find((x) => x.w >= want) ?? all[all.length - 1];
  return { src: `${MEDIA_BASE}/${p.media}-${s.w}.webp`, w: s.w, h: s.h, bytes: s.bytes };
}

/** A srcset of every resized file up to a width. */
export function srcset(p: Picture, max = 1600): string {
  const all = byWidth(p).filter((s) => s.w <= max);
  return all.map((s) => `${MEDIA_BASE}/${p.media}-${s.w}.webp ${s.w}w`).join(', ');
}

export const mediaUrl = (media: string) => `${MEDIA_BASE}/${media}`;

// ---------- Projects ----------

export interface Project { code: string; name: string; sig: string }

const KNOWN: Project[] = [
  { code: 'esc', name: 'esc-ZINE99', sig: 'sig-esc' },
  { code: 'lot', name: 'Look Over There', sig: 'sig-lot' },
  { code: 'wdi', name: 'Who-Did-It', sig: 'sig-wdi' },
  { code: 'itn', name: 'The Intern', sig: 'sig-intern' },
];

// A family is a folder name in the data. These few have a known title; the rest
// are set from the folder name.
const FAMILY_NAMES: Record<string, string> = {
  'esc/man-eater': 'Project: Man Eater',
  'esc/dr-tox-altrulan': 'Dr. Tox: Altrulan',
  'esc/dr-tox-rise': 'Dr. Tox: Rise',
  'esc/dr-tox-fall': 'Dr. Tox: Fall',
  'esc/dr-tox-finale': 'Dr. Tox: Finale',
  'lot/rdwe': 'Right Door Wrong Exit',
  'lot/rdwe_gods': 'Right Door Wrong Exit: the gods',
  'wdi/port_au_levain': 'Port au Levain',
  'itn/higgsfield': 'Scene builder sets',
};
const SMALL = new Set(['of', 'the', 'au', 'and', 'to']);
export function familyName(project: string, family: string): string {
  const known = FAMILY_NAMES[`${project}/${family}`];
  if (known) return known;
  return family
    .split(/[-_]+/)
    .map((w, i) => (i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Held back: title slates only, never a picture, never a page. */
const HELD = new Set(['esc/man-eater']);

// ---------- Scenes ----------

interface RawScene {
  id: string;
  key: string;
  slug: string;
  project: string;
  family: string;
  title: string;
  sub?: string;
  setting?: string;
  number: string;
  n: number;
  project_name?: string;
  state: string;
  cover: Picture | null;
  stills: Picture[];
}

export type Shown = 'ready' | 'cover' | 'slate';

export interface Scene {
  /** The id the delivery files use, for example wdi/bakery. */
  id: string;
  key: string;
  slug: string;
  project: string;
  projectName: string;
  family: string;
  familyName: string;
  title: string;
  /** A small line under the title; empty for most scenes. */
  sub: string;
  setting: string;
  number: string;
  n: number;
  /** What the data says. */
  ready: boolean;
  /** What a visitor sees: every still, one cover, or a typeset slate. */
  shown: Shown;
  stamp: Status;
  held: boolean;
  cover: Picture | null;
  stills: Picture[];
  /** Address of the scene's page; empty when it has none. */
  href: string;
}

function toScene(r: RawScene): Scene {
  const held = HELD.has(`${r.project}/${r.family}`);
  const ready = !held && r.state === 'ready';
  const stills = held ? [] : (r.stills ?? []).filter(usable);
  const first = !held && usable(r.cover) ? r.cover : stills[0] ?? null;
  let shown: Shown = 'slate';
  if (first && ready) shown = 'ready';
  else if (first && r.state === 'in-production-cover') shown = 'cover';
  const cover = shown === 'slate' ? null : first;
  const known = KNOWN.find((p) => p.code === r.project);
  return {
    id: r.id,
    key: r.key,
    slug: r.slug,
    project: r.project,
    projectName: known?.name ?? r.project_name ?? r.project,
    family: r.family,
    familyName: familyName(r.project, r.family),
    title: r.title,
    sub: r.sub ?? '',
    setting: r.setting ?? '',
    number: r.number,
    n: r.n,
    ready,
    shown,
    stamp: ready ? 'ready' : 'in production',
    held,
    cover,
    // A ready scene shows every still; a scene in production shows its cover and nothing else.
    stills: shown === 'ready' ? (stills.length ? stills : [cover as Picture]) : cover ? [cover] : [],
    href: shown === 'slate' ? '' : `/scenes/${r.project}/${r.slug}/`,
  };
}

export const SCENES: Scene[] = (scenesFile.scenes as unknown as RawScene[])
  .map(toScene)
  .sort((a, b) => (a.project === b.project ? a.n - b.n : 0));

export interface Count { total: number; ready: number; production: number; cover: number; slate: number }
export function count(list: Scene[]): Count {
  const ready = list.filter((s) => s.ready).length;
  return {
    total: list.length,
    ready,
    production: list.length - ready,
    cover: list.filter((s) => !s.ready && s.shown === 'cover').length,
    slate: list.filter((s) => !s.ready && s.shown === 'slate').length,
  };
}

export interface Family { id: string; family: string; name: string; held: boolean; scenes: Scene[]; count: Count }
export interface ProjectGroup extends Project {
  /** The project's own page, with every scene. */
  href: string;
  scenes: Scene[];
  /** The best few, for the scenes front. */
  leads: Scene[];
  families: Family[];
  count: Count;
}

const LEADS = 6;
function leadsOf(code: string, scenes: Scene[]): Scene[] {
  const ready = scenes.filter((s) => s.ready && s.cover);
  const named = ((leadsFile.leads as Record<string, string[]>)[code] ?? []).map((id) => ready.find((s) => s.id === id)).filter((s): s is Scene => Boolean(s));
  return [...new Set([...named, ...ready])].slice(0, LEADS);
}

function groupProject(p: Project): ProjectGroup {
  const scenes = SCENES.filter((s) => s.project === p.code).sort((a, b) => a.n - b.n);
  const families: Family[] = [];
  for (const s of scenes) {
    let f = families.find((x) => x.family === s.family);
    if (!f) {
      f = { id: `${p.code}-${s.family.replace(/_/g, '-')}`, family: s.family, name: s.familyName, held: s.held, scenes: [], count: count([]) };
      families.push(f);
    }
    f.scenes.push(s);
  }
  for (const f of families) f.count = count(f.scenes);
  return { ...p, href: `/scenes/${p.code}/`, scenes, leads: leadsOf(p.code, scenes), families, count: count(scenes) };
}

const codes = [...new Set(SCENES.map((s) => s.project))];
export const PROJECTS: ProjectGroup[] = [
  ...KNOWN.filter((p) => codes.includes(p.code)),
  ...codes
    .filter((c) => !KNOWN.some((p) => p.code === c))
    .map((c) => ({ code: c, name: SCENES.find((s) => s.project === c)?.projectName ?? c, sig: 'sig-none' })),
].map(groupProject);

export const TOTAL: Count = count(SCENES);

/** Scenes that have a page, in number order inside their project. */
export const PAGED: Scene[] = PROJECTS.flatMap((p) => p.scenes.filter((s) => s.href));

/** The date of the delivery the counts come from, for a caption. */
export function takenDate(): string {
  const t = (scenesFile as { taken?: string }).taken;
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  return `${String(d.getUTCDate()).padStart(2, '0')} ${m} ${d.getUTCFullYear()}`;
}

// ---------- Film sets ----------

export interface Fact { label: string; value: string }
export interface Clip {
  title: string;
  web?: { media: string; width: number; height: number; seconds: number; bytes: number } | null;
  /** The lighter copy for small screens. */
  phone?: { media: string; width: number; height: number; bytes: number } | null;
  poster?: Picture | null;
}
export interface FilmSet {
  slug: string;
  name: string;
  story: string;
  note: string;
  description: string;
  facts: Fact[];
  images: Picture[];
  clips: Clip[];
  credits: string[];
  share_alike: boolean;
  /** 'Finished', or 'New' while the set is still being made. */
  status?: string;
  no: string;
  /** What every stamp on the set says, from its status. */
  stamp: Status;
  hero: Picture | null;
  href: string;
}

// No walk is offered yet, so lines about the walkable copy are left off the page.
const aboutWalk = /\bwalk/i;
const sentences = (text: string) => text.split(/(?<=\.)\s+/).filter(Boolean);

export const FILM_SETS: FilmSet[] = (setsFile.sets as unknown as Omit<FilmSet, 'no' | 'stamp' | 'hero' | 'href'>[]).map((s, i) => {
  const images = (s.images ?? []).filter(usable);
  return {
    ...s,
    note: sentences(s.note ?? '').filter((x) => !aboutWalk.test(x)).join(' '),
    facts: (s.facts ?? []).filter((f) => !aboutWalk.test(f.label)),
    images,
    clips: s.clips ?? [],
    credits: s.credits ?? [],
    no: String(i + 1).padStart(2, '0'),
    stamp: s.status === 'Finished' ? 'ready' : 'in production',
    hero: images.find((x) => x.name === 'hero') ?? images[0] ?? null,
    href: `/scenes/sets/${s.slug}/`,
  };
});

export const STILLS_NOTE: string = (setsFile as { stills_note?: string }).stills_note ?? '';

/** The licence line for a set that builds on SCP Foundation material. */
export interface ShareAlike { entry: string; entryHref: string; author: string; licenceHref: string }
export function shareAlike(set: FilmSet): ShareAlike | null {
  if (!set.share_alike) return null;
  const line = set.credits.find((c) => /SCP Foundation/i.test(c)) ?? '';
  const entry = (line.match(/Entry:\s*([A-Za-z0-9-]+)/) ?? [])[1] ?? '';
  const author = ((line.match(/\bby\s+([^.,;]+)[.,;]/i) ?? [])[1] ?? '').trim();
  return {
    entry,
    entryHref: entry ? `https://scp-wiki.wikidot.com/${entry.toLowerCase()}` : 'https://scp-wiki.wikidot.com/',
    author,
    licenceHref: 'https://creativecommons.org/licenses/by-sa/3.0/',
  };
}

export const megabytes = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
