// Repairs named places in a baked set before it is packed for the web.
//
// The bake reduced every small thing in a set to a triangle budget. A thin thing (the
// printed face of a playing card, a plate's well) could be left as one loose triangle:
// too big for what it was, tilted through its neighbours, and baked black. This
// step mends such places from a small file per set (scripts/sets/<name>.clean.json):
//
//   { "set": "ten_bells", "regions": [ { "name", "why", "box": { "min", "max" }, "do": [ step, ... ] } ] }
//
// A box is in the set's own axes (Blender, Z up), in metres. A "piece" is a group of
// triangles joined by shared corners. A step only touches pieces that lie wholly inside
// the box, and the run fails if anything outside every box comes out different.
//
//   { "op": "drop", "triangles": 1, "darker_than": 12 }
//        removes pieces of at most that many triangles; with "darker_than", only those whose
//        baked colour is under it (mean of the brightest channel, 0 to 255)
//   { "op": "drop", "named": [ [x, y, z], ... ] }
//        removes single triangles named by their middles: for one that still touches its neighbour by a corner
//   { "op": "rebuild", "from": { "loose": [x, y, z], "body": [x, y, z] } }
//        "from" names, by their middles, a loose triangle and the whole body it belongs to. Every other
//        loose triangle of the same shape in the box is replaced by a copy of that body, set the same way
//   { "op": "stretch", "piece": [x, y, z], "down_to": z, "sides_like": [x, y, z] }
//        lengthens a piece downwards: its lower half moves down until it reaches z. "sides_like" names a loose
//        triangle anywhere in the same mesh, by its middle: the sides take its colour (their own was baked for a thin edge)
//   { "op": "heal", "mesh": "L_solid_01", "darker_than": 0.5, "spot_cm2": 2, "margin_m": 0.012, "pixels_per_m": 136 }
//        paints out dark prints on a floor of boards that run along x: where the bake is darker than that share
//        of the same board nearby, the board's own colour from either side of the print is carried across.
//        The mended floor gets a small picture and a mesh of its own (<mesh>_mended), cut out along the box, so the big
//        picture keeps every pixel and packs to the same bytes as before; pixels_per_m should match its packed sharpness
//
// Meshes are plain: one primitive each, indexed triangles, POSITION and TEXCOORD_0.
import sharp from 'sharp';

const WELD = 1e5; // corners closer than 0.01 mm are one corner
const NEAR = 0.002; // how far a named point may be from the middle of the piece it names
const toSet = (x, y, z) => [x, -z, y]; // file axes (Y up) to set axes (Z up)
const inside = (box, p) => p.every((c, a) => c >= box.min[a] && c <= box.max[a]);
const sub = (a, b) => a.map((c, i) => c - b[i]);
const middle = (pts) => [0, 1, 2].map((a) => (Math.min(...pts.map((p) => p[a])) + Math.max(...pts.map((p) => p[a]))) / 2);

export function checkSpec(spec) {
  const bad = (text) => { throw new Error(`clean file: ${text}`); };
  if (!spec || !Array.isArray(spec.regions) || !spec.regions.length) bad('no regions');
  const names = new Set();
  for (const r of spec.regions) {
    if (!r.name || names.has(r.name)) bad(`a region needs a name of its own (${r.name})`);
    names.add(r.name);
    if (!r.why) bad(`${r.name}: say why`);
    const b = r.box;
    if (!b || ![b.min, b.max].every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) || !b.min.every((c, a) => c < b.max[a])) bad(`${r.name}: the box needs min and max, three numbers each`);
    if (!Array.isArray(r.do) || !r.do.length) bad(`${r.name}: nothing to do`);
    for (const s of r.do) if (!['drop', 'rebuild', 'stretch', 'heal'].includes(s.op)) bad(`${r.name}: unknown step ${s.op}`);
  }
  return spec;
}

