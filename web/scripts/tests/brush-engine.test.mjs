// Tests of the live brush: its pure parts, its manifest, and the script that makes its assets. No browser needed.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DATA, WEB, readJson } from '../lib/common.mjs';
import { raster } from '../lib/brush-raster.mjs';
import { NEUTRAL, readModel } from '../../site/src/tools/brushes/engine/model.js';
import { DEMO_HAND, sCurve, timing } from '../../site/src/tools/brushes/engine/path.js';
import { buildStamps, soak } from '../../site/src/tools/brushes/engine/stamps.js';
import { planDemo } from '../../site/src/tools/brushes/engine/demo.js';
import { createPlayer } from '../../site/src/tools/brushes/engine/player.js';
import { createFree } from '../../site/src/tools/brushes/engine/free.js';
import { createScheduler } from '../../site/src/tools/brushes/engine/scheduler.js';

const ENGINE = join(WEB, 'site', 'src', 'tools', 'brushes', 'engine');
const SCRIPT = join(WEB, 'scripts', 'build-brush-engine.mjs');
const manifest = readJson(join(DATA, 'tools', 'brushes', 'engine.json'));
const index = readJson(join(DATA, 'tools', 'brushes', 'index.json'));

const LIVELY = { plotSpacing: 0.15, plotJitter: 0.4, shapeScatter: 0.5, dynamicsJitterSize: 0.4, dynamicsJitterOpacity: 0.5, dynamicsPressureSize: 0.8, dynamicsPressureOpacity: 0.5, fitDiameter: 90, fitAlpha: 0.5 };
const WET = { ...LIVELY, dynamicsRenderType: 3, dynamicsMix: 0.7, dynamicsWetAccumulation: 0.5 };

// A painter that writes down what it is told, and one that keeps real ink on a small sheet.
function recorder() {
  const log = [];
  const note = (what) => (list) => log.push([what, list]);
  return { log, clear: () => log.push(['clear']), stamp: note('stamp'), halo: note('halo'), erase: note('erase'), wipe: note('wipe'), press: note('press') };
}
const W = 265; const H = 81;
const round = (hard) => {
  const n = 32;
  const data = new Uint8Array(n * n);
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) { const r = Math.hypot(x - 15.5, y - 15.5) / 16; data[y * n + x] = r < 1 ? (hard ? 255 : 255 * (1 - r)) : 0; }
  return [{ data, w: n, h: n }];
};
function sheet(model) {
  let ink = new Float32Array(W * H);
  const lay = (list, shape = round(false)) => raster(list, model, shape, null, W, H);
  const take = (list, a) => { const e = lay(list.map((s) => ({ ...s, alpha: a })), round(true)); for (let i = 0; i < ink.length; i += 1) ink[i] *= 1 - e[i]; };
  return {
    get ink() { return ink; },
    get sum() { return ink.reduce((a, b) => a + b, 0); },
    clear() { ink = new Float32Array(W * H); },
    stamp(list) { const m = lay(list); for (let i = 0; i < ink.length; i += 1) ink[i] += m[i] * (1 - ink[i]); },
    halo() {},
    erase(list) { take(list, 0.5); },
    wipe(list) { take(list.map((s) => ({ ...s, d: s.d * 1.1 })), 1); },
    press(list) { this.clear(); this.stamp(list.map(({ stamp, press }) => ({ ...stamp, alpha: stamp.alpha * press }))); },
  };
}

test('brush engine: the same seed gives the same stamps, another seed does not', () => {
  const model = readModel(LIVELY);
  const path = sCurve({ hand: DEMO_HAND });
  const one = buildStamps(model, path, { seed: 3 }).stamps;
  assert.deepEqual(buildStamps(model, path, { seed: 3 }).stamps, one);
  assert.notDeepEqual(buildStamps(model, path, { seed: 4 }).stamps, one);
  assert.ok(one.length > 40, `${one.length} stamps`);
});

