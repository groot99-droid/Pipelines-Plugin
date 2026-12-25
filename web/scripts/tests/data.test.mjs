// Tests for the data scripts. They need nothing but the committed data files:
//
//   node --test web/scripts/tests/
//
// take-delivery.mjs is always run with --check here, so no test writes into the site's data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA, readJson, slugOf, tidyTitle, cameraLabel, neverListed, LOCAL_PATH } from '../lib/common.mjs';
import { joinScenes, applySizes, countStates } from '../lib/scenes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TAKE = join(HERE, '..', 'take-delivery.mjs');
const standin = () => readJson(join(DATA, 'delivery.standin.json'));
const catalogue = readJson(join(DATA, 'scene-catalogue.json'));
const BS = String.fromCharCode(92);

// Every text in a value, keys included. A path is looked for in these, not in the JSON text,
// because JSON doubles each backslash and a doubled one hides a Windows path from the pattern.
function texts(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) texts(x, out);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); texts(x, out); }
  return out;
}
const hasLocalPath = (v) => texts(v).some((t) => LOCAL_PATH.test(t));

function take(doc) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-delivery-'));
  const file = join(dir, 'delivery.json');
  writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
  const r = spawnSync(process.execPath, [TAKE, file, '--check'], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('catalogue: 407 scenes, unique keys and numbers, no local path', () => {
  assert.equal(catalogue.scenes.length, 407);
  for (const f of ['id', 'key', 'number']) assert.equal(new Set(catalogue.scenes.map((s) => s[f])).size, 407, f);
  assert.equal(new Set(catalogue.scenes.map((s) => `${s.project}/${s.slug}`)).size, 407);
  assert.equal(catalogue.scenes.find((s) => s.id === 'wdi/tavern_bar').number, 'WDI 016');
  assert.equal(catalogue.scenes.find((s) => s.id === 'esc/behind-the-peephole/office').number, 'ESC 004');
  assert.ok(!hasLocalPath(catalogue));
});

test('committed data holds no path from a machine and no held file', () => {
  for (const f of ['scenes.json', 'delivery.snapshot.json', 'delivery.standin.json', 'film-sets.json', 'models.json', 'still-sizes.json', 'overnight-ok.json', 'clip-sizes.json', 'blends.snapshot.json', 'blends-hold.json']) {
    const doc = readJson(join(DATA, f));
    const text = JSON.stringify(doc);
    assert.ok(!hasLocalPath(doc), `${f}: local path`);
    assert.ok(!/n7_windigo/i.test(text), `${f}: held file name`);
    assert.ok(!/plan\.jpe?g/i.test(text), `${f}: plan still`);
    assert.ok(!/"sources"/.test(text), `${f}: sources field`);
  }
});

test('scenes.json: held scenes are slates, slates carry nothing, covers have resized files', () => {
  const scenes = readJson(join(DATA, 'scenes.json')).scenes;
  assert.equal(scenes.length, 407);
  for (const s of scenes) {
    if (s.family === 'man-eater') assert.equal(s.state, 'in-production-slate', s.id);
    if (s.state === 'in-production-slate') { assert.equal(s.cover, null, s.id); assert.equal(s.stills.length, 0, s.id); }
    else assert.ok(s.cover && s.cover.media.startsWith(`stills/${s.project}/${s.slug}/`), s.id);
    if (s.state === 'in-production-cover') assert.equal(s.stills.length, 0, s.id);
  }
});

test('take-delivery accepts the stand-in', () => {
  const r = take(standin());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ACCEPTED: 407 scenes/);
  assert.match(r.out, /ready 0, needs work 407/);
});

test('take-delivery accepts the older form: plain addresses and "looked"', () => {
  const d = standin();
  for (const s of d.scenes) { s.stills = s.stills.map((t) => t.url); s.looked = s.looked_at; delete s.looked_at; s.why = 'x'; s.source = { box: 1 }; }
  const b = d.scenes.find((s) => s.id === 'wdi/bakery');
  b.status = 'ready'; b.looked = '2026-12-23T18:40:00Z';
  d.box = 1; d.counts = {};
  const r = take(d);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ready 1, needs work 406/);
  assert.match(r.out, /given as a plain address/);
});