/** One mesh as plain triangles: each is { p: three set-axis corners, raw: their file-axis values, uv }. */
function readMesh(node) {
  const prim = node.getMesh().listPrimitives()[0];
  const P = prim.getAttribute('POSITION').getArray();
  const U = prim.getAttribute('TEXCOORD_0').getArray();
  const I = prim.getIndices().getArray();
  const tris = [];
  for (let t = 0; t < I.length; t += 3) {
    const at = [I[t], I[t + 1], I[t + 2]];
    tris.push({
      at, p: at.map((i) => toSet(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])),
      raw: at.map((i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]), uv: at.map((i) => [U[i * 2], U[i * 2 + 1]]),
    });
  }
  return { name: node.getName(), node, prim, tris, original: tris.slice(), cut: new Set(), pieces: new Set(), touched: false };
}

function pieces(tris) {
  const id = new Map();
  const parent = [];
  const find = (a) => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  const corner = (p) => {
    const k = p.map((c) => Math.round(c * WELD)).join();
    if (!id.has(k)) { id.set(k, parent.length); parent.push(parent.length); }
    return id.get(k);
  };
  const first = tris.map((t) => {
    const c = t.p.map(corner);
    parent[find(c[1])] = find(c[0]);
    parent[find(c[2])] = find(c[0]);
    return c[0];
  });
  const groups = new Map();
  tris.forEach((t, i) => { const g = find(first[i]); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(t); });
  return [...groups.values()];
}

const pictureOf = (prim) => { const m = prim.getMaterial(); return m && (m.getBaseColorTexture() || m.getEmissiveTexture()); };
async function pixels(texture) {
  const { data, info } = await sharp(texture.getImage()).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

function brightness(tris, img) {
  let sum = 0, n = 0;
  for (const { uv } of tris) for (let i = 0; i <= 16; i++) for (let j = 0; j <= 16 - i; j++) {
    const a = i / 16, b = j / 16, c = 1 - a - b;
    const x = Math.min(img.w - 1, Math.max(0, Math.floor((a * uv[0][0] + b * uv[1][0] + c * uv[2][0]) * img.w)));
    const y = Math.min(img.h - 1, Math.max(0, Math.floor((a * uv[0][1] + b * uv[1][1] + c * uv[2][1]) * img.h)));
    const o = (y * img.w + x) * 3;
    sum += Math.max(img.data[o], img.data[o + 1], img.data[o + 2]);
    n++;
  }
  return sum / n;
}

/** 1 for a level triangle, 0 for an upright one. */
const lean = (p) => { const u = sub(p[1], p[0]), v = sub(p[2], p[0]); const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; return Math.abs(n[2]) / (Math.hypot(...n) || 1); };
const steep = (p) => lean(p) < 0.5;

const edges = (p) => [0, 1, 2].map((i) => Math.hypot(...sub(p[i], p[(i + 1) % 3])));
/** The turn (about the upright axis) and move that carry triangle a onto triangle b. */
function carry(a, b) {
  const ang = (p) => Math.atan2((p[1][1] + p[2][1]) / 2 - p[0][1], (p[1][0] + p[2][0]) / 2 - p[0][0]);
  const turn = ang(b) - ang(a);
  const mean = (p) => [0, 1, 2].map((k) => (p[0][k] + p[1][k] + p[2][k]) / 3);
  const ca = mean(a), cb = mean(b), c = Math.cos(turn), s = Math.sin(turn);
  return (q) => { const x = q[0] - ca[0], y = q[1] - ca[1]; return [cb[0] + x * c - y * s, cb[1] + x * s + y * c, cb[2] + q[2] - ca[2]]; };
}

const place = (t, move) => { const p = t.p.map(move); return { at: null, p, raw: p.map(([x, y, z]) => [x, z, -y]), uv: t.uv }; };
const remove = (mesh, gone) => { const g = new Set(gone); mesh.tris = mesh.tris.filter((t) => !g.has(t)); mesh.touched = true; };

function writeMesh(doc, mesh) {
  const { prim, tris } = mesh;
  const oldP = prim.getAttribute('POSITION'), oldU = prim.getAttribute('TEXCOORD_0'), oldI = prim.getIndices();
  const pos = [], uv = [], index = [];
  const seen = new Map(); // corners kept from the file stay in the file's order and are shared as before
  for (const t of tris) for (let k = 0; k < 3; k++) {
    const key = t.at ? t.at[k] : [...t.raw[k], ...t.uv[k]].map(Math.fround).join();
    if (!seen.has(key)) { seen.set(key, pos.length / 3); pos.push(...t.raw[k]); uv.push(...t.uv[k]); }
    index.push(seen.get(key));
  }
  const buffer = oldP.getBuffer();
  prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer));
  prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uv)).setBuffer(buffer));
  prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(index)).setBuffer(buffer));
  for (const old of [oldP, oldU, oldI]) if (old.listParents().length <= 1) old.dispose();
}

