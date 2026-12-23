// Tests for lib/clean-set.mjs on a tiny made-up set: two cards with a loose triangle each, one card that
// has lost its body, a pack that hangs in the air, a floor board with a black print, and a bystander.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import { checkSpec, cleanSet } from '../lib/clean-set.mjs';

const N = 256; // the picture: top half is the board (2 m long, 0.25 m deep), below it one red, one black and one pale patch
const RED = [[0.02, 0.6], [0.2, 0.6], [0.2, 0.7]], BLACK = [[0.42, 0.6], [0.6, 0.6], [0.6, 0.7]], PALE = [[0.82, 0.6], [0.98, 0.6], [0.98, 0.7]];

/** A flat box of 12 triangles, corners in set axes (Z up). */
function slab([x, y, z], [w, d, h], turn = 0, uv = RED) {
  const c = Math.cos(turn), s = Math.sin(turn);
  const v = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => { const a = (i & 1 ? w : -w) / 2, b = (i & 2 ? d : -d) / 2; return [x + a * c - b * s, y + a * s + b * c, z + (i & 4 ? h : 0)]; });
  return [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]].map((t) => ({ p: t.map((i) => v[i]), uv }));
}
/** A loose triangle over a card, tilted, with three different sides. */
function shard([x, y, z], turn = 0, uv = BLACK) {
  const c = Math.cos(turn), s = Math.sin(turn);
  return { p: [[-0.05, 0, 0], [0.05, -0.03, 0.001], [0.05, 0.031, 0.002]].map(([a, b, h]) => [x + a * c - b * s, y + a * s + b * c, z + h]), uv };
}

async function tinySet() {
  const px = Buffer.alloc(N * N * 3);
  const paint = (x0, y0, x1, y1, rgb) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgb.forEach((v, k) => { px[(y * N + x) * 3 + k] = v; }); };
  paint(0, 0, N, N / 2, [90, 60, 30]);
  paint(0, N / 4, N, N / 2, [70, 50, 25]); // the board's south side is darker
  paint(120, 50, 136, 70, [2, 1, 0]); // the print
  paint(0, N / 2, N * 0.3, N, [200, 60, 30]);
  paint(Math.ceil(N * 0.8), N / 2, N, N, [220, 200, 160]);
  const doc = new Document();
  const buffer = doc.createBuffer();
  const texture = doc.createTexture('t').setMimeType('image/png').setImage(new Uint8Array(await sharp(px, { raw: { width: N, height: N, channels: 3 } }).png().toBuffer()));
  const material = doc.createMaterial('m').setBaseColorTexture(texture);
  const add = (name, tris) => {
    const pos = tris.flatMap((t) => t.p.flatMap(([x, y, z]) => [x, z, -y])), uv = tris.flatMap((t) => t.uv.flat());
    const acc = (type, a) => doc.createAccessor().setType(type).setArray(a).setBuffer(buffer);
    const prim = doc.createPrimitive().setMaterial(material).setIndices(acc('SCALAR', new Uint32Array(tris.length * 3).map((_, i) => i))).setAttribute('POSITION', acc('VEC3', new Float32Array(pos))).setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(uv)));
    doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim));
  };
  add('props', [
    ...slab([0, 0, 1], [0.08, 0.05, 0.001]), shard([0, 0, 1]), // a whole card and its shard
    shard([0.2, 0.1, 1.002], 0.7), // a card with no body
    ...slab([-0.2, 0, 1.01], [0.08, 0.05, 0.001]), // the top card of a pack, in the air
    { ...shard([0.9, 0, 1]), uv: PALE }, // a pale chip that belongs there
    shard([3, 0, 1]), // a black shard outside every region
  ]);
  const at = (x, y) => [(x + 1) / 2, (0.125 - y) / 0.25 / 2];
  add('boards', [[[-1, -0.125], [1, -0.125], [1, 0.125]], [[-1, -0.125], [1, 0.125], [-1, 0.125]]].map((t) => ({ p: t.map(([x, y]) => [x, y, 0]), uv: t.map(([x, y]) => at(x, y)) })));
  return doc;
}
const triangles = (doc, name) => {
  const p = doc.getRoot().listNodes().find((n) => n.getName() === name).getMesh().listPrimitives()[0];
  const P = p.getAttribute('POSITION').getArray(), I = [...p.getIndices().getArray()];
  return Array.from({ length: I.length / 3 }, (_, t) => [0, 1, 2].map((k) => { const i = I[t * 3 + k] * 3; return [P[i], -P[i + 2], P[i + 1]]; }));
};
const table = { name: 'table', why: 'test', box: { min: [-0.5, -0.5, 0.98], max: [1.2, 0.5, 1.05] } };
const mid = (t) => [0, 1, 2].map((a) => (Math.min(...t.map((p) => p[a])) + Math.max(...t.map((p) => p[a]))) / 2);