test('brush engine: the hand shows, light at the start, heavy in the middle, fast at the end', () => {
  const path = sCurve({ hand: DEMO_HAND });
  const { stamps, length } = buildStamps(readModel({ plotSpacing: 0.05, dynamicsPressureSize: 1, fitDiameter: 90 }), path);
  const near = (u) => stamps.reduce((a, b) => (Math.abs(b.s - u * length) < Math.abs(a.s - u * length) ? b : a));
  assert.ok(near(0.05).d < near(0.5).d * 0.4 && near(0.97).d < near(0.5).d * 0.4);
  assert.ok(path.v.at(-1) > 3 * path.v[Math.floor(path.n * 0.45)]);
  const t = timing(path);
  assert.ok(t.lengthAt(0) === 0 && t.lengthAt(1) > 0.999);
  assert.ok(t.lengthAt(0.5) < 0.5, 'the flick at the end takes less time than the heavy middle');
  assert.ok(Math.abs(t.lengthAt(t.timeAt(0.37)) - 0.37) < 0.01);
});

test('brush engine: seek(0) is blank and seek(1) is the whole stroke, however it got there', () => {
  for (const params of [LIVELY, WET]) {
    const model = readModel(params);
    const plan = planDemo(model, { seed: 2 });
    const whole = sheet(model);
    whole.stamp(plan.stamps);
    const paper = sheet(model);
    const player = createPlayer(plan, paper);
    for (const t of [0.2, 0.7, 0.4, 0.41, 0.9, 0.05, 1]) player.seek(t);
    assert.ok(Math.abs(paper.sum - whole.sum) < whole.sum * 1e-4, `${paper.sum} and ${whole.sum}`);
    player.seek(0);
    assert.equal(paper.sum, 0);
    const log = recorder();
    createPlayer(plan, log).seek(1);
    assert.deepEqual(log.log.filter(([w]) => w === 'stamp').flatMap(([, l]) => l), plan.stamps);
  }
});

test('brush engine: erasing goes from right to left and takes real ink away', () => {
  const model = readModel(LIVELY);
  const plan = planDemo(model);
  const log = recorder();
  const player = createPlayer(plan, log);
  player.seek(1);
  log.log.length = 0;
  for (let t = 0.98; t > 0.02; t -= 0.02) player.seek(t);
  assert.ok(!log.log.some(([w]) => w === 'clear' || w === 'stamp'), 'it erases, it does not draw again');
  for (const what of ['erase', 'wipe']) {
    const s = log.log.filter(([w]) => w === what).flatMap(([, l]) => l).map((st) => st.s);
    assert.ok(s.length > 20);
    assert.equal(s[0], plan.stamps.at(-1).s, 'the rightmost stamp goes first');
    for (let i = 1; i < s.length; i += 1) assert.ok(s[i] < s[i - 1]);
  }
  const paper = sheet(model);
  const p = createPlayer(plan, paper);
  p.seek(1);
  const half = (ink, from, to) => { let n = 0; for (let y = 0; y < H; y += 1) for (let x = from; x < to; x += 1) n += ink[y * W + x]; return n; };
  const left = half(paper.ink, 0, 90);
  for (let t = 0.98; t >= 0.5; t -= 0.02) p.seek(t);
  assert.ok(Math.abs(half(paper.ink, 0, 90) - left) < 1e-6, 'the left of the stroke is untouched');
  assert.equal(half(paper.ink, 190, W), 0, 'the right of it is clean');
});

test('brush engine: a stamp brush presses a row of stamps, left to right', () => {
  const plan = planDemo(readModel({ plotSpacing: 2 }, true), { extent: { x: 0.5, y: 0.5, w: 0.6, h: 0.9 } });
  assert.ok(plan.row && plan.stamps.length >= 2 && plan.stamps.length <= 5);
  for (let i = 1; i < plan.stamps.length; i += 1) assert.ok(plan.stamps[i].x > plan.stamps[i - 1].x);
  const log = recorder();
  const player = createPlayer(plan, log);
  player.seek(0.3);
  const some = log.log.at(-1)[1].length;
  player.seek(1);
  assert.ok(some < plan.stamps.length);
  assert.ok(log.log.at(-1)[1].every((p) => p.press === 1));
  player.seek(0);
  assert.equal(log.log.at(-1)[1].length, 0);
});

test('brush engine: wet paint pools only where the brush is wet and the hand is slow', () => {
  assert.equal(readModel(LIVELY).wet, 0);
  assert.ok(readModel(WET).wet > 0);
  assert.deepEqual(soak(0.8, 1), { size: 1, alpha: 1 });
  assert.ok(soak(0.8, 0.1).size > 1 && soak(0.8, 0.1).size <= 1.06);
});