/** Every triangle that is not wholly inside a box, as text: must be the same before and after. (Floor cut along a box is checked where it is cut.) */
const outsideOf = (tris, but, boxes) => tris.filter((t) => !but.has(t) && !boxes.some((b) => t.p.every((p) => inside(b, p)))).map((t) => [...t.raw.flat(), ...t.uv.flat()].map(Math.fround).join()).join('\n');

// ---- heal: dark prints on a floor of boards ------------------------------------------------

const CELL = 0.0025; // metres: finer than the bake's own pixels
const lum = (a, o) => 0.3 * a[o] + 0.59 * a[o + 1] + 0.11 * a[o + 2];

async function heal(doc, mesh, region, step) {
  const inner = region.box;
  const RIM = 0.06; // metres drawn round the box, so the small picture has neighbours to blend with at its edge
  const box = { min: [inner.min[0] - RIM, inner.min[1] - RIM, inner.min[2]], max: [inner.max[0] + RIM, inner.max[1] + RIM, inner.max[2]] };
  const texture = pictureOf(mesh.prim);
  const img = await pixels(texture);
  const w = Math.round((box.max[0] - box.min[0]) / CELL), h = Math.round((box.max[1] - box.min[1]) / CELL);
  const plan = new Float32Array(w * h * 3), board = new Int32Array(w * h).fill(-1), top = new Float32Array(w * h).fill(-1e9);
  const upward = (p) => lean(p) > 0.9;
  const floor = []; // triangles that reach into the box, with their board
  pieces(mesh.tris).forEach((piece, id) => { for (const t of piece) if (upward(t.p) && [0, 1].every((a) => Math.max(...t.p.map((q) => q[a])) > box.min[a] && Math.min(...t.p.map((q) => q[a])) < box.max[a]) && t.p.every((q) => q[2] >= box.min[2] && q[2] <= box.max[2])) floor.push({ t, id }); });

  /** Visit every point of a grid that a triangle covers: corners c (x, y), visit(x, y, weights). */
  const cover = (c, W, H, visit) => {
    const area = (c[1][0] - c[0][0]) * (c[2][1] - c[0][1]) - (c[1][1] - c[0][1]) * (c[2][0] - c[0][0]);
    if (Math.abs(area) < 1e-9) return;
    const x0 = Math.max(0, Math.floor(Math.min(...c.map((q) => q[0])))), x1 = Math.min(W - 1, Math.ceil(Math.max(...c.map((q) => q[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...c.map((q) => q[1])))), y1 = Math.min(H - 1, Math.ceil(Math.max(...c.map((q) => q[1]))));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const b = ((px - c[0][0]) * (c[2][1] - c[0][1]) - (py - c[0][1]) * (c[2][0] - c[0][0])) / area;
      const d = ((c[1][0] - c[0][0]) * (py - c[0][1]) - (c[1][1] - c[0][1]) * (px - c[0][0])) / area;
      const a = 1 - b - d;
      if (a >= -1e-6 && b >= -1e-6 && d >= -1e-6) visit(x, y, a, b, d);
    }
  };
  const mix = (v, a, b, d) => a * v[0] + b * v[1] + d * v[2];

  for (const { t, id } of floor) cover(t.p.map((q) => [(q[0] - box.min[0]) / CELL, (q[1] - box.min[1]) / CELL]), w, h, (x, y, a, b, d) => {
    const z = mix(t.p.map((q) => q[2]), a, b, d), i = y * w + x;
    if (z <= top[i]) return;
    top[i] = z; board[i] = id;
    const u = Math.min(img.w - 1, Math.floor(mix(t.uv.map((q) => q[0]), a, b, d) * img.w)), v = Math.min(img.h - 1, Math.floor(mix(t.uv.map((q) => q[1]), a, b, d) * img.h));
    for (let k = 0; k < 3; k++) plan[i * 3 + k] = img.data[(v * img.w + u) * 3 + k];
  });

  // Where is it darker than its own board nearby? Rows run along the boards, so a gap between two boards is never "dark".
  const dark = new Uint8Array(w * h), bright = new Uint8Array(w * h); // bright: a nutshell or a match, never carried along the board
  const reach = Math.round(0.35 / CELL);
  for (let y = 0; y < h; y++) for (let x0 = 0; x0 < w;) {
    const id = board[y * w + x0];
    let x1 = x0;
    while (x1 < w && board[y * w + x1] === id) x1++;
    if (id >= 0) for (let x = x0; x < x1; x++) {
      const near = [];
      for (let k = Math.max(x0, x - reach); k < Math.min(x1, x + reach); k += 6) near.push(lum(plan, (y * w + k) * 3));
      near.sort((a, b) => a - b);
      const usual = near[Math.floor(near.length * 0.75)], here = lum(plan, (y * w + x) * 3);
      if (here < step.darker_than * usual) dark[y * w + x] = 1;
      else if (here > 1.7 * usual + 4) bright[y * w + x] = 1;
    }
    x0 = x1;
  }
  // Knots, nail heads and hairline cracks are the floor's own: keep any spot smaller than spot_cm2.
  const seen = new Uint8Array(w * h);
  const least = (step.spot_cm2 * 1e-4) / (CELL * CELL);
  const edge = Math.round((RIM + step.margin_m) / CELL) + 1; // a print that runs out of the box is not ours: half a repair would leave a hard line
  let spots = 0;
  for (let i = 0; i < dark.length; i++) {
    if (!dark[i] || seen[i]) continue;
    const spot = [i];
    seen[i] = 1;
    for (let k = 0; k < spot.length; k++) {
      const x = spot[k] % w, y = (spot[k] - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = (y + dy) * w + x + dx;
        if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h && dark[j] && !seen[j]) { seen[j] = 1; spot.push(j); }
      }
    }
    const cut = spot.some((j) => { const x = j % w, y = (j - x) / w; return x < edge || y < edge || x >= w - edge || y >= h - edge; });
    if (spot.length < least || cut) for (const j of spot) dark[j] = 0; else spots++;
  }
  // Take in the soft edge, then carry the board across each gap along its row.
  const m = Math.round(step.margin_m / CELL);
  const wide = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (dark[y * w + x]) for (let dy = -m; dy <= m; dy++) for (let dx = -m; dx <= m; dx++) if (dx * dx + dy * dy <= m * m && x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) wide[(y + dy) * w + x + dx] = 1;
  for (let i = 0; i < wide.length; i++) if (bright[i]) wide[i] = 0;
  const fixed = Float32Array.from(plan);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!wide[i] || board[i] < 0) continue;
    let end = x;
    while (end < w && wide[y * w + end] && board[y * w + end] === board[i]) end++;
    const side = (from, dir) => { // the board's usual colour in the first clean 6 cm on this side, and up to 15 cm of it
      const cells = [];
      for (let k = from; k >= 0 && k < w && board[y * w + k] === board[i] && !wide[y * w + k] && cells.length < 60; k += dir) if (!bright[y * w + k]) cells.push((y * w + k) * 3);
      return cells.length ? { cells, mean: [0, 1, 2].map((c) => cells.slice(0, 24).map((o) => plan[o + c]).sort((a, b) => a - b)[Math.floor(Math.min(24, cells.length) / 2)]) } : null;
    };
    const L = side(x - 1, -1), R = side(end, 1);
    if (L || R) for (let k = x; k < end; k++) {
      const share = L && R ? (k - x + 0.5) / (end - x) : L ? 0 : 1;
      const S = share < 0.5 ? L : R;
      const n = share < 0.5 ? k - x : end - 1 - k;
      const lap = S.cells.length > 1 ? n % (2 * S.cells.length - 2) : 0;
      const o = S.cells[lap < S.cells.length ? lap : 2 * S.cells.length - 2 - lap]; // the board's grain, mirrored
      for (let c = 0; c < 3; c++) {
        const level = L && R ? L.mean[c] * (1 - share) + R.mean[c] * share : S.mean[c];
        fixed[(y * w + k) * 3 + c] = level * (0.4 + 0.6 * Math.min(1.25, (plan[o + c] + 1) / (S.mean[c] + 1)));
      }
    } else for (let k = x; k < end; k++) wide[y * w + k] = 0;
    x = end - 1;
  }

  const changed = wide.reduce((n, v, i) => n + (v && board[i] >= 0 ? 1 : 0), 0);
  if (!spots) return { spots: 0 };

  // Between two boards there is no floor to draw: borrow the nearest board, so its edge does not blend with black.
  const far = Math.round(0.03 / CELL);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (board[y * w + x] < 0) for (let d = 1; d <= far; d++) {
    const from = [y - d, y + d].find((v) => v >= 0 && v < h && board[v * w + x] >= 0);
    if (from === undefined) continue;
    for (let c = 0; c < 3; c++) fixed[(y * w + x) * 3 + c] = fixed[(from * w + x) * 3 + c];
    break;
  }
  const pw = Math.round((box.max[0] - box.min[0]) * step.pixels_per_m), ph = Math.round((box.max[1] - box.min[1]) * step.pixels_per_m);
  const raw = Buffer.from(Uint8Array.from(fixed, (v) => Math.max(0, Math.min(255, Math.round(v)))));
  const png = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).resize(pw, ph, { fit: 'fill' }).png().toBuffer();

  // Cut the floor along the box. What lies outside keeps its picture; what lies inside takes the small one.
  const patch = [];
  for (const { t } of floor) {
    let rest = [0, 1, 2].map((k) => ({ p: t.p[k], uv: t.uv[k] }));
    const outside = [];
    for (const [axis, at, sign] of [[0, inner.min[0], 1], [0, inner.max[0], -1], [1, inner.min[1], 1], [1, inner.max[1], -1]]) {
      const [kept, off] = split(rest, axis, at, sign);
      outside.push(...fan(off));
      rest = kept;
      if (rest.length < 3) break;
    }
    const within = fan(rest);
    if (!within.length) continue;
    const whole = !outside.length;
    if (!whole) { mesh.cut.add(t); outside.forEach((o) => mesh.pieces.add(o)); }
    if (Math.abs(size(t.p) - [...within, ...outside].reduce((n, o) => n + size(o.p), 0)) > 1e-8) throw new Error(`${region.name}: the floor was cut wrongly`);
    remove(mesh, [t]);
    mesh.tris.push(...outside);
    for (const o of whole ? [t] : within) patch.push({ ...o, at: null, uv: o.p.map((q) => [(q[0] - box.min[0]) / (box.max[0] - box.min[0]), (q[1] - box.min[1]) / (box.max[1] - box.min[1])]) });
  }
  const old = mesh.prim.getMaterial();
  const lit = !old.getBaseColorTexture();
  const material = old.clone().setName(`${old.getName()}_mended`);
  const small = doc.createTexture(`${mesh.name}_mended`).setMimeType('image/png').setImage(new Uint8Array(png));
  if (old.getBaseColorTexture()) material.setBaseColorTexture(small);
  if (old.getEmissiveTexture()) material.setEmissiveTexture(small);
  const info = lit ? material.getEmissiveTextureInfo() : material.getBaseColorTextureInfo();
  info.setWrapS(33071).setWrapT(33071); // clamp to the edge
  const buffer = mesh.prim.getAttribute('POSITION').getBuffer();
  const blank = () => doc.createAccessor().setBuffer(buffer);
  const prim = doc.createPrimitive().setMaterial(material)
    .setAttribute('POSITION', blank().setType('VEC3').setArray(new Float32Array(3)))
    .setAttribute('TEXCOORD_0', blank().setType('VEC2').setArray(new Float32Array(2)))
    .setIndices(blank().setType('SCALAR').setArray(new Uint32Array(1)));
  const node = doc.createNode(`${mesh.name}_mended`).setMesh(doc.createMesh(`${mesh.name}_mended`).addPrimitive(prim));
  (mesh.node.getParentNode() || doc.getRoot().listScenes()[0])?.addChild(node);
  writeMesh(doc, { prim, tris: patch });
  return { spots, mended_cm2: Math.round(changed * CELL * CELL * 1e4), triangles: patch.length, picture: [pw, ph] };
}

