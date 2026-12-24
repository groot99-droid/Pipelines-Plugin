// Shared helpers for the data scripts. Nothing here writes a path from this machine into a file:
// input folders come from options or from HUB_ROOM3D and HUB_MEDIA_DIR, and are only ever read.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const WEB = join(REPO, 'web');
export const DATA = join(WEB, 'site', 'src', 'data');
export const SCHEMAS = join(WEB, 'schemas');

export const PROJECTS = {
  esc: { name: 'esc-ZINE99', inventory: 'esc-ZINE99' },
  lot: { name: 'Look Over There', inventory: 'Look Over There' },
  wdi: { name: 'Who-Did-It', inventory: 'Who-Did-It' },
  itn: { name: 'The Intern', inventory: 'The Intern' },
};
export const PROJECT_CODES = Object.keys(PROJECTS);
export const CODE_OF = Object.fromEntries(PROJECT_CODES.map((c) => [PROJECTS[c].inventory, c]));

// Where the scene stills live on the public host. The stand-in builds addresses from this;
// a real delivery file carries its own.
export const STILLS_HOST = 'https://raw.githubusercontent.com/groot99-droid/blender-scenes';
// Every place a real delivery's stills may come from: the first repository filled up on 23 December,
// so later stills sit in a second one. A still is downloaded from these and from nowhere else.
export const STILLS_HOSTS = [STILLS_HOST, 'https://raw.githubusercontent.com/groot99-droid/blender-scenes-2'];
export const onStillsHost = (url) => typeof url === 'string' && STILLS_HOSTS.some((h) => url.startsWith(h + '/'));

// The same test the output check uses: a drive letter that is not a URL scheme, or a user folder.
export const LOCAL_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/](?![\\/])(?=[A-Za-z_])|[\\/]Users[\\/][^\\/"'\s]+[\\/]|AppData[\\/]/;

// Held scenes: this family shows as a title slate everywhere and never carries a still.
export const HELD_FAMILIES = new Set(['esc/man-eater']);
// Single scenes that are held, by id, with the reason: web/site/src/data/scenes-hold.json. A held scene is a title slate.
export const heldScenes = () => {
  const file = new URL('../../site/src/data/scenes-hold.json', import.meta.url);
  try { return new Set((JSON.parse(readFileSync(file, 'utf8')).scenes || []).map((s) => s.id)); } catch { return new Set(); }
};
// File names that are never listed, whatever a delivery file says.
export const NEVER_LISTED = [/n7_windigo/i, /(^|\/)plan\.jpe?g$/i];
export const neverListed = (nameOrUrl) => {
  let s = String(nameOrUrl);
  try { s = decodeURIComponent(s); } catch { /* keep as it is */ }
  return NEVER_LISTED.some((re) => re.test(s));
};

export function args() {
  const out = { _: [] };
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) {
      const k = a[i].slice(2);
      if (i + 1 < a.length && !a[i + 1].startsWith('--')) out[k] = a[++i];
      else out[k] = true;
    } else out._.push(a[i]);
  }
  return out;
}

function fromRepo(p) {
  return isAbsolute(p) ? p : resolve(REPO, p);
}
// The folder that holds refine/, refine_out/ and site/.
export function room3dDir(a = {}) {
  return fromRepo(a.room3d || process.env.HUB_ROOM3D || '../room-3d');
}
// The folder outside git that takes resized media.
export function mediaDir(a = {}) {
  return fromRepo(a.media || process.env.HUB_MEDIA_DIR || '../hub-media-local');
}

export const readJson = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));

export function writeText(p, text) {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  writeFileSync(tmp, text);
  renameSync(tmp, p);
}
export const writeJson = (p, v) => writeText(p, JSON.stringify(v, null, 1) + '\n');

// One row per line: a change to one scene is a one-line change in git.
export function writeRows(p, head, key, rows) {
  const top = JSON.stringify(head, null, 1).replace(/\n?\}\s*$/, '');
  const lead = Object.keys(head).length ? top + ',\n' : '{\n';
  const body = rows.map((r) => '  ' + JSON.stringify(r)).join(',\n');
  writeText(p, `${lead} ${JSON.stringify(key)}: [\n${body}\n ]\n}\n`);
}

// An object with one entry per line.
export function writeMap(p, head, key, map) {
  const top = JSON.stringify(head, null, 1).replace(/\n?\}\s*$/, '');
  const body = Object.keys(map).map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(map[k])}`).join(',\n');
  writeText(p, `${top},\n ${JSON.stringify(key)}: {\n${body}\n }\n}\n`);
}

export function readTsv(p) {
  const lines = readFileSync(p, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.length);
  const cols = lines[0].split('\t');
  return lines.slice(1).map((l) => {
    const v = l.split('\t');
    return Object.fromEntries(cols.map((c, i) => [c, v[i] ?? '']));
  });
}

export const slugOf = (scene) => scene.toLowerCase().replaceAll('/', '--');

// "corridors_a" -> "Corridors a"; "gbi_B1_2" -> "Gbi B1 2"; "creek-trail" -> "Creek trail".
export function tidyTitle(scene) {
  const leaf = scene.split('/').pop();
  const words = leaf.replace(/[_-]+/g, ' ').trim().split(/\s+/);
  const t = words.map((w) => (/\d/.test(w) && /[A-Za-z]/.test(w) ? w.toUpperCase() : w)).join(' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// "RF_Cam_Story_05_silhouette" -> "Story 05 silhouette"; "n6_back_office" -> "Back office"; "s3_summit_night" -> "Summit night"; "1_arrival" -> "Arrival".
export function cameraLabel(camera) {
  let s = camera.replace(/^RF_Cam_/, '').replace(/^HM_/, '').replace(/^[a-z]\d*[_-]/, '').replace(/^\d+_/, '');
  s = s.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  if (!s) s = camera;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// A file name that is safe on every host: letters, digits, dash, underscore.
export const safeName = (s) => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'still';

export function cameraOfUrl(url) {
  const last = url.split(/[?#]/)[0].split('/').pop() || '';
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* keep */ }
  return name.replace(/\.[A-Za-z0-9]+$/, '');
}

export function fail(lines, code = 1) {
  for (const l of [].concat(lines)) console.error(l);
  process.exit(code);
}

export function exists(p) {
  return existsSync(p);
}
