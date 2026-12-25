// The pictures of the morphing logo, from the cut-outs and the name line. All have a see-through background.
//
//   node web/scripts/build-logo-assets.mjs --src <folder with the cut-outs>
//
// In: PNG files with alpha, all the same size and laid over one another exactly: the six in LOGOS below, and
// name-line.png with the studio's name alone. Any other file in the folder is left alone.
// Out, in web/site/src/assets/brand/logos/:
//   logo-<n>-<name>-<size>.webp   the marks, all cut with one window, so they stay in register;
//   name-line-<size>.webp         the name, in a tight window of its own (not at 300: nobody could read it);
//   layout.json                   the widths there are, the size of the mark pictures, and where the name goes
//                                 under them, in parts of the mark window's width.
// The sizes are widths in pixels: 1200 and 600 for a large logo, 300 for one shown at up to 150 CSS pixels.
// No file may be over 200 KB: the quality goes down until it fits.
import { writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { WEB, args, fail, exists, writeJson } from './lib/common.mjs';

const LOGOS = {
  'logo-1-glass-rose': 'logo-1-glass',
  'logo-2-felt': 'logo-2-felt',
  'logo-3-cartoon': 'logo-3-cartoon',
  'logo-4-paper-collage': 'logo-4-collage',
  'logo-5-geometric': 'logo-5-geometric',
  'logo-7-sunflower-oil': 'logo-7-sunflower',
};
const SIZES = [1200, 600, 300];
const LIMIT = 200_000;
const OUT = join(WEB, 'site', 'src', 'assets', 'brand', 'logos');

const { src } = args();
if (!src) fail('usage: node web/scripts/build-logo-assets.mjs --src <folder with the cut-outs>');
const input = (name) => join(resolve(src), `${name}.png`);
for (const name of [...Object.keys(LOGOS), 'name-line']) if (!exists(input(name))) fail(`STOPPED: ${name}.png is not in the folder.`);

sharp.concurrency(2);

// The box around everything at least half solid, and the size of the picture.
async function solid(name) {
  const { data, info } = await sharp(input(name)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const b = { left: info.width, top: info.height, right: 0, bottom: 0, width: info.width, height: info.height };
  for (let y = 0, i = 0; y < info.height; y++) for (let x = 0; x < info.width; x++, i++) {
    if (data[i] < 128) continue;
    b.left = Math.min(b.left, x);
    b.right = Math.max(b.right, x + 1);
    b.top = Math.min(b.top, y);
    b.bottom = Math.max(b.bottom, y + 1);
  }
  return b;
}

// The smallest window round a box, with at least this margin, that scales to whole pixels at every size.
// (At 1200 wide the height is a multiple of four, so that the 600 and 300 files are exactly a half and a quarter.) Whatever is over is shared out on both sides.
function around(box, margin) {
  const w0 = box.right - box.left + 2 * margin;
  const h0 = box.bottom - box.top + 2 * margin;
  let best = null;
  for (let high = 4; high <= 2400; high += 4) {
    for (let width = w0; width < w0 + 80; width++) {
      const height = (width * high) / 1200;
      if (height < h0 || !Number.isInteger(height)) continue;
      if (!best || width * height < best.width * best.height) best = { width, height, high };
      break;
    }
  }
  const left = Math.round((box.left + box.right - best.width) / 2);
  const top = Math.round((box.top + box.bottom - best.height) / 2);
  if (left < 0 || top < 0 || left + best.width > box.width || top + best.height > box.height) fail('STOPPED: the window does not fit in the picture.');
  return { left, top, ...best };
}

async function write(name, file, window, sizes = SIZES) {
  const { left, top, width, height, high } = window;
  for (const size of sizes) {
    let quality = 86;
    let out;
    do {
      out = await sharp(input(name)).extract({ left, top, width, height }).resize(size, (high * size) / 1200, { kernel: 'lanczos3' })
        .webp({ quality, alphaQuality: 100, effort: 6 }).toBuffer();
      quality -= 4;
    } while (out.length > LIMIT && quality > 30);
    if (out.length > LIMIT) fail(`STOPPED: ${file}-${size}.webp will not go under ${LIMIT} bytes.`);
    const path = join(OUT, `${file}-${size}.webp`);
    writeFileSync(path, out);
    console.log(`${file}-${size}.webp  ${statSync(path).size} bytes  quality ${quality + 4}`);
  }
}

const boxes = [];
for (const name of Object.keys(LOGOS)) boxes.push(await solid(name));
if (boxes.some((b) => b.width !== boxes[0].width || b.height !== boxes[0].height)) fail('STOPPED: the cut-outs are not all the same size.');
const all = {
  ...boxes[0],
  left: Math.min(...boxes.map((b) => b.left)),
  top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)),
  bottom: Math.max(...boxes.map((b) => b.bottom)),
};
const mark = around(all, 28);
const line = around(await solid('name-line'), 4);
console.log('mark window', mark, 'name window', line);

for (const [name, file] of Object.entries(LOGOS)) await write(name, file, mark);
await write('name-line', 'name-line', line, [1200, 600]);

const part = (n) => Number((n / mark.width).toFixed(5));
writeJson(join(OUT, 'layout.json'), {
  sizes: [...SIZES].sort((a, b) => a - b),
  mark: { width: 1200, height: mark.high },
  // left and width: along the mark window. top: from its lower edge down to the name picture (negative: they overlap).
  name: { width: 1200, height: line.high, left: part(line.left - mark.left), top: part(line.top - mark.top - mark.height), across: part(line.width) },
});
