// The join the pages read: catalogue + delivery snapshot + the overnight check (+ resized sizes).
import { join } from 'node:path';
import {
  DATA, PROJECTS, PROJECT_CODES, HELD_FAMILIES, heldScenes, readJson, writeJson, writeRows, neverListed, cameraLabel, safeName, exists,
} from './common.mjs';
import { readVerdicts, boxOf } from './overnight.mjs';

export const FILES = {
  catalogue: join(DATA, 'scene-catalogue.json'),
  snapshot: join(DATA, 'delivery.snapshot.json'),
  standin: join(DATA, 'delivery.standin.json'),
  overnight: join(DATA, 'overnight-ok.json'),
  sizes: join(DATA, 'still-sizes.json'),
  keep: join(DATA, 'stills-keep.json'),
  scenes: join(DATA, 'scenes.json'),
  filmSets: join(DATA, 'film-sets.json'),
  models: join(DATA, 'models.json'),
};

// The overnight check, frozen: { "<scene id>": { "<box>": ["<camera rated ok>", ...] } }.
// Made once from tonight.jsonl and committed, so a later check run cannot move the covers by accident.
export function freezeOvernight(room) {
  const verdicts = readVerdicts(room);
  if (!verdicts.size) return null;
  const out = {};
  for (const id of [...verdicts.keys()].sort()) {
    const boxes = {};
    for (const [box, cams] of Object.entries(verdicts.get(id))) {
      const ok = Object.keys(cams).filter((c) => cams[c] === 'ok' && !neverListed(c)).sort();
      if (ok.length) boxes[box] = ok;
    }
    if (Object.keys(boxes).length) out[id] = boxes;
  }
  return { version: 1, source: 'overnight check of 21 December: stills rated ok, by scene, box and camera', scenes: out };
}

const mediaKey = (cat, camera) => `stills/${cat.project}/${cat.slug}/${safeName(camera)}`;

function shown(cat, st) {
  const o = { camera: st.camera, label: cameraLabel(st.camera), media: mediaKey(cat, st.camera) };
  if (st.url) o.url = st.url;
  if (st.path) o.path = st.path;
  return o;
}

// The stills a ready scene shows. The keep list names cameras in order, each with its caption; the first is the cover.
// A camera the delivery no longer lists drops out and is reported. A scene the list does not know, or one that has
// lost every camera it named, shows its first five. Without a list at all, every still is carried.
export const FALLBACK = 5;
function chosen(cat, mine, keep, warn) {
  if (!keep) return mine.map((st) => shown(cat, st));
  const list = keep.scenes?.[cat.id];
  const out = [];
  for (const [camera, caption] of list || []) {
    const st = mine.find((x) => x.camera === camera);
    if (st) out.push({ ...shown(cat, st), label: caption });
    else warn(`${cat.id}: the kept camera ${camera} is not in the delivery any more, so it drops out`);
  }
  if (out.length) return out;
  warn(`${cat.id}: ${list ? 'no kept camera is left' : 'not in the keep list'}, so it shows its first ${Math.min(FALLBACK, mine.length)}`);
  return mine.slice(0, FALLBACK).map((st) => shown(cat, st));
}

// Every scene with its state and the stills it wants shown. Sizes are not applied yet.
export function joinScenes({ catalogue, snapshot, standin, overnight, keep = null, warn = () => {} }) {
  const delivered = new Map(snapshot.scenes.map((s) => [s.id, s]));
  const earlier = new Map((standin?.scenes || []).map((s) => [s.id, s]));
  const ok = overnight?.scenes || {};
  const scenes = [];
  const heldOne = heldScenes();
  for (const cat of catalogue.scenes) {
    const d = delivered.get(cat.id);
    if (!d) throw new Error(`the delivery snapshot has no entry for ${cat.id}: take a delivery file first`);
    const held = HELD_FAMILIES.has(`${cat.project}/${cat.family}`) || heldOne.has(cat.id);
    const clean = (list) => (list || []).filter((st) => !neverListed(st.url) && !neverListed(st.camera));
    const out = {
      ...cat,
      project_name: PROJECTS[cat.project].name,
      status: d.status,
      state: 'in-production-slate',
      looked_at: d.looked_at ?? null,
      updated: d.updated ?? null,
      cover: null,
      stills: [],
    };
    if (!held) {
      const mine = clean(d.stills);
      if (d.status === 'ready' && mine.length) {
        out.state = 'ready';
        out.stills = chosen(cat, mine, keep, warn);
        out.cover = out.stills[0];
        for (const k of ['clip', 'walk']) if (d[k]) out[k] = d[k];
      } else if (d.status !== 'ready') {
        // A cover only where the overnight check rated that very file ok: same scene, same box, same camera.
        // The address comes from the delivery (or the stand-in) when it lists that copy. When neither does,
        // the file is still on the machine that ran the check: its place under refine_out follows from
        // the box and the camera, and resize-stills.mjs drops it if it is not there.
        const rated = ok[cat.id] || {};
        const listed = [...mine, ...clean(earlier.get(cat.id)?.stills)];
        const good = [];
        for (const box of Object.keys(rated).sort()) {
          for (const camera of rated[box]) {
            const hit = listed.find((st) => st.camera === camera && boxOf(st) === box);
            good.push(hit || { camera, path: `night2/${box}/${cat.project}/${cat.scene}/stills_final/${camera}.jpg` });
          }
        }
        const wide = good.filter((st) => st.camera === 'RF_Cam_Wide');
        const pick = wide.find((st) => st.url) || wide[0] || good.find((st) => st.url) || good[0];
        if (pick) {
          out.state = 'in-production-cover';
          out.cover = shown(cat, pick);
        }
      }
    }
    // Two cameras must not share one media name.
    const names = new Set();
    for (const st of out.stills) {
      if (names.has(st.media)) throw new Error(`${cat.id}: two stills would share the media name ${st.media}`);
      names.add(st.media);
    }
    scenes.push(out);
  }
  return scenes;
}

