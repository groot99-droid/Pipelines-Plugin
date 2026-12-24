// The Blender files the scene pages offer. Read at build time only: a page carries its own file's addresses and
// no other, and no script carries the list. Made by web/scripts/take-blends.mjs.
import snapshot from '../../data/blends.snapshot.json';
import holdFile from '../../data/blends-hold.json';
import { SCENES } from './data';
import type { Scene } from './data';

export interface Blend {
  id: string;
  /** The name it is saved under. */
  name: string;
  bytes: number;
  sha256: string;
  /** The pieces, in joining order. */
  urls: string[];
  piece_bytes: number[];
  /** Whether all it needs is in the file; null when that is not known. */
  complete: boolean | null;
  /** What is missing, in the words of the list. Only on a file that is not complete. */
  needs?: string[];
}

const held = new Set(holdFile.hold.map((h) => h.id));
const byId = new Map((snapshot.scenes as Blend[]).map((b) => [b.id, b]));

/** The file of a scene, or null. A held scene, or one with no page, has none whatever the list says. */
export function blendOf(s: Scene): Blend | null {
  if (s.held || !s.href || held.has(s.id)) return null;
  return byId.get(s.id) ?? null;
}

/** How many ready scenes offer their file. */
export const READY_WITH_BLEND = SCENES.filter((s) => s.ready && blendOf(s)).length;

/** What is not in the file, as a short fact and as a sentence; null when the list does not say that something is missing. */
export function missingFrom(b: Blend): { fact: string; line: string } | null {
  if (b.complete !== false) return null;
  const needs = (b.needs ?? []).join('; ');
  if (/textures are not packed/i.test(needs)) return { fact: 'Not in this file', line: 'Textures are not in this file. Surfaces will show pink.' };
  const picture = needs.match(/unpacked image: ([\w.-]+)/i)?.[1];
  if (picture) return { fact: 'One picture is missing', line: `One picture is not in this file: ${picture}.` };
  return { fact: 'Something is missing', line: 'This file is not complete on its own. Some of what the scene uses is not in it.' };
}
