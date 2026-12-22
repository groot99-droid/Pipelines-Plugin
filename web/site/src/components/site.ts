// The words and numbers every page shares. Counts are the launch figures;
// change them here and nowhere else.
export const SITE = {
  title: 'ROSW',
  line: 'Film sets, games and the tools that made them.',
  about:
    'One production, kept in one place. 407 scenes in four projects, each built in code, ten of them finished film sets. 11 games with 84 playable prototypes. The 14 tools that made them, three of which run in your browser.',
  licence: 'All rights reserved, except where a page says otherwise.',
};

export const COUNTS = {
  scenes: 407,
  projects: 4,
  sets: 10,
  models: 74,
  games: 11,
  prototypes: 84,
  tools: 14,
  liveTools: 3,
};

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
    what: '407 scenes in four projects. 10 are finished film sets. 74 models.',
    action: 'See the scenes',
    status: 'in production',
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
    what: '11 games in design. 84 playable prototypes.',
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
    slug: 'Five titles',
    what: 'Look Over There, Who-Did-It, The Intern, Right Door Wrong Exit and Strategy Planner.',
    action: 'Open the games',
    status: 'in production',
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
    what: '14 tools. 3 run in the browser, with no account and no cost.',
    action: 'Use the tools',
    status: 'in production',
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
    what: 'World building, Juniper Collective and gamechat.',
    action: 'Read the work',
    status: 'in production',
  },
];

export const PAGES = [
  { no: '06', title: 'Credits', href: '/credits/' },
  { no: '07', title: 'Privacy', href: '/privacy/' },
];

export function buildDate(): string {
  const d = new Date();
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${String(d.getDate()).padStart(2, '0')} ${m} ${d.getFullYear()}`;
}
