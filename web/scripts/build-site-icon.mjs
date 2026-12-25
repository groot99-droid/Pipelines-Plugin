// Makes the site's icon files from the rose of the owner's logo.
//
//   node web/scripts/build-site-icon.mjs            write the files
//   node web/scripts/build-site-icon.mjs --check    exit 1 if a file is missing or differs
//
// Source: web/site/src/assets/brand/rose-mark.png, a 512 px square cut from the owner's logo
// (the rose on its own paper colour). The full logo files are kept outside the repo.
// Written to web/site/public:
//   favicon.ico            32 px, for browsers that ask for it by name
//   favicon.png            96 px with rounded corners, the icon the pages link
//   apple-touch-icon.png   180 px, square and with no transparency, as phones expect
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { WEB, args } from './lib/common.mjs';

const a = args();
const src = join(WEB, 'site', 'src', 'assets', 'brand', 'rose-mark.png');
const pub = join(WEB, 'site', 'public');

const rounded = async (size) => {
  const r = Math.round(size * 0.18);
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}"/></svg>`);
  return sharp(src).resize(size, size).composite([{ input: mask, blend: 'dest-in' }]).png({ compressionLevel: 9 }).toBuffer();
};
// One PNG inside an ICO container: a 6-byte header, one 16-byte entry, then the picture.
const ico = (png, size) => {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
  head.writeUInt8(size, 6); head.writeUInt8(size, 7);
  head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
};

const files = {
  'favicon.ico': ico(await rounded(32), 32),
  'favicon.png': await rounded(96),
  'apple-touch-icon.png': await sharp(src).resize(180, 180).flatten({ background: '#f6efdd' }).png({ compressionLevel: 9 }).toBuffer(),
};
let bad = 0;
for (const [name, data] of Object.entries(files)) {
  const path = join(pub, name);
  if (a.check) {
    const same = existsSync(path) && readFileSync(path).equals(data);
    console.log(`${same ? 'ok  ' : 'FAIL'} ${name}${same ? '' : '  differs from what the source makes'}`);
    if (!same) bad = 1;
  } else {
    writeFileSync(path, data);
    console.log(`ok   ${name}  ${data.length} bytes`);
  }
}
process.exit(bad);