test('brush engine: a visitor draws with the pen\'s pressure, or with their speed when there is none', () => {
  const model = readModel({ plotSpacing: 0.1, dynamicsPressureSize: 1, fitDiameter: 60 });
  const draw = (pressure, ms) => {
    const free = createFree(model, { seed: 1 });
    const out = free.down({ x: 100, y: 100, time: 0, pressure });
    for (let i = 1; i <= 40; i += 1) out.push(...free.move({ x: 100 + i * 12, y: 100, time: i * ms, pressure }));
    return out.concat(free.up());
  };
  const size = (list) => list.slice(-20).reduce((a, s) => a + s.d, 0) / 20;
  assert.ok(size(draw(0.9, 8)) > 2 * size(draw(0.3, 8)));
  assert.ok(size(draw(null, 40)) > 1.2 * size(draw(null, 2)), 'slow is firmer than fast');
  const line = draw(0.9, 8);
  for (let i = 1; i < line.length; i += 1) assert.ok(line[i].x > line[i - 1].x);
  const free = createFree(model, {});
  assert.equal(free.down({ x: 5, y: 5, time: 0, pressure: 0.5 }).length + free.up().length, 1, 'a tap is one stamp');
});

test('brush engine: one frame loop, which stops when nothing moves', () => {
  let queue = []; let hidden = false; let seen = null; let now = 0;
  const host = { raf: (fn) => queue.push(fn), caf: () => { queue = []; }, hidden: () => hidden, onVisibility: (fn) => { seen = fn; } };
  const run = () => { const q = queue; queue = []; now += 16; for (const fn of q) fn(now); return q.length; };
  const s = createScheduler(host);
  const turns = [0, 0, 0, 0]; const time = [0, 0, 0, 0];
  const steps = turns.map((_, i) => (ms) => { turns[i] += 1; time[i] += ms; });
  assert.equal(queue.length, 0);
  steps.forEach((f) => s.add(f));
  assert.equal(queue.length, 1, 'one loop for all of them');
  s.setMaxActive(2);
  for (let i = 0; i < 20; i += 1) run();
  assert.deepEqual(turns, [10, 10, 10, 10], 'two in a frame, in turn');
  assert.ok(time.every((ms) => ms >= 16 * 17), 'nobody loses time by waiting');
  s.pauseAll();
  assert.equal(run(), 0);
  s.resumeAll();
  assert.equal(run(), 1);
  hidden = true; seen();
  assert.equal(run(), 0);
  hidden = false; seen();
  steps.forEach((f) => s.remove(f));
  assert.equal(run(), 0);
});

test('brush engine: in a view lower than a stroke picture the brush is smaller, so the stroke still fits', () => {
  const model = readModel({ fitDiameter: 226 }, false);
  assert.equal(planDemo(model, { height: 324 }).D0, 226);
  assert.equal(planDemo(model, { height: 600 }).D0, 226);
  assert.equal(planDemo(model, { height: 162 }).D0, 113);
});

test('brush engine: a big stamp is laid in fine steps, a thin one is not, and a stamp brush never', () => {
  const count = (params, stamp, fine) => planDemo(readModel({ plotSpacing: 0, fitDiameter: 226, ...params }, stamp), { fineStepU: fine }).stamps;
  assert.ok(count({}, false, 1.5).length > 3 * count({}, false).length);
  assert.equal(count({ fitAlpha: 0.1 }, false, 1.5).length, count({ fitAlpha: 0.1 }, false).length);
  assert.deepEqual(count({}, true, 1.5), count({}, true));
});

test('brush engine: the stroke keeps clear of the frame of a low view', () => {
  for (const height of [150, 204, 250]) {
    const { stamps } = planDemo(readModel({ fitDiameter: 226 }), { height });
    assert.ok(Math.min(...stamps.map((s) => s.y - s.d / 2)) > 5 && Math.max(...stamps.map((s) => s.y + s.d / 2)) < height - 5, `${height}`);
  }
});