test('take-delivery refuses fewer than 407 scenes', () => {
  const d = standin(); d.scenes.pop();
  const r = take(d);
  assert.equal(r.code, 1);
  assert.match(r.out, /REFUSED/);
  assert.match(r.out, /lists 406 scenes/);
});

test('take-delivery refuses a local path, in a note or in a still path', () => {
  let d = standin(); d.scenes[3].note = `see C:${BS}Users${BS}someone${BS}x.jpg`;
  let r = take(d);
  assert.equal(r.code, 1); assert.match(r.out, /path from someone's machine/);
  assert.ok(!r.out.includes('someone' + BS), 'the path itself is never printed');
  d = standin(); d.scenes.find((s) => s.stills.length).stills[0].path = ['D:', 'renders', 'a.jpg'].join('/');
  r = take(d);
  assert.equal(r.code, 1); assert.match(r.out, /REFUSED/);
  d = standin(); d.scenes.find((s) => s.stills.length).stills[0].path = '../../elsewhere/a.jpg';
  r = take(d);
  assert.equal(r.code, 1); assert.match(r.out, /REFUSED/);
});

test('take-delivery refuses: ready with no look time, a bad status, an http address, a twin id, broken JSON', () => {
  let d = standin(); d.scenes[10].status = 'ready';
  assert.match(take(d).out, /"ready" but no look time/);
  d = standin(); d.scenes[10].status = 'done';
  assert.equal(take(d).code, 1);
  d = standin(); d.scenes.find((s) => s.stills.length).stills[0].url = 'http://example.com/a.jpg';
  assert.equal(take(d).code, 1);
  d = standin(); d.scenes.push(d.scenes[0]);
  assert.match(take(d).out, /listed twice/);
  const r = take('{"version":1,');
  assert.equal(r.code, 1); assert.match(r.out, /not valid JSON/);
});

test('take-delivery strips held scenes and never-listed files, and says so', () => {
  const d = standin();
  const held = d.scenes.find((s) => s.family === 'man-eater');
  held.status = 'ready'; held.looked_at = '2026-12-23T18:40:00Z';
  held.stills = [{ url: 'https://example.com/night2/1/out/esc/x/stills_final/RF_Cam_Wide.jpg' }];
  const other = d.scenes.find((s) => s.stills.length);
  other.stills.push({ url: other.stills[0].url.replace(/[^/]+$/, 'plan.jpg') });
  other.stills.push({ url: other.stills[0].url.replace(/[^/]+$/, 'n7_windigo.jpg') });
  const r = take(d);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /LEFT OUT by rule[^\n]*: 2 still/);
  assert.match(r.out, /LEFT OUT: 1 still\(s\) of held scenes/);
});

