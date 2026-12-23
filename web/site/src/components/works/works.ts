// The linked works, read from the registry (web/hub.json) and the covers made by
// web/scripts/build-covers.mjs. Pages take what they need by registry section.
import hub from '../../../../hub.json';
import coverData from '../../assets/covers/covers.json';

export type WorkStatus = 'live' | 'prototype' | 'in production';
export interface WorkLink { label: string; href: string; kind: 'play' | 'site' | 'download' | 'source' | 'docs' }
export interface WorkItem { title: string; href?: string; summary?: string }
export interface WorkCover { alt: string; note?: string; creditLine?: string; creditSource?: string; large: ImageMetadata; small: ImageMetadata }
export interface Work {
  id: string;
  title: string;
  summary: string;
  status: WorkStatus;
  links: WorkLink[];
  items: WorkItem[];
  cover: WorkCover | null;
}

const pictures = import.meta.glob<ImageMetadata>('../../assets/covers/*.webp', { eager: true, import: 'default' });
const picture = (file: string) => pictures[`../../assets/covers/${file}`];

interface CoverRecord { id: string; typeset?: boolean; alt?: string; note?: string; credit_line?: string; credit_source?: string; files?: Record<string, string> }
const covers = new Map((coverData.covers as CoverRecord[]).map((c) => [c.id, c]));

function coverOf(id: string): WorkCover | null {
  const c = covers.get(id);
  if (!c || c.typeset || !c.files) return null;
  const large = picture(c.files['1200x630']);
  const small = picture(c.files['600x315']);
  if (!large || !small) throw new Error(`cover files missing for ${id}: run web/scripts/build-covers.mjs`);
  return { alt: c.alt ?? '', note: c.note, creditLine: c.credit_line, creditSource: c.credit_source, large, small };
}

/** The works of the given registry sections, in the order the sections are named, then by their own order. */
export function worksIn(sections: string[]): Work[] {
  return hub.entries
    .filter((e) => sections.includes(e.section) && (e as { enabled?: boolean }).enabled !== false)
    .sort((a, b) => sections.indexOf(a.section) - sections.indexOf(b.section) || a.order - b.order)
    .map((e) => ({
      id: e.id,
      title: e.entry.title,
      summary: e.entry.summary,
      status: e.entry.status as WorkStatus,
      links: e.entry.links as WorkLink[],
      items: ((e.entry as { items?: WorkItem[] }).items ?? []) as WorkItem[],
      cover: coverOf(e.id),
    }));
}

export const KIND_WORD: Record<WorkLink['kind'], string> = { play: 'Play', site: 'Site', download: 'Download', source: 'Source', docs: 'Guide' };

/** "3 live, 1 prototype" */
export function statusLine(works: Work[]): string {
  return (['live', 'prototype', 'in production'] as WorkStatus[])
    .map((s) => [works.filter((w) => w.status === s).length, s] as const)
    .filter(([n]) => n > 0)
    .map(([n, s]) => `${n} ${s}`)
    .join(', ');
}
