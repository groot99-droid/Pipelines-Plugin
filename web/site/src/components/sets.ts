// The home set is one variable. A set is a still at three widths, a slug line,
// and five marks: where each section sits in the picture, as a share of its
// width and height. The live 3D set will replace the marks with door targets.
import tb640 from '../assets/home/ten-bells-640.webp';
import tb1280 from '../assets/home/ten-bells-1280.webp';
import tb1920 from '../assets/home/ten-bells-1920.webp';
import ga640 from '../assets/home/galleries-640.webp';
import ga1280 from '../assets/home/galleries-1280.webp';
import ga1920 from '../assets/home/galleries-1920.webp';
import tbSet640 from '../assets/home/ten-bells-set-640.webp';
import tbSet1280 from '../assets/home/ten-bells-set-1280.webp';
import tbSet1920 from '../assets/home/ten-bells-set-1920.webp';
import { ten_bells } from '../three/stops/ten_bells.js';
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

// ---------- The live home set ----------
// The home page shows a still shot from the live set's opening stop, so the live
// picture lands exactly on it. Marks are not placed by hand: each is the stop's
// "anchor" (a thing in the room) seen from the opening stop, worked out here with
// the same camera the viewer uses. The route is in three/stops/.
export interface LiveStop {
  /** The stop's id in the route; also the section key. */
  id: string;
  label: string;
  /** How the mark's thing is named in a sentence: "the back bar". */
  thing: string;
}
export interface LiveSet extends HomeSet {
  /** The set's folder and file name under <media base>/sets/. */
  folder: string;
  /** The bar seen square on, for screens too narrow to hold the wide shot. */
  narrow: ImageMetadata[];
  /** Each packed file's size unpacked, by its suffix: what a loading percentage is counted against. */
  bytes: Record<string, number>;
  opening: string;
  stops: LiveStop[];
}

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => { const n = Math.hypot(...a); return [a[0] / n, a[1] / n, a[2] / n]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Where a point of the room falls in a 16:9 picture taken from a stop, in percent. Z is up. */
export function seenFrom(stop: { position: number[]; lookAt: number[]; fov?: number }, point: number[]): { x: number; y: number } {
  const eye = stop.position as V3;
  const forward = unit(sub(stop.lookAt as V3, eye));
  const right = unit(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  const d = sub(point as V3, eye);
  const t = Math.tan((((stop.fov || 60) / 2) * Math.PI) / 180);
  const depth = dot(d, forward);
  const round = (n: number) => Math.round(n * 10) / 10;
  return { x: round((dot(d, right) / (depth * t * (16 / 9)) + 1) * 50), y: round((1 - dot(d, up) / (depth * t)) * 50) };
}

const THINGS: Record<string, string> = {
  scenes: 'the back bar',
  esc: 'the boxing bill',
  games: 'the card table',
  tools: 'the beer pumps',
  work: 'the hearth',
};
const tbStops = ten_bells.stops.filter((s) => 'id' in s && s.id) as Array<{ id: string; label: string; position: number[]; lookAt: number[]; fov?: number; anchor?: number[] }>;
const tbOpening = tbStops[0];

/** The home page's set, live. Section order is the order of SECTIONS in site.ts. */
export const HOME_LIVE: LiveSet = {
  ...SETS['ten-bells'],
  // True of both pictures: the wide shot from the door and the square-on bar that narrow screens get.
  alt: 'The Ten Bells, a Victorian pub set. A long wooden bar under a board that reads Fine Ales and Stout, with shelves of bottles behind it.',
  images: [tbSet640, tbSet1280, tbSet1920],
  narrow: [tb640, tb1280],
  folder: 'ten_bells',
  bytes: { '2048q16': 8014736, '1024q16': 5961084 },
  opening: tbOpening.id,
  stops: tbStops.map((s) => ({ id: s.id, label: s.label, thing: THINGS[s.id] || '' })),
  marks: ['scenes', 'esc', 'games', 'tools', 'work'].map((key) => {
    const stop = tbStops.find((s) => s.id === key)!;
    return { ...seenFrom(tbOpening, stop.anchor!), thing: THINGS[key] };
  }),
};