test('clean: loose black triangles go, pale ones and those outside the box stay', async () => {
  const doc = await tinySet();
  const log = await cleanSet(doc, { regions: [{ ...table, do: [{ op: 'drop', triangles: 1, darker_than: 16 }] }] });
  assert.deepEqual(log, [{ region: 'table', op: 'drop', pieces: 2, triangles: 2 }]);
  const left = triangles(doc, 'props');
  assert.equal(left.length, 26);
  assert.ok(left.some((t) => t[0][0] > 2), 'the shard outside the box is still there');
  assert.ok(left.some((t) => mid(t)[0] > 0.85 && mid(t)[0] < 0.95), 'the pale chip is still there');
});

test('clean: a card that lost its body gets a copy, turned and placed like its own triangle', async () => {
  const doc = await tinySet();
  const log = await cleanSet(doc, { regions: [{ ...table, do: [{ op: 'rebuild', from: { loose: [0, 0.0005, 1.001], body: [0, 0, 1.0005] }, only: { min: [0.1, 0, 0.99], max: [0.3, 0.2, 1.01] } }] }] });
  assert.equal(log[0].copies, 1);
  const copy = triangles(doc, 'props').slice(-12).flat();
  const centre = [0, 1, 2].map((a) => (Math.min(...copy.map((p) => p[a])) + Math.max(...copy.map((p) => p[a]))) / 2);
  assert.ok(Math.hypot(centre[0] - 0.2, centre[1] - 0.1) < 0.001, `centre ${centre}`);
  assert.ok(Math.abs(centre[2] - 1.0025) < 1e-5);
  const corner = [0.2 + 0.04 * Math.cos(0.7) - 0.025 * Math.sin(0.7), 0.1 + 0.04 * Math.sin(0.7) + 0.025 * Math.cos(0.7)];
  assert.ok(copy.some((p) => Math.hypot(p[0] - corner[0], p[1] - corner[1]) < 0.001), 'the corner is where a 0.7 rad turn puts it');
});

test('clean: a pack in the air is lengthened down, and its sides take the named colour', async () => {
  const doc = await tinySet();
  await cleanSet(doc, { regions: [{ ...table, do: [{ op: 'stretch', piece: [-0.2, 0, 1.0105], down_to: 1, sides_like: [0.9, 0.0005, 1.001] }] }] });
  const pack = triangles(doc, 'props').filter((t) => t.every((p) => p[0] < -0.1)).flat();
  assert.ok(Math.abs(Math.min(...pack.map((p) => p[2])) - 1) < 1e-6);
  assert.ok(Math.abs(Math.max(...pack.map((p) => p[2])) - 1.011) < 1e-6);
  const uv = doc.getRoot().listNodes()[0].getMesh().listPrimitives()[0].getAttribute('TEXCOORD_0').getArray();
  assert.ok(uv.slice(-60).some((v) => v > 0.8), 'the sides point at the pale patch');
});

test('clean: the top of a warped pack stays flat when its low corner lies under half its height', async () => {
  const doc = await tinySet();
  const P = doc.getRoot().listNodes()[0].getMesh().listPrimitives()[0].getAttribute('POSITION');
  const a = P.getArray();
  for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i] + 0.16) < 1e-6 && Math.abs(a[i + 2] + 0.025) < 1e-6 && a[i + 1] > 1.0105) a[i + 1] = 1.0104; // one top corner, dipped
  P.setArray(a);
  await cleanSet(doc, { regions: [{ ...table, do: [{ op: 'stretch', piece: [-0.2, 0, 1.0105], down_to: 1 }] }] });
  const pack = triangles(doc, 'props').filter((t) => t.every((p) => p[0] < -0.1));
  assert.ok(Math.abs(Math.min(...pack.flat().map((p) => p[2])) - 1) < 1e-6, 'the pack reaches the table');
  assert.ok(pack.flat().some((p) => Math.abs(p[2] - 1.0104) < 1e-6), 'the dipped corner is where it was');
});

