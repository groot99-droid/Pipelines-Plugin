// The home set is one variable. A set is a still at three widths, a slug line,
// and five marks: where each section sits in the picture, as a share of its
// width and height. The live 3D set will replace the marks with door targets.
import tb640 from '../assets/home/ten-bells-640.webp';
import tb1280 from '../assets/home/ten-bells-1280.webp';
import tb1920 from '../assets/home/ten-bells-1920.webp';
import ga640 from '../assets/home/galleries-640.webp';
import ga1280 from '../assets/home/galleries-1280.webp';
import ga1920 from '../assets/home/galleries-1920.webp';
import type { Status } from './site';

export interface Mark {
  x: number;
  y: number;
  thing: string;
}
export interface HomeSet {
  key: string;
  name: string;
  slug: string;
  note: string;
  /** Where the set itself stands: accepted sets are ready. */
  status: Status;
  alt: string;
  images: ImageMetadata[];
  /** One mark per section, in section order. */
  marks: Mark[];
}

export const SETS: Record<string, HomeSet> = {
  'ten-bells': {
    key: 'ten-bells',
    name: 'The Ten Bells',
    slug: 'INT. THE TEN BELLS. NIGHT',
    note: 'One of ten finished sets',
    status: 'ready',
    alt: 'The Ten Bells, a Victorian pub set. A long wooden bar under a sign that reads Fine Ales and Stout, shelves of bottles behind it, green tiles on the wall.',
    images: [tb640, tb1280, tb1920],
    marks: [
      { x: 85, y: 41, thing: 'the back bar' },
      { x: 16.5, y: 36, thing: 'the notice on the wall' },
      { x: 35.5, y: 42, thing: 'the beer pumps' },
      { x: 17.5, y: 60, thing: 'the till' },
      { x: 54.6, y: 62, thing: 'the bell on the counter' },
    ],
  },
  galleries: {
    key: 'galleries',
    name: 'The Galleries',
    slug: 'INT. THE GALLERIES. NIGHT',
    note: 'From Look Over There',
    status: 'in production',
    alt: 'The Galleries, a museum hall set. Red walls hung with framed pictures of other scenes, an arched door on the left, a columned door at the far end, figures in armour on plinths.',
    images: [ga640, ga1280, ga1920],
    marks: [
      { x: 10.5, y: 43, thing: 'the arched door' },
      { x: 26.5, y: 30, thing: 'the pictures on the far wall' },
      { x: 54.6, y: 33, thing: 'the door at the far end' },
      { x: 30.5, y: 61, thing: "the cleaner's cart" },
      { x: 92, y: 40, thing: 'the door on the right' },
    ],
  },
};

/** The set the home page ships with. */
export const HOME_SET = 'ten-bells';

export function srcset(set: HomeSet): string {
  return set.images.map((i) => `${i.src} ${i.width}w`).join(', ');
}