// Adds width, height and the resized files to every still that has them. When requireMedia is set,
// a still with no resized file drops out; a cover that drops out turns the scene into a slate.
export function applySizes(scenes, sizes, { requireMedia = false } = {}) {
  const table = sizes?.stills || {};
  const note = { sized: 0, unsized: 0, droppedStills: 0, downgraded: [] };
  const withSize = (st) => {
    const s = table[st.media];
    if (!s) { note.unsized++; return requireMedia ? null : st; }
    note.sized++;
    return { ...st, width: s.w, height: s.h, sizes: s.sizes.map(([w, h, bytes]) => ({ w, h, bytes })) };
  };
  return {
    note,
    scenes: scenes.map((sc) => {
      if (sc.state === 'in-production-slate') return sc;
      const out = { ...sc };
      if (sc.state === 'ready') {
        const kept = sc.stills.map(withSize).filter(Boolean);
        note.droppedStills += sc.stills.length - kept.length;
        out.stills = kept;
        out.cover = kept[0] || null;
      } else {
        out.cover = withSize(sc.cover);
      }
      if (!out.cover) {
        out.state = 'in-production-slate';
        out.stills = [];
        delete out.clip; delete out.walk;
        note.downgraded.push(sc.id);
      }
      return out;
    }),
  };
}

export function countStates(scenes) {
  const zero = () => ({ ready: 0, 'in-production-cover': 0, 'in-production-slate': 0, total: 0 });
  const counts = { all: zero() };
  for (const c of PROJECT_CODES) counts[c] = zero();
  for (const s of scenes) {
    counts.all[s.state]++; counts.all.total++;
    counts[s.project][s.state]++; counts[s.project].total++;
  }
  return counts;
}

export function loadInputs() {
  for (const k of ['catalogue', 'snapshot']) {
    if (!exists(FILES[k])) throw new Error(`missing ${FILES[k].split(/[\\/]/).pop()}: run build-catalogue.mjs and take-delivery.mjs first`);
  }
  return {
    catalogue: readJson(FILES.catalogue),
    snapshot: readJson(FILES.snapshot),
    standin: exists(FILES.standin) ? readJson(FILES.standin) : null,
    overnight: exists(FILES.overnight) ? readJson(FILES.overnight) : null,
    sizes: exists(FILES.sizes) ? readJson(FILES.sizes) : null,
    keep: exists(FILES.keep) ? readJson(FILES.keep) : null,
  };
}

// Writes scenes.json and prints the counts. Returns the scenes written.
export function writeScenes(inputs, { requireMedia = false, quiet = false } = {}) {
  const warnings = [];
  const joined = joinScenes({ ...inputs, warn: (w) => warnings.push(w) });
  const known = new Set(joined.map((s) => s.id));
  for (const id of Object.keys(inputs.keep?.scenes || {})) if (!known.has(id)) warnings.push(`${id}: in the keep list but not in the catalogue`);
  const { scenes, note } = applySizes(joined, inputs.sizes, { requireMedia });
  const counts = countStates(scenes);
  const stillsShown = scenes.reduce((n, s) => n + (s.state === 'ready' ? s.stills.length : s.cover ? 1 : 0), 0);
  writeRows(FILES.scenes, { version: 1, generated: inputs.snapshot.generated, taken: inputs.snapshot.taken, counts }, 'scenes', scenes);
  for (const w of warnings) console.log(`WARNING: ${w}`);
  if (!quiet) {
    const line = (name, c) => `  ${name.padEnd(5)} ready ${String(c.ready).padStart(3)}   in production with a cover ${String(c['in-production-cover']).padStart(3)}   title slate ${String(c['in-production-slate']).padStart(3)}   of ${c.total}`;
    console.log(`scenes.json: ${scenes.length} scenes, ${stillsShown} stills shown`);
    console.log(line('all', counts.all));
    for (const c of PROJECT_CODES) console.log(line(c, counts[c]));
    console.log(`  stills with resized files: ${note.sized}; without: ${note.unsized}${requireMedia ? ' (dropped)' : ''}`);
    if (note.downgraded.length) console.log(`  turned into slates because the cover has no resized file: ${note.downgraded.length} (${note.downgraded.slice(0, 6).join(', ')}${note.downgraded.length > 6 ? ', ...' : ''})`);
    console.log('written: web/site/src/data/scenes.json');
  }
  return scenes;
}

export { writeJson };