test('clean: a black print on a board is painted out in a small picture of its own; the big picture keeps every byte', async () => {
  const doc = await tinySet();
  const was = Buffer.from(doc.getRoot().listTextures()[0].getImage());
  const box = { min: [-0.5, -0.1, -0.01], max: [0.5, 0.1, 0.01] };
  const log = await cleanSet(doc, { regions: [{ name: 'floor', why: 'test', box, do: [{ op: 'heal', mesh: 'boards', darker_than: 0.5, spot_cm2: 2, margin_m: 0.012, pixels_per_m: 100 }] }] });
  assert.equal(log[0].spots, 1);
  const [big, small] = doc.getRoot().listTextures();
  assert.ok(was.equals(Buffer.from(big.getImage())), 'the big picture is untouched');
  const { data, info } = await sharp(small.getImage()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rim = 6; // the picture reaches 6 cm past the box, here past the end of the board too
  for (let y = rim; y < info.height - rim; y++) for (let x = rim; x < info.width - rim; x++) { const i = (y * info.width + x) * 3; assert.ok(data[i] > 64 && data[i] < 96 && data[i + 1] > 45 && data[i + 1] < 66, `pixel ${x}, ${y} is ${data[i]}, ${data[i + 1]}`); }
  const patch = doc.getRoot().listNodes().find((n) => n.getName() === 'boards_mended').getMesh().listPrimitives()[0];
  const P = patch.getAttribute('POSITION').getArray(), U = patch.getAttribute('TEXCOORD_0').getArray();
  let south = 0, north = 0;
  for (let i = 0; i < P.length / 3; i++) {
    const y = -P[i * 3 + 2], px = Math.min(info.width - 1, Math.floor(U[i * 2] * info.width)), py = Math.min(info.height - 1, Math.floor(U[i * 2 + 1] * info.height));
    if (y < -0.05) { south++; assert.ok(Math.abs(data[(py * info.width + px) * 3] - 70) < 4, 'the south side is still the dark one'); }
    if (y > 0.05) { north++; assert.ok(Math.abs(data[(py * info.width + px) * 3] - 90) < 4, 'the north side is still the light one'); }
  }
  assert.ok(south && north);
  // The floor is cut along the box: nothing lost, nothing moved, nothing of the old mesh left inside.
  const area = (t) => Math.abs((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0])) / 2;
  const sum = (name) => triangles(doc, name).reduce((n, t) => n + area(t), 0);
  assert.ok(Math.abs(sum('boards_mended') - 0.2) < 1e-6, `inside ${sum('boards_mended')}`);
  assert.ok(Math.abs(sum('boards') - 0.3) < 1e-6, `outside ${sum('boards')}`);
  assert.ok(triangles(doc, 'boards_mended').flat().every((p) => Math.abs(p[0]) <= 0.5 + 1e-6 && Math.abs(p[1]) <= 0.1 + 1e-6));
});

test('clean: the mended set can be written and read again', async () => {
  const doc = await tinySet();
  await cleanSet(doc, { regions: [{ ...table, do: [{ op: 'drop', named: [[0, 0.0005, 1.001]] }] }] });
  const back = await new NodeIO().readBinary(await new NodeIO().writeBinary(doc));
  assert.equal(triangles(back, 'props').length, 27);
  assert.equal(triangles(back, 'boards').length, 2);
});

test('clean: a step that finds nothing, or a file with a fault, stops the run', async () => {
  const run = async (region) => cleanSet(await tinySet(), { regions: [region] });
  await assert.rejects(run({ ...table, box: { min: [5, 5, 5], max: [6, 6, 6] }, do: [{ op: 'drop' }] }), /nothing to drop/);
  await assert.rejects(run({ ...table, do: [{ op: 'drop', named: [[0, 0, 1.03]] }] }), /0 triangles/);
  await assert.rejects(run({ ...table, do: [{ op: 'stretch', piece: [-0.2, 0, 1.0105], down_to: 0.5 }] }), /leave the box/);
  assert.throws(() => checkSpec({ regions: [{ ...table, why: '', do: [{ op: 'drop' }] }] }), /say why/);
  assert.throws(() => checkSpec({ regions: [{ ...table, do: [{ op: 'melt' }] }] }), /unknown step/);
  assert.throws(() => checkSpec({ regions: [{ ...table, box: { min: [0, 0, 0], max: [0, 1, 1] }, do: [{ op: 'drop' }] }] }), /box/);
});
