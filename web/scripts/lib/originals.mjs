// Downloaded originals of scene stills: <media>/_originals/<key>.jpg (or .webp, see endOf), and beside them a list of the
// address each one came from. A scene that is rendered again keeps its key but gets a new address, so
// a file is used again only while its address is the one asked for.
import { existsSync, readdirSync, rmSync, statSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { onStillsHost, readJson, writeJson } from './common.mjs';

/**
 * @param {object} o
 * @param {string} o.media      the media folder
 * @param {Map<string, number>} [o.bytesOf]  byte counts the delivery states, by address
 * @param {typeof fetch} [o.fetchImpl]       for tests
 * @param {string} [o.list]     file name of the list of addresses: a script that may run beside another one keeps its own
 * @param {(key: string) => string} [o.endOf]  what the file name of a key ends in, when it is not .jpg
 */
export function originals({ media, bytesOf = new Map(), fetchImpl = fetch, list = '_addresses.json', endOf = () => '.jpg' }) {
  const root = join(media, '_originals');
  const LIST = join(root, list);
  let from = {};
  if (existsSync(LIST)) { try { from = readJson(LIST).from || {}; } catch { from = {}; } }
  let dirty = false;
  const stat = { fetched: 0, again: 0, refused: 0, sizeOff: [] };
  const fileOf = (key) => join(root, ...`${key}${endOf(key)}`.split('/'));

  // Is the file on disk the one at this address?
  function current(key, url) {
    const file = fileOf(key);
    if (!existsSync(file) || statSync(file).size === 0) return false;
    if (from[key]) return from[key] === url;
    // Downloaded before addresses were written down: trusted only if its size is the one the delivery states.
    const want = bytesOf.get(url);
    if (want && statSync(file).size === want) { from[key] = url; dirty = true; return true; }
    return false;
  }

  /** The original for a job { key, url }, downloaded if it is not here, its address has changed, or again is set. Null if it cannot be had. */
  async function get(job, { again = false } = {}) {
    if (!job.url) return null;
    if (!onStillsHost(job.url)) { stat.refused++; return null; }
    const file = fileOf(job.key);
    if (!again && current(job.key, job.url)) return file;
    const had = existsSync(file);
    let res;
    try { res = await fetchImpl(job.url, { redirect: 'error' }); } catch { return null; }
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return null;
    const want = bytesOf.get(job.url);
    if (want && buf.length !== want) stat.sizeOff.push(job.key);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file + '.tmp', buf);
    renameSync(file + '.tmp', file);
    from[job.key] = job.url;
    dirty = true;
    stat.fetched++;
    if (had) stat.again++;
    return file;
  }

  function save() {
    if (!dirty) return;
    mkdirSync(root, { recursive: true });
    writeJson(LIST, { version: 1, note: 'the address each downloaded original came from', from });
    dirty = false;
  }

  /** Deletes the originals in one folder of keys that are not wanted any more, and their addresses. Returns how many. */
  function prune(folder, wanted) {
    let n = 0;
    for (const key of Object.keys(from)) if (key.startsWith(`${folder}/`) && !wanted.has(key)) { delete from[key]; dirty = true; }
    const keep = new Set([...wanted].map(fileOf));
    (function walk(dir) {
      if (!existsSync(dir)) return;
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, d.name);
        if (d.isDirectory()) walk(p);
        else if (d.isFile() && !keep.has(p) && /\.(jpg|webp)(\.tmp)?$/.test(d.name)) { rmSync(p); n++; }
      }
    })(join(root, folder));
    return n;
  }

  return { get, save, stat, fileOf, prune };
}
