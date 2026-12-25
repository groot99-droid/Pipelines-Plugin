// The shape of web/site/src/data/esc.json (written by web/scripts/build-esc.mjs)
// and the one place that turns a media path into an address.
import data from '../../data/esc.json';

export interface EscPic { src: string; width: number; height: number }
export interface EscArt { alt: string; small: EscPic; tile: EscPic; card: EscPic }
export interface EscMode { key: string; name: string; layer: '2D' | '1D'; play: string }
export interface EscEpisode { n: number; slug: string; title: string; premise: string; play: string; art: EscArt | null; modes: EscMode[] }
export interface EscGame {
  no: string;
  slug: string;
  title: string;
  premise: string;
  status: 'prototype' | 'held';
  held: boolean;
  note?: string;
  play?: string;
  art: EscArt | null;
  modes?: EscMode[];
  episodes?: EscEpisode[];
}

export const ESC = data as unknown as {
  source: { repo: string; commit: string };
  play: string;
  counts: { games: number; playable: number; prototypes: number; two_d: number; one_d: number };
  games: EscGame[];
};

const MEDIA = (import.meta.env.PUBLIC_MEDIA_BASE || '/media').replace(/\/$/, '');
export const mediaUrl = (path: string) => `${MEDIA}/${path}`;

/** The order of the art at the top of the page: the bright frames first, the two darkest last of the pictures, and a
    game with no picture after them. A game not named here comes before those. The numbers stay the catalogue's. */
const BRIGHT = ['endless-temple', 'heartstream', 'lira-calyx', 'lord-of-the-sea', 'missing-campsites', 'wrymwretch'];
const DARKEST = ['stuffed-ones', 'behind-the-peephole'];
const place = (g: EscGame) => {
  if (!g.art) return 1000;
  if (DARKEST.includes(g.slug)) return 500 + DARKEST.indexOf(g.slug);
  return BRIGHT.includes(g.slug) ? BRIGHT.indexOf(g.slug) : 100;
};
export const BY_LIGHT = (games: EscGame[]): EscGame[] => [...games].sort((a, b) => place(a) - place(b));

export const allModes = (g: EscGame): EscMode[] => (g.episodes ? g.episodes.flatMap((e) => e.modes) : g.modes ?? []);
export const tally = (modes: EscMode[]) => {
  const two = modes.filter((m) => m.layer === '2D').length;
  return `${modes.length} prototypes: ${two} 2D, ${modes.length - two} 1D`;
};
