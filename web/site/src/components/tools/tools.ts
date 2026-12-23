// The tools, read from the one data file. Pages and parts import from here.
import data from '../../data/tools/tools.json';

export interface Job { what: string; code?: string; text?: string }
export interface Tool {
  slug: string;
  no: string;
  name: string;
  line: string;
  form: 'browser' | 'install' | 'docs';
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
  video: string;
  notes: string[];
}

export const TOOLS = data.tools as Tool[];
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
