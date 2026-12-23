// Asks the media host once for the thumbnail of every model, and reports how many answer.
//
//   node check-model-thumbs.mjs [--base https://...] [--json <file>]
//
// One HEAD request for each thumbnail file the site can ask for, six at a time, ten seconds each, and a hard limit
// of three minutes on the run. It reads web/site/src/data/models.json. Exit 1 when a thumbnail does not answer 200
// with a picture, or when its size is not the size in the data.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Every thumbnail file of every model, and the models that have none. */
export function thumbFiles(models) {
  const files = [];
  const none = [];
  for (const m of models) {
    const sizes = m.thumb_web?.sizes ?? [];
    if (!m.thumb_web?.media || !sizes.length) { none.push(m.slug); continue; }
    for (const s of sizes) files.push({ slug: m.slug, path: `${m.thumb_web.media}-${s.w}.webp`, bytes: s.bytes });
  }
  return { files, none };
}

async function main() {
  const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
  setTimeout(() => { console.error('HARD LIMIT: 180 s passed, giving up.'); process.exit(3); }, 180000).unref();
  const base = arg('base', 'https://groot99-droid.github.io/hub-media').replace(/\/+$/, '');
  const { models } = JSON.parse(readFileSync(join(HERE, '..', 'site', 'src', 'data', 'models.json'), 'utf8'));
  const { files, none } = thumbFiles(models);
  const queue = [...files];
  const rows = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      let status = 0, type = '', length = 0, error = '';
      try {
        const r = await fetch(`${base}/${f.path}`, { method: 'HEAD', signal: AbortSignal.timeout(10000) });
        status = r.status; type = r.headers.get('content-type') || ''; length = Number(r.headers.get('content-length') || 0);
      } catch (e) { error = e.name; }
      rows.push({ ...f, status, type, length, error, ok: status === 200 && /^image\//.test(type) && (!length || length === f.bytes) });
    }
  }));
  const bad = rows.filter((r) => !r.ok);
  const whole = new Set(files.map((f) => f.slug)).size - new Set(bad.map((r) => r.slug)).size;
  console.log(`${models.length} models: ${whole} with every thumbnail answering, ${none.length} with no thumbnail in the data`);
  console.log(`${rows.length - bad.length} of ${rows.length} thumbnail files answer`);
  for (const r of bad) console.log(`  ${r.path}: ${r.status || r.error}, ${r.type || 'no type'}, ${r.length} bytes against ${r.bytes}`);
  const out = arg('json');
  if (out) writeFileSync(resolve(out), JSON.stringify({ base, none, rows }, null, 1));
  process.exit(bad.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
