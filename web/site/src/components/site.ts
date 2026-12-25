// The words and numbers every page shares. Every count is worked out here from
// the data files, so a new delivery or a new game changes the pages by itself.
import scenesFile from '../data/scenes.json';
import setsFile from '../data/film-sets.json';
import modelsFile from '../data/models.json';
import esc from '../data/esc.json';
import toolsFile from '../data/tools/tools.json';
import hub from '../data/hub.json';

/** The colour of the paper, for the browser's own bar. The same as --paper in styles/tokens.css. */
export const PAPER = '#efeadd';

/** The linked works in some registry sections, in the order the pages list them. */
const entriesIn = (sections: string[]) =>
  hub.entries
    .filter((e) => sections.includes(e.section) && (e as { enabled?: boolean }).enabled !== false)
    .sort((a, b) => sections.indexOf(a.section) - sections.indexOf(b.section) || a.order - b.order);
const GAMES = entriesIn(['games']);
const WORKS = entriesIn(['strategy', 'world-building', 'other-work']);
const GAME_TITLES = GAMES.map((e) => e.entry.title);
const WORK_TITLES = WORKS.map((e) => e.entry.title);

/** "3 live, 1 prototype": what a list of linked works comes to. The Games and Work pages say it, and so do their stamps on the home page. */
export const tallyOf = (statuses: string[]): string =>
  ['live', 'prototype', 'in production']
    .map((s) => [statuses.filter((x) => x === s).length, s] as const)
    .filter(([n]) => n > 0)
    .map(([n, s]) => `${n} ${s}`)
    .join(', ');

export const COUNTS = {
  scenes: scenesFile.scenes.length,
  /** Scenes with their stills; the rest are title slates. */
  scenesReady: scenesFile.scenes.filter((s) => s.state === 'ready').length,
  projects: new Set(scenesFile.scenes.map((s) => s.project)).size,
  sets: setsFile.sets.length,
  /** Sets the data calls finished; the rest are still being made. */
  setsFinished: setsFile.sets.filter((s) => s.status === 'Finished').length,
  models: modelsFile.models.length,
  /** ESC-zine99: games in design, and the prototypes cut from them. */
  games: esc.games.length,
  prototypes: esc.counts.prototypes,
  tools: toolsFile.tools.length,
  liveTools: toolsFile.tools.filter((t) => t.form === 'browser').length,
  /** Linked works: the games with a page of their own, and the rest. */
  titles: GAME_TITLES.length,
  works: WORK_TITLES.length,
};

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** A small number as a word; from thirteen on, figures. */
export const inWords = (n: number): string => WORDS[n] ?? String(n);
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const plural = (n: number, one: string, more: string) => (n === 1 ? one : more);
const list = (t: string[]) => (t.length < 2 ? t.join('') : `${t.slice(0, -1).join(', ')} and ${t[t.length - 1]}`);
const c = COUNTS;
const inProjects = `${c.scenes} scenes in ${inWords(c.projects)} ${plural(c.projects, 'project', 'projects')}`;
// The film sets are not among the scenes: they are counted apart.
const filmSets =
  c.setsFinished === c.sets
    ? `${c.sets} finished ${plural(c.sets, 'film set', 'film sets')}`
    : `${c.sets} ${plural(c.sets, 'film set', 'film sets')}, ${inWords(c.setsFinished)} finished`;

export const SITE = {
  title: 'ROSW',
  /** What the four letters stand for. In the foot of every page and at the head of the home page's introduction. */
  name: 'Resonant Origins Studio Works',
  line: 'Film sets, games and the tools that made them.',
  /** Follows the name in a page's description, and "The studio" under the name on the home page. One plain sentence, then three figures and no more. */
  makes: 'makes film sets, games and the tools behind them.',
  figures: `There are ${c.sets} film sets and ${c.scenes} scenes to look at, and ${c.prototypes} playable prototypes.`,
  licence: 'All rights reserved, except where a page says otherwise.',
};

/** The introduction in one line, for a page's description. */
export const ABOUT = `${SITE.name} ${SITE.makes} ${SITE.figures}`;

export type Status = 'ready' | 'in production' | 'prototype';

export interface Section {
  no: string;
  key: 'scenes' | 'esc' | 'games' | 'tools' | 'work';
  title: string;
  /** Title broken into lines for display type. */
  lines: string[];
  nav: string;
  href: string;
  sig: string;
  slug: string;
  what: string;
  action: string;
  status: Status;
  /** What the stamp says, where the section's own page says more than one word. */
  stamp?: string;
}

