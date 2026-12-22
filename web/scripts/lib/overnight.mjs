// The overnight check: one verdict per still, in <room3d>/refine/qwen/tonight.jsonl.
// Only the scene, the box, the camera and the verdict are read. The fault text is not carried anywhere.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const IMAGE = /^stills\/tonight\/(\d+)\/(esc|lot|wdi|itn)\/(.+)\/stills_final\/([^/]+)\.jpe?g$/i;

// Map: scene id -> { box: { camera: 'ok' | 'minor' | 'reject' | ... } }. Empty when the file is not there.
export function readVerdicts(room) {
  const file = join(room, 'refine', 'qwen', 'tonight.jsonl');
  const out = new Map();
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const m = IMAGE.exec(String(row.image || '').replaceAll('\\', '/'));
    if (!m) continue;
    const id = `${m[2]}/${m[3]}`;
    if (!out.has(id)) out.set(id, {});
    ((out.get(id))[m[1]] ??= {})[m[4]] = String(row.verdict || '');
  }
  return out;
}

// The box a still came from, read from its address or its path. null when it cannot be told.
export function boxOf(still) {
  const m = /(?:^|\/)night2\/(\d+)\//.exec(still.path || '') || /\/night2\/(\d+)\/out\//.exec(still.url || '');
  return m ? m[1] : null;
}
