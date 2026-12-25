// Web-sized copies of the film-set clips.
//
//   node web/scripts/encode-clips.mjs [--room3d <folder>] [--media <folder>] [--threads <n>]
//
// Reads the clips named in web/site/src/data/film-sets.json from <room3d>/site/video and writes
// H.264 at 1920 px wide, about 4 Mbit/s, no sound track (the sources have none), ready to start
// playing before the whole file has arrived, to <media>/sets-clips/<file>.
// Each clip also gets a lighter copy for phones, <media>/sets-clips/<name>-phone.mp4: 960 px wide, about 1 MB.
// A phone copy that is there and newer than its source is left as it is; it is never written over.
// Needs ffmpeg and ffprobe on the PATH (or FFMPEG and FFPROBE set to them).
// Safe to stop and run again: a clip is written under a temporary name first, and
// <media>/clips-manifest.json remembers the size and time of every source it has done.
// At the end it writes web/site/src/data/clip-sizes.json and rebuilds film-sets.json.
import { statSync, mkdirSync, renameSync, existsSync, rmSync } from 'node:fs';
import { join, resolve, dirname, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DATA, args, room3dDir, mediaDir, readJson, writeJson, writeMap, fail, exists } from './lib/common.mjs';

const a = args();
const room = room3dDir(a);
const media = mediaDir(a);
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const VIDEO_ROOT = resolve(room, 'site', 'video');
const setsFile = join(DATA, 'film-sets.json');
if (!exists(setsFile)) fail('STOPPED: no film-sets.json. Run build-film-sets.mjs first.');
try { execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' }); } catch { fail('STOPPED: ffmpeg was not found. Put it on the PATH or set FFMPEG.'); }

const MANIFEST = join(media, 'clips-manifest.json');
let manifest = {};
if (exists(MANIFEST)) { try { manifest = readJson(MANIFEST).clips || {}; } catch { manifest = {}; } }
const SETTINGS = 'x264 slow crf24 max4500k 1920w yuv420p';
const outDir = join(media, 'sets-clips');
mkdirSync(outDir, { recursive: true });

const probe = (file) => {
  const out = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(out);
  return { w: j.streams[0].width, h: j.streams[0].height, seconds: Math.round(Number(j.format.duration) * 10) / 10 };
};

const clips = [...new Set(readJson(setsFile).sets.flatMap((s) => s.clips.map((c) => c.src).filter(Boolean)))];
const t0 = Date.now();
const stat = { made: 0, skipped: 0, missing: [], failed: [], before: 0, after: 0 };
for (const src of clips) {
  const source = resolve(room, 'site', src);
  const name = src.split('/').pop();
  if (!(source === VIDEO_ROOT || source.startsWith(VIDEO_ROOT + sep)) || !/^[A-Za-z0-9_.-]+\.mp4$/.test(name)) fail(`STOPPED: a clip is outside the old site's video folder: ${name}`);
  if (!existsSync(source)) { stat.missing.push(name); continue; }
  const st = statSync(source);
  const out = join(outDir, name);
  const m = manifest[name];
  stat.before += st.size;
  if (m && m.srcSize === st.size && m.srcMtime === Math.round(st.mtimeMs) && m.settings === SETTINGS && existsSync(out) && statSync(out).size === m.bytes) {
    stat.skipped++; stat.after += m.bytes; continue;
  }
  const tmp = join(outDir, name.replace(/\.mp4$/, '.part.mp4'));
  try {
    execFileSync(FFMPEG, ['-v', 'error', '-y', '-i', source,
      '-vf', "scale='min(1920,iw)':-2:out_range=tv,format=yuv420p", '-color_range', 'tv',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-maxrate', '4500k', '-bufsize', '9000k',
      '-an', '-map_metadata', '-1', '-movflags', '+faststart', '-threads', String(Number(a.threads) || 4), tmp], { stdio: ['ignore', 'ignore', 'inherit'] });
    renameSync(tmp, out);
    const info = probe(out);
    const bytes = statSync(out).size;
    manifest[name] = { srcSize: st.size, srcMtime: Math.round(st.mtimeMs), settings: SETTINGS, ...info, bytes };
    writeJson(MANIFEST, { version: 1, clips: manifest });
    stat.made++; stat.after += bytes;
    console.log(`  ${name}: ${(st.size / 1048576).toFixed(1)} MB -> ${(bytes / 1048576).toFixed(1)} MB, ${info.w}x${info.h}, ${info.seconds} s`);
  } catch (e) {
    if (existsSync(tmp)) rmSync(tmp);
    stat.failed.push(name);
  }
}

// ---- the lighter copies for phones
const phones = {};
for (const src of clips) {
  const source = resolve(room, 'site', src);
  const name = src.split('/').pop().replace(/\.mp4$/, '-phone.mp4');
  const out = join(outDir, name);
  if (!existsSync(out)) {
    if (!existsSync(source)) continue;
    const tmp = join(outDir, name.replace(/\.mp4$/, '.part.mp4'));
    try {
      execFileSync(FFMPEG, ['-v', 'error', '-y', '-i', source,
        '-vf', "scale='min(960,iw)':-2:out_range=tv,format=yuv420p", '-color_range', 'tv',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '25', '-maxrate', '1500k', '-bufsize', '3000k',
        '-an', '-map_metadata', '-1', '-movflags', '+faststart', '-threads', String(Number(a.threads) || 4), tmp], { stdio: ['ignore', 'ignore', 'inherit'] });
      renameSync(tmp, out);
      console.log(`  ${name}: ${(statSync(out).size / 1048576).toFixed(2)} MB`);
    } catch {
      if (existsSync(tmp)) rmSync(tmp);
      stat.failed.push(name);
      continue;
    }
  } else if (existsSync(source) && statSync(source).mtimeMs > statSync(out).mtimeMs) {
    console.log(`note: ${name} is older than its clip. Take it away by hand to have it made again.`);
  }
  const info = probe(out);
  phones[src] = { media: `sets-clips/${name}`, w: info.w, h: info.h, bytes: statSync(out).size };
}

const table = {};
for (const src of clips) {
  const name = src.split('/').pop();
  const m = manifest[name];
  if (m && existsSync(join(outDir, name))) table[src] = { media: `sets-clips/${name}`, w: m.w, h: m.h, seconds: m.seconds, bytes: m.bytes, ...(phones[src] ? { phone: phones[src] } : {}) };
}
writeMap(join(DATA, 'clip-sizes.json'), { version: 1, format: 'mp4, H.264, no sound' }, 'clips', table);
console.log(`encoded ${stat.made} clips in ${((Date.now() - t0) / 1000).toFixed(0)} s; ${stat.skipped} already done; sources ${(stat.before / 1048576).toFixed(1)} MB, web copies ${(stat.after / 1048576).toFixed(1)} MB`);
if (stat.missing.length) console.log(`NOT FOUND (${stat.missing.length}): ${stat.missing.join(', ')}`);
if (stat.failed.length) console.log(`FAILED (${stat.failed.length}): ${stat.failed.join(', ')}`);
console.log('written: web/site/src/data/clip-sizes.json');
const here = dirname(fileURLToPath(import.meta.url));
console.log(execFileSync(process.execPath, [join(here, 'build-film-sets.mjs'), '--room3d', room], { encoding: 'utf8' }).trim());
process.exit(stat.failed.length ? 1 : 0);
