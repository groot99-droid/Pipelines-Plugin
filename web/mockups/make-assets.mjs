// Makes the small committed images for the home page and the two mock-ups.
//
//   cd web/scripts
//   SETS_SRC=<folder with the film-set pictures> GALLERIES_SRC=<folder with the galleries stills> \
//   KEYART_SRC=<folder with one folder per game> node ../mockups/make-assets.mjs
//
// Sources are read only. Output goes to web/site/src/assets/home as WebP, each file
// under its size limit. sharp is taken from web/scripts/node_modules (run it from there).
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { mkdirSync, statSync, existsSync } from 'node:fs';

const require = createRequire(pathToFileURL(join(process.cwd(), 'x.js')));
const sharp = require('sharp');
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'site', 'src', 'assets', 'home');
mkdirSync(OUT, { recursive: true });

const need = (name) => {
  const v = process.env[name];
  if (!v || !existsSync(v)) {
    console.error(`Set ${name} to a folder that exists.`);
    process.exit(2);
  }
  return v;
};
const SETS = need('SETS_SRC');
const GAL = need('GALLERIES_SRC');
const KEY = need('KEYART_SRC');

// Lowers quality until the file fits its limit.
async function fit(src, out, { width, height, limit, start = 80, position = 'centre' }) {
  for (let q = start; q >= 30; q -= 4) {
    await sharp(src)
      .resize(width, height, { fit: 'cover', position })
      .webp({ quality: q, effort: 6 })
      .toFile(join(OUT, out));
    const size = statSync(join(OUT, out)).size;
    if (size <= limit) {
      console.log(`${out}  ${width}x${height}  q${q}  ${Math.round(size / 1024)} KB`);
      return;
    }
  }
  console.error(`${out}: could not fit ${limit} bytes`);
  process.exitCode = 1;
}

const KB = 1024;
// The two candidate home sets, at phone, 1x and 2x widths.
const sets = [
  ['ten-bells', join(SETS, 'ten-bells', 'hero.jpg')],
  ['galleries', join(GAL, 'RF_Cam_Story_01_establishing.jpg')],
];
for (const [name, src] of sets) {
  await fit(src, `${name}-640.webp`, { width: 640, height: 360, limit: 45 * KB, start: 80 });
  await fit(src, `${name}-1280.webp`, { width: 1280, height: 720, limit: 148 * KB, start: 90 });
  await fit(src, `${name}-1920.webp`, { width: 1920, height: 1080, limit: 198 * KB, start: 86 });
}

// Frames for call-sheet rows and contact sheets, 480 px wide.
const frames = [
  ['fr-ten-bells-room', join(SETS, 'ten-bells', 'PUB2_Door.jpg')],
  ['fr-ten-bells-hearth', join(SETS, 'ten-bells', 'PUB2_Hearth.jpg')],
  ['fr-leman-street', join(SETS, 'leman-street', 'hero.jpg')],
  ['fr-whitechapel-1888', join(SETS, 'whitechapel-1888', 'hero.jpg')],
  ['fr-galleries-wide', join(GAL, 'RF_Cam_Wide.jpg')],
  ['fr-galleries-door', join(GAL, 'RF_Cam_Entrance.jpg')],
];
for (const g of ['lord-of-the-sea', 'lira-calyx', 'missing-campsites', 'stuffed-ones', 'endless-temple', 'heartstream']) {
  frames.push([`fr-esc-${g}`, join(KEY, g, 'keyart', 'key-art-wide.jpg')]);
}
for (const [name, src] of frames) {
  await fit(src, `${name}.webp`, { width: 480, height: 270, limit: 30 * KB, start: 70 });
}
