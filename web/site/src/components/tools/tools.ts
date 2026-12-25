// The tools, read from the one data file. Pages and parts import from here.
import data from '../../data/tools/tools.json';
import examples from '../../data/tools/examples.json';

export interface Job { what: string; code?: string; text?: string }
export interface Tool {
  slug: string;
  no: string;
  name: string;
  line: string;
  form: 'browser' | 'install' | 'elsewhere' | 'docs';
  /** Which part of the list it stands in: what a visitor wants to do. */
  group: string;
  /** What a visitor must have to use it. */
  needs: string;
  formNote: string;
  status: 'ready' | 'in production' | 'prototype';
  version: string;
  licence: string;
  folder: string;
  guide?: string;
  live?: { label: string; href: string }[];
  install: { text: string; code: string[] };
  stages?: string[];
  jobs: Job[];
  out: string;
  /** What its film will show. No page prints this until there is a film. */
  video: string;
  notes: string[];
}

/** A true example: a command with what it printed (a line [...] is where it was cut), or a picture. */
export interface Example {
  title: string;
  note?: string;
  code?: string;
  out?: string[];
  /** The name of a picture in src/assets, without its width. */
  picture?: string;
  alt?: string;
  href?: string;
  label?: string;
}

export const TOOLS = data.tools as Tool[];
/** The groups of the list, in order, each with its tools in the order of their numbers. */
export const GROUPS = data.groups.map((g) => ({ ...g, tools: TOOLS.filter((t) => t.group === g.id) }));
export const EXAMPLES = examples as Record<string, Example>;
export const FORMS = data.forms as Record<Tool['form'], string>;
export const REPO = data.repo;

/** The address of a folder or file in the one public repository. */
export function repoLink(path: string): string {
  const kind = /\.[a-z0-9]+$/i.test(path) ? 'blob' : 'tree';
  return `${REPO}/${kind}/main/${path}`;
}

/** The live page of a tool's longer guide: docs/<name>.html in the repository is served at <docs>/<name>.html. */
export function guideLink(guide: string): string {
  return `${data.docs}/${guide.replace(/^docs\//, '')}`;
}