test('brush engine: the manifest holds only the owner\'s own brushes, and all but the ones named as a picture', () => {
  const own = index.brushes.filter((b) => index.packs[index.sets[b.s].pack].kind === 'own').map((b) => b.i);
  const named = readFileSync(SCRIPT, 'utf8').match(/const AS_PICTURE = new Set\(\[([\s\S]*?)\]\);/)[1].match(/b_[0-9a-f]{12}/g);
  for (const id of named) assert.ok(own.includes(id), id);
  assert.deepEqual(Object.keys(manifest.brushes).sort(), own.filter((id) => !named.includes(id)).sort());
  assert.equal(manifest.folder, 'brushes/engine');
  for (const [id, e] of Object.entries(manifest.brushes)) {
    assert.match(e.shape, /^[0-9a-f]{16}\.webp$/, id);
    if (e.grain !== null) assert.match(e.grain, /^[0-9a-f]{16}\.webp$/, id);
    assert.equal(typeof e.stamp, 'boolean');
    for (const key of Object.keys(e.params)) assert.ok(key in NEUTRAL, `${id}: the engine does not read ${key}`);
    const model = readModel(e.params, e.stamp);
    assert.ok(planDemo(model, {}).stamps.length > 0, `${id} draws nothing`);
  }
});

test('brush engine: no picture leaves the page, and no outside address is written in', () => {
  for (const name of readdirSync(ENGINE)) {
    const text = readFileSync(join(ENGINE, name), 'utf8');
    assert.doesNotMatch(text, /toDataURL|toBlob/, name);
    assert.doesNotMatch(text, /https?:|\/\/[a-z0-9-]+\.[a-z]{2,}/i, name);
  }
});

// ---- The asset script, on a brush file made here ---------------------------------------
const python = process.env.HUB_PYTHON || 'python';
const skip = spawnSync(python, ['-I', '--version']).status === 0 ? false : 'no Python on this machine';
const TMP = mkdtempSync(join(tmpdir(), 'brush-engine-test-'));
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

// Two .brush files with the least a brush can hold, in a pack of the owner's own and in one that is not.
const MAKE = `
import io, plistlib, struct, sys, zipfile, zlib
from pathlib import Path
def png(size, value):
    raw = b''.join(b'\\0' + bytes(value(x, y) for x in range(size)) for y in range(size))
    part = lambda kind, body: struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))
    return b'\\x89PNG\\r\\n\\x1a\\n' + part(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 0, 0, 0, 0)) + part(b'IDAT', zlib.compress(raw)) + part(b'IEND', b'')
root = Path(sys.argv[1])
for pack, name, spacing in (('mine', 'One', 0.25), ('theirs', 'Two', 0.5)):
    U = plistlib.UID
    brush = {'$class': U(3), 'name': U(2), 'plotSpacing': spacing, 'maxSize': 0.5, 'stamp': False, 'shapeInverted': True, 'textureScale': 2.0}
    archive = plistlib.dumps({'$archiver': 'NSKeyedArchiver', '$version': 100000, '$top': {'root': U(1)},
        '$objects': ['$null', brush, name, {'$classname': 'SilicaBrush', '$classes': ['SilicaBrush', 'NSObject']}]}, fmt=plistlib.FMT_BINARY)
    folder = root / 'user' / pack
    folder.mkdir(parents=True)
    with zipfile.ZipFile(folder / (name + '.brush'), 'w') as z:
        z.writestr('Brush.archive', archive)
        z.writestr('Shape.png', png(600, lambda x, y: 0 if (x - 300) ** 2 + (y - 300) ** 2 < 80000 else 255))
        z.writestr('Grain.png', png(64, lambda x, y: 255 if (x // 8 + y // 8) % 2 else 40))
sys.path.insert(0, sys.argv[2])
sys.dont_write_bytecode = True
import container, identity
for pack, name in (('mine', 'One'), ('theirs', 'Two')):
    data = container.read_path(root / 'user' / pack / (name + '.brush'))
    print(identity.brush_id(*container.identity_inputs(container.read_any(data, name)[0])))
`;

const TEXTURE = `
import sys, zipfile
sys.path.insert(0, sys.argv[2])
sys.dont_write_bytecode = True
import identity
print(identity.texture_id(zipfile.ZipFile(sys.argv[1]).read('Grain.png')))
`;