/** Cut a flat outline by an upright plane: [the part on the wanted side, the rest]. Shared edges are always cut at the same point. */
function split(ring, axis, at, sign) {
  const keep = [], off = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const da = (a.p[axis] - at) * sign, db = (b.p[axis] - at) * sign;
    if (da >= 0) keep.push(a);
    if (da <= 0) off.push(a);
    if (da * db < 0) {
      const [m, n, dm, dn] = a.p.join() < b.p.join() ? [a, b, da, db] : [b, a, db, da];
      const s = dm / (dm - dn), mix = (u, v) => u.map((c, k) => c + (v[k] - c) * s);
      const c = { p: mix(m.p, n.p), uv: mix(m.uv, n.uv) };
      c.p[axis] = at;
      keep.push(c);
      off.push(c);
    }
  });
  return [keep, off];
}
const size = (p) => { const u = sub(p[1], p[0]), v = sub(p[2], p[0]); return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; };
const fan = (ring) => { const out = []; for (let i = 1; i + 1 < ring.length; i++) { const c = [ring[0], ring[i], ring[i + 1]], p = c.map((q) => q.p); if (size(p) > 1e-12) out.push({ at: null, p, raw: p.map(([x, y, z]) => [x, z, -y]), uv: c.map((q) => q.uv) }); } return out; };

