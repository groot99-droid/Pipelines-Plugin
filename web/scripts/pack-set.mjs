// Packs one walkable set (a GLB and its sidecar JSON) for the web.
//
//   node pack-set.mjs --in <set.glb> --name <name> --size 2048[,1024] [--out <media folder>] [--keep-original]
//
// Recipe: mesh compression (meshopt, which also quantises), WebP textures capped at
// the given size, no simplification. Nothing is removed from the model.
//
// Output, under <media folder>/sets/<name>/ :
//   <name>-<size>.glb    the packed model
//   <name>-<size>.json   the sidecar, cut down to what the viewer reads, plus a "packed" block
//   <name>-orig.glb/.json  a plain copy of the source, with --keep-original (for side-by-side checks)
//
// The media folder is never inside this repo. It comes from --out or the
// HUB_MEDIA_LOCAL variable; the script refuses to run without one.
import { spawnSync } from 'node:child_process';
import { brotliCompressSync, constants as zc } from 'node:zlib';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

function arg(name, fallback = null) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const flag = (name) => process.argv.includes('--' + name);

const source = arg('in');
const name = arg('name');
const sizes = (arg('size', '2048') || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
const mediaRoot = arg('out', process.env.HUB_MEDIA_LOCAL || '');

if (!source || !name || !sizes.length || !mediaRoot) {
  console.error('usage: node pack-set.mjs --in <set.glb> --name <name> --size 2048[,1024] [--out <media folder>] [--keep-original]');
  console.error('The media folder comes from --out or HUB_MEDIA_LOCAL.');
  process.exit(2);
}
if (!/^[a-z0-9_]+$/.test(name)) {
  console.error('The name may hold lower-case letters, digits and underscores only.');
  process.exit(2);
}
if (!existsSync(source)) {
  console.error('Source model not found.');
  process.exit(2);
}

const sidecarSource = source.replace(/\.glb$/i, '.json');
const outDir = join(resolve(mediaRoot), 'sets', name);
mkdirSync(outDir, { recursive: true });

// The viewer needs only these sidecar fields. Everything else (floor samples, bake
// reports) stays behind, which also keeps any stray path out of the media folder.
const KEEP = ['set', 'preset', 'project', 'scene', 'kind', 'conditions', 'sky', 'fog', 'rain', 'gain', 'wind', 'eye',
  'body', 'rise', 'spawns', 'objects', 'triangles', 'atlases', 'atlas_px', 'baked_megapixels'];
function sidecar(extra) {
  const full = existsSync(sidecarSource) ? JSON.parse(readFileSync(sidecarSource, 'utf8')) : {};
  const out = {};
  for (const k of KEEP) if (k in full) out[k] = full[k];
  if (Array.isArray(out.spawns)) out.spawns = out.spawns.map((s) => ({ name: s.name, position: s.position, yaw: s.yaw }));
  return { ...out, ...extra };
}

const mb = (n) => (n / 1048576).toFixed(2) + ' MB';
const brotli = (file) =>
  brotliCompressSync(readFileSync(file), { params: { [zc.BROTLI_PARAM_QUALITY]: 9, [zc.BROTLI_PARAM_LGWIN]: 24 } }).length;

const cli = join(HERE, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js');
if (!existsSync(cli)) {
  console.error('The packer is not installed: run "npm ci" in web/scripts.');
  process.exit(2);
}
const sourceBytes = statSync(source).size;
console.log(`${name}: source ${mb(sourceBytes)}`);

if (flag('keep-original')) {
  copyFileSync(source, join(outDir, `${name}-orig.glb`));
  writeFileSync(join(outDir, `${name}-orig.json`), JSON.stringify(sidecar({ glb: `${name}-orig.glb`, packed: { texture_size: 'orig', bytes: sourceBytes, source_bytes: sourceBytes } }), null, 1));
  console.log(`  orig  copied as ${name}-orig.glb`);
}

let failed = false;
for (const size of sizes) {
  const out = join(outDir, `${name}-${size}.glb`);
  const t0 = Date.now();
  const run = spawnSync(process.execPath, [cli, 'optimize', source, out,
    '--compress', 'meshopt', '--texture-compress', 'webp', '--texture-size', String(size), '--simplify', 'false'],
  { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (run.status !== 0 || !existsSync(out)) {
    console.error(`  ${size}: packing failed`);
    console.error((run.stderr || run.stdout || '').split('\n').slice(-8).join('\n'));
    failed = true;
    continue;
  }
  const bytes = statSync(out).size;
  const br = brotli(out);
  writeFileSync(join(outDir, `${name}-${size}.json`), JSON.stringify(sidecar({
    glb: `${name}-${size}.glb`,
    packed: { texture_size: size, bytes, brotli_bytes: br, source_bytes: sourceBytes, recipe: 'meshopt, webp, no simplify' },
  }), null, 1));
  console.log(`  ${String(size).padStart(4)}  ${mb(sourceBytes)} -> ${mb(bytes)} (${Math.round(100 * bytes / sourceBytes)}%), brotli ${mb(br)}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
process.exit(failed ? 1 : 0);