test('brush assets: the script writes the own pack, once per image, and refuses any other', { skip }, async () => {
  const { default: sharp } = await import('sharp');
  const library = join(TMP, 'library');
  mkdirSync(library);
  const ids = execFileSync(python, ['-I', '-c', MAKE, library, join(WEB, '..', 'brushes', 'pipeline')], { encoding: 'utf8' }).trim().split(/\s+/);
  assert.equal(ids.length, 2);
  const write = (name, v) => { const p = join(TMP, name); writeFileSync(p, JSON.stringify(v)); return p; };
  write('library/sources.json', { packs: [{ id: 'mine', kind: 'mine' }, { id: 'theirs', kind: 'vendor' }] });
  const small = {
    packs: [{ id: 'mine', kind: 'own' }, { id: 'theirs', kind: 'seller' }], sets: [{ pack: 0 }, { pack: 1 }],
    brushes: [{ i: ids[0], n: 'One', s: 0 }, { i: ids[1], n: 'Two', s: 1 }],
  };
  const out = join(TMP, 'engine.json');
  const media = join(TMP, 'media');
  let guard = ['--no-catalog'];
  const run = (indexFile, ...more) => spawnSync(process.execPath, [SCRIPT, '--library', library, '--index', indexFile, ...guard, '--out', out, '--media', media, ...more], { encoding: 'utf8' });
  const real = write('index.json', small);

  const refused = run(real, '--pack', 'theirs');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /REFUSED: theirs/);
  // Even an index that calls it the owner's own does not get past the record of the library.
  const lied = run(write('lie.json', { ...small, packs: small.packs.map((p) => ({ ...p, kind: 'own' })) }));
  assert.equal(lied.status, 1);
  assert.match(lied.stderr, /REFUSED/);
  assert.ok(!existsSync(out) && !existsSync(media), 'a refusal writes nothing');

  // Without the catalogue nobody can tell which images others hold too: the script stops.
  guard = ['--catalog', join(TMP, 'none.json')];
  const blind = run(real);
  assert.equal(blind.status, 1);
  assert.match(blind.stderr, /none\.json is missing/);
  assert.ok(!existsSync(out));
  guard = ['--no-catalog'];

  const made = run(real);
  assert.equal(made.status, 0, made.stderr);
  const m = readJson(out);
  assert.deepEqual(Object.keys(m.brushes), [ids[0]]);
  const e = m.brushes[ids[0]];
  assert.equal(e.params.plotSpacing, 0.25);
  assert.equal(e.params.textureScale, 2);
  assert.ok(!('shapeInverted' in e.params), 'the shape is already turned over');
  const files = readdirSync(join(media, 'brushes', 'engine'));
  assert.deepEqual(files.sort(), [e.shape, e.grain].sort());
  const shape = await sharp(readFileSync(join(media, 'brushes', 'engine', e.shape))).raw().toBuffer({ resolveWithObject: true });
  assert.equal(shape.info.width, 256);
  assert.ok(shape.data[(128 * 256 + 128) * shape.info.channels] > 250 && shape.data[0] < 5, 'ink in the middle, none in the corner');
  assert.equal((await sharp(readFileSync(join(media, 'brushes', 'engine', e.grain))).metadata()).width, 64, 'a small image keeps its size');
  assert.equal(run(real, '--check').status, 0);
  assert.match(run(real, '--check', '--pack', 'mine').stderr, /leave --pack out/);
  const folder = join(media, 'brushes', 'engine');
  writeFileSync(join(folder, 'stray.webp'), 'x');
  assert.match(run(real, '--check').stderr, /belong to no brush/);
  rmSync(join(folder, 'stray.webp'));
  const whole = readFileSync(join(folder, e.shape));
  writeFileSync(join(folder, e.shape), whole.subarray(0, 20));
  assert.match(run(real, '--check').stderr, /damaged/);
  writeFileSync(join(folder, e.shape), whole);
  writeFileSync(out, readFileSync(out, 'utf8').replace('0.25', '0.26'));
  assert.equal(run(real, '--check').status, 1);

  // A grain that the other pack holds too is not published: a made one takes its place.
  const texture = execFileSync(python, ['-I', '-c', TEXTURE, join(library, 'user', 'theirs', 'Two.brush'), join(WEB, '..', 'brushes', 'pipeline')], { encoding: 'utf8' }).trim();
  guard = ['--catalog', write('catalog.json', { brushes: [{ id: ids[1], preview: { grain: `_Previews/textures/${texture}.png` } }] })];
  assert.equal(run(real).status, 0);
  const swapped = readJson(out).brushes[ids[0]];
  assert.deepEqual(swapped.standin, ['grain']);
  assert.notEqual(swapped.grain, e.grain);
  assert.ok(!existsSync(join(folder, e.grain)), 'the shared grain leaves the media folder');
});