// ---------------------------------------------------------------------------------------------

/** Mend a set in place. Returns one line of numbers per step. Throws when a step finds nothing to do. */
export async function cleanSet(doc, spec) {
  checkSpec(spec);
  const boxes = spec.regions.map((r) => r.box);
  const plain = (n) => { const p = n.getMesh()?.listPrimitives(); return p?.length === 1 && p[0].getIndices() && p[0].getAttribute('TEXCOORD_0') && [...n.getWorldMatrix()].every((v, i) => v === (i % 5 ? 0 : 1)); };
  const meshes = doc.getRoot().listNodes().filter(plain).map(readMesh);
  const pictures = new Map();
  const picture = async (mesh) => { const t = pictureOf(mesh.prim); if (!t) return null; if (!pictures.has(t)) pictures.set(t, await pixels(t)); return pictures.get(t); };
  const log = [];
  for (const region of spec.regions) {
    const { box, name } = region;
    const whole = (piece) => piece.every((t) => t.p.every((p) => inside(box, p)));
    /** Pieces in the box, found among the triangles that could belong to one. */
    const here = () => meshes.map((mesh) => ({ mesh, list: mesh.tris.some((t) => t.p.every((p) => inside(box, p))) ? pieces(mesh.tris).filter(whole) : [] }));
    const named = (at, all, what) => {
      const hits = all.flatMap(({ mesh, list }) => list.map((piece) => ({ mesh, piece, off: Math.hypot(...sub(middle(piece.flatMap((t) => t.p)), at)) }))).filter((x) => x.off < NEAR).sort((a, b) => a.off - b.off);
      if (!hits.length) throw new Error(`${name}: no ${what} at ${at.join(', ')}`);
      return hits[0];
    };
    for (const step of region.do) {
      const did = { region: name, op: step.op };
      if (step.op === 'drop') {
        did.pieces = 0; did.triangles = 0;
        for (const at of step.named || []) {
          const hits = meshes.flatMap((mesh) => mesh.tris.filter((t) => t.p.every((p) => inside(box, p))).map((t) => ({ mesh, t, off: Math.hypot(...sub(middle(t.p), at)) }))).filter((x) => x.off < NEAR / 4);
          if (hits.length !== 1) throw new Error(`${name}: ${hits.length} triangles at ${at.join(', ')}, not one`);
          remove(hits[0].mesh, [hits[0].t]);
          did.pieces++; did.triangles++;
        }
        if (!step.named) for (const { mesh, list } of here()) {
          const gone = [];
          for (const piece of list) {
            if (piece.length > (step.triangles || 1)) continue;
            if (step.darker_than !== undefined) { const img = await picture(mesh); if (!img || brightness(piece, img) >= step.darker_than) continue; }
            gone.push(...piece);
            did.pieces++;
          }
          if (gone.length) { remove(mesh, gone); did.triangles += gone.length; }
        }
        if (!did.pieces) throw new Error(`${name}: nothing to drop`);
      } else if (step.op === 'rebuild') {
        const all = here();
        const loose = named(step.from.loose, all.map(({ mesh, list }) => ({ mesh, list: list.filter((p) => p.length === 1) })), 'loose triangle');
        const body = named(step.from.body, all.map(({ mesh, list }) => ({ mesh, list: list.filter((p) => p.length > 1) })), 'body');
        if (body.mesh !== loose.mesh) throw new Error(`${name}: the loose triangle and its body are in different meshes`);
        const want = edges(loose.piece[0].p);
        const only = step.only || box;
        did.copies = 0;
        for (const piece of all.find((x) => x.mesh === loose.mesh).list) {
          if (piece.length !== 1 || piece === loose.piece || !piece[0].p.every((p) => inside(only, p))) continue;
          if (!edges(piece[0].p).every((e, i) => Math.abs(e - want[i]) < 0.001)) continue;
          const copy = body.piece.map((t) => place(t, carry(loose.piece[0].p, piece[0].p)));
          if (!whole(copy)) throw new Error(`${name}: a copy would leave the box`);
          remove(loose.mesh, piece);
          loose.mesh.tris.push(...copy);
          did.copies++;
        }
        if (!did.copies) throw new Error(`${name}: nothing to rebuild`);
      } else if (step.op === 'stretch') {
        const { mesh, piece } = named(step.piece, here(), 'piece');
        const zs = piece.flatMap((t) => t.p.map((p) => p[2]));
        const low = Math.min(...zs), half = (low + Math.max(...zs)) / 2;
        // The top of a thin, warped piece can dip below its half height: its corners stay, or the top would fold down.
        const level = piece.filter((t) => lean(t.p) > 0.99 && size(t.p) > 1e-5).map((t) => ({ t, z: (t.p[0][2] + t.p[1][2] + t.p[2][2]) / 3 }));
        const roof = Math.max(...level.map((l) => l.z)) - (half - low);
        const top = new Set(level.filter((l) => l.z > roof).flatMap((l) => l.t.p.map(String)));
        const longer = piece.map((t) => place(t, ([x, y, z]) => [x, y, z < half && !top.has(String([x, y, z])) ? step.down_to + z - low : z]));
        if (!whole(longer)) throw new Error(`${name}: the stretched piece would leave the box`);
        if (step.sides_like) {
          const like = mesh.tris.map((t) => ({ t, off: Math.hypot(...sub(middle(t.p), step.sides_like)) })).sort((a, b) => a.off - b.off)[0];
          if (!like || like.off > NEAR) throw new Error(`${name}: no triangle at ${step.sides_like.join(', ')}`);
          const spot = [0, 1].map((k) => (like.t.uv[0][k] + like.t.uv[1][k] + like.t.uv[2][k]) / 3);
          for (const t of longer) if (steep(t.p)) t.uv = [spot, spot, spot];
        }
        remove(mesh, piece);
        mesh.tris.push(...longer);
        did.metres = +(low - step.down_to).toFixed(4);
      } else {
        const mesh = meshes.find((m) => m.name === step.mesh);
        if (!mesh) throw new Error(`${name}: no mesh ${step.mesh}`);
        Object.assign(did, await heal(doc, mesh, region, step));
        if (!did.spots) throw new Error(`${name}: nothing to heal`);
      }
      log.push(did);
    }
  }
  meshes.forEach((m) => { if (outsideOf(m.original, m.cut, boxes) !== outsideOf(m.tris, m.pieces, boxes)) throw new Error(`${m.name}: something outside the named regions changed`); });
  for (const m of meshes) if (m.touched) writeMesh(doc, m);
  return log;
}