export const SECTIONS: Section[] = [
  {
    no: '01',
    key: 'scenes',
    title: 'Scenes',
    lines: ['Scenes'],
    nav: 'Scenes',
    href: '/scenes/',
    sig: 'sig-scenes',
    slug: 'INT. and EXT. / day and night',
    what: `${inProjects}. ${capital(filmSets)}. ${c.models} models.`,
    action: 'See the scenes',
    status: 'ready',
    stamp: `${c.scenesReady} ready`,
  },
  {
    no: '02',
    key: 'esc',
    title: 'ESC-zine99',
    lines: ['ESC-zine99'],
    nav: 'ESC-zine99',
    href: '/esc-zine99/',
    sig: 'sig-esc',
    slug: 'A zine of games',
    what: `${c.games} games in design. ${c.prototypes} playable prototypes.`,
    action: 'Play a prototype',
    status: 'prototype',
  },
  {
    no: '03',
    key: 'games',
    title: 'Games',
    lines: ['Games'],
    nav: 'Games',
    href: '/games/',
    sig: 'sig-games',
    slug: `${capital(inWords(c.titles))} ${plural(c.titles, 'title', 'titles')}`,
    what: `${list(GAME_TITLES)}.`,
    action: 'Open the games',
    status: 'ready',
    stamp: tallyOf(GAMES.map((e) => e.entry.status)),
  },
  {
    no: '04',
    key: 'tools',
    title: 'Tools',
    lines: ['Tools'],
    nav: 'Tools',
    href: '/tools/',
    sig: 'sig-tools',
    slug: 'Workshop',
    what: `${c.tools} tools. ${c.liveTools} ${plural(c.liveTools, 'runs', 'run')} in the browser, with no account and no cost.`,
    action: 'Use the tools',
    status: 'ready',
    stamp: `${toolsFile.tools.filter((t) => t.status === 'ready').length} ready`,
  },
  {
    no: '05',
    key: 'work',
    title: 'World building and other work',
    lines: ['World building', 'and other work'],
    nav: 'Work',
    href: '/work/',
    sig: 'sig-work',
    slug: 'Second unit',
    what: `${list(WORK_TITLES)}.`,
    action: 'Read the work',
    status: 'ready',
    stamp: tallyOf(WORKS.map((e) => e.entry.status)),
  },
];

/** The picture a page shows when it is shared: one per section, and one for everything else.
    Drawn at /lab/cards/, saved to public/cards/ by web/scripts/build-share-cards.mjs. */
export interface Card {
  key: 'default' | Section['key'];
  /** The one line on the card. */
  line: string;
  /** The film set in the picture: only sets that are the author's own from end to end. */
  slug: string;
  still: string;
  alt: string;
}
export const CARD_SIZE = { width: 1200, height: 630 };
export const cardPath = (key: Card['key']) => `/cards/${key}.jpg`;
export const CARDS: Card[] = [
  {
    key: 'default',
    line: SITE.line,
    slug: 'INT. THE TEN BELLS. NIGHT',
    still: 'sets-stills/ten-bells/hero',
    alt: `${SITE.title}. ${SITE.line} A slate beside the Ten Bells pub set: a long bar with shelves of bottles.`,
  },
  {
    key: 'scenes',
    line: `${inProjects}, and ${filmSets}.`,
    slug: 'EXT. WHITECHAPEL 1888. NIGHT',
    still: 'sets-stills/whitechapel-1888/night__WC2_Dorset',
    alt: 'Scenes. A slate beside the Whitechapel street set at night: wet cobbles, gas lamps and a cart.',
  },
  {
    key: 'esc',
    line: `${c.games} games in design. ${c.prototypes} playable prototypes.`,
    slug: "INT. MILLER'S COURT. NIGHT",
    still: 'sets-stills/millers-court/hero',
    alt: "ESC-zine99. A slate beside the Miller's Court set: a small room with a bed, a lit fire and a table.",
  },
  {
    key: 'games',
    line: `${capital(inWords(c.titles))} ${plural(c.titles, 'game', 'games')} you can open in a browser.`,
    slug: 'INT. THE TEN BELLS. NIGHT',
    still: 'sets-stills/ten-bells/PUB2_TableClose',
    alt: 'Games. A slate beside a table in the Ten Bells set, with dominoes and pewter mugs on it.',
  },
  {
    key: 'tools',
    line: `${c.tools} tools. ${c.liveTools} ${plural(c.liveTools, 'runs', 'run')} in your browser, with no account.`,
    slug: 'INT. THE TEN BELLS. NIGHT',
    still: 'sets-stills/ten-bells/PUB2_PumpClose',
    alt: 'Tools. A slate beside the beer pumps on the bar of the Ten Bells set.',
  },
  {
    key: 'work',
    line: `${list(WORK_TITLES)}.`,
    slug: 'INT. LEMAN STREET. NIGHT',
    still: 'sets-stills/leman-street/hero',
    alt: 'World building and other work. A slate beside the Leman Street police station set: a long counter under green lamps.',
  },
];
/** The card of a section, or the default card. */
export const cardFor = (key = ''): Card => CARDS.find((x) => x.key === key) ?? CARDS[0];

export const PAGES = [
  { no: '06', title: 'Credits', href: '/credits/' },
  { no: '07', title: 'Privacy', href: '/privacy/' },
];

export function buildDate(): string {
  const d = new Date();
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${String(d.getDate()).padStart(2, '0')} ${m} ${d.getFullYear()}`;
}