test('join: the three states, held scenes, and the cover rule', () => {
  const cat = (id, family) => {
    const [project, ...rest] = id.split('/');
    return { id, key: `${project}--${slugOf(rest.join('/'))}`, slug: slugOf(rest.join('/')), project, family, scene: rest.join('/'), tier: 2, title: 'T', titled: 'name', number: 'ESC 001', n: 1 };
  };
  const url = (box, id, cam) => `https://example.com/b/night2/${box}/out/${id}/stills_final/${cam}.jpg`;
  const del = (id, family, status, stills) => ({ id, project: id.split('/')[0], family, scene: id.split('/').slice(1).join('/'), status, looked_at: status === 'ready' ? '2026-12-23T18:40:00Z' : null, updated: null, stills });
  const inputs = {
    catalogue: { scenes: [cat('lot/a', 'mall'), cat('lot/b', 'mall'), cat('lot/c', 'mall'), cat('esc/man-eater/x', 'man-eater'), cat('lot/d', 'mall'), cat('lot/e', 'mall')] },
    snapshot: { scenes: [
      del('lot/a', 'mall', 'ready', [{ camera: 'RF_Cam_Wide', url: url(1, 'lot/a', 'RF_Cam_Wide') }, { camera: 'two', url: url(1, 'lot/a', 'two') }]),
      del('lot/b', 'mall', 'needs work', [{ camera: 'RF_Cam_Wide', url: url(2, 'lot/b', 'RF_Cam_Wide') }, { camera: 'RF_Cam_Detail', url: url(2, 'lot/b', 'RF_Cam_Detail') }]),
      del('lot/c', 'mall', 'needs work', [{ camera: 'RF_Cam_Wide', url: url(3, 'lot/c', 'RF_Cam_Wide') }]),
      del('esc/man-eater/x', 'man-eater', 'ready', [{ camera: 'RF_Cam_Wide', url: url(1, 'esc/man-eater/x', 'RF_Cam_Wide') }]),
      del('lot/d', 'mall', 'needs work', [{ camera: 'RF_Cam_Wide', url: url(9, 'lot/d', 'RF_Cam_Wide') }]),
      del('lot/e', 'mall', 'ready', []),
    ] },
    standin: null,
    overnight: { scenes: { 'lot/b': { 2: ['RF_Cam_Detail'] }, 'lot/d': { 4: ['RF_Cam_Wide'] }, 'esc/man-eater/x': { 1: ['RF_Cam_Wide'] } } },
  };
  const by = Object.fromEntries(joinScenes(inputs).map((s) => [s.id, s]));
  assert.equal(by['lot/a'].state, 'ready'); assert.equal(by['lot/a'].stills.length, 2);
  assert.equal(by['lot/b'].state, 'in-production-cover'); assert.equal(by['lot/b'].cover.camera, 'RF_Cam_Detail'); assert.equal(by['lot/b'].stills.length, 0);
  assert.equal(by['lot/c'].state, 'in-production-slate'); assert.equal(by['lot/c'].cover, null);
  assert.equal(by['esc/man-eater/x'].state, 'in-production-slate'); assert.equal(by['esc/man-eater/x'].cover, null);
  // rated on another box than the one delivered: the cover is the rated copy, by its place on disk, with no address
  assert.equal(by['lot/d'].state, 'in-production-cover'); assert.equal(by['lot/d'].cover.url, undefined);
  assert.equal(by['lot/d'].cover.path, 'night2/4/lot/d/stills_final/RF_Cam_Wide.jpg');
  assert.equal(by['lot/e'].state, 'in-production-slate');
  // with resized files required, a cover with none becomes a slate
  const sized = applySizes(joinScenes(inputs), { stills: { 'stills/lot/a/RF_Cam_Wide': { w: 1920, h: 1080, sizes: [[480, 270, 9]] } } }, { requireMedia: true });
  const after = Object.fromEntries(sized.scenes.map((s) => [s.id, s]));
  assert.equal(after['lot/a'].stills.length, 1); assert.equal(after['lot/a'].cover.sizes[0].w, 480);
  assert.equal(after['lot/b'].state, 'in-production-slate');
  assert.equal(countStates(sized.scenes).all.ready, 1);
});

test('the path test sees a Windows path even though JSON doubles its backslashes', () => {
  const doc = { note: ['C:', 'Users', 'someone', 'x.jpg'].join(BS) };
  assert.ok(hasLocalPath(doc));
  assert.ok(hasLocalPath({ a: [{ b: ['C:', 'Users', 'someone', 'x.jpg'].join('/') }] }));
  assert.ok(!hasLocalPath({ url: 'https://example.com/Users/list', path: 'night2/1/lot/a/stills_final/x.jpg' }));
});

test('names: slugs, tidy titles, camera labels, never-listed files', () => {
  assert.equal(slugOf('heartstream/Raft'), 'heartstream--raft');
  assert.equal(tidyTitle('corridors_a'), 'Corridors a');
  assert.equal(tidyTitle('gbi_B1_2'), 'Gbi B1 2');
  // A camera name that no list captions is cleaned of its codes; when nothing but codes is left, there is no label.
  assert.equal(cameraLabel('RF_Cam_Story_05_silhouette'), '');
  assert.equal(cameraLabel('RF_Cam_Wide'), '');
  for (const code of ['RF_Cam_Fix_03', 'HM_StillCam', 'WDI_Cam_02']) assert.doesNotMatch(cameraLabel(code), /\b(RF|HM|WDI|Cam|Fix)\b|\d/i, code);
  assert.equal(cameraLabel('n6_back_office'), 'Back office');
  assert.equal(cameraLabel('1_arrival'), '', 'a word for a kind of shot says nothing to a visitor');
  assert.ok(neverListed('https://example.com/x/plan.jpg'));
  assert.ok(neverListed('n7_windigo'));
  assert.ok(!neverListed('https://example.com/x/floor_plan_room.jpg'));
});
