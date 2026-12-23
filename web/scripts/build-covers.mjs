// Fetches one cover picture per linked work and crops it for the Games and Work pages.
//
//   node build-covers.mjs [--refetch]
//
// Each picture comes by a plain GET from the owner's own published page (the address is
// recorded), is cropped to 1200x630 and 600x315 WebP under web/site/src/assets/covers/,
// and gets a line in covers.json there: source address, credit, alt text. A work with no
// picture is listed with "typeset": true and gets a typeset card on the page.
// Every file stays under 200 KB. Look at each cover before publishing: a script cannot.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'site', 'src', 'assets', 'covers');
const LIMIT = 200 * 1024;
setTimeout(() => { console.error('FAIL: timed out'); process.exit(3); }, 5 * 60_000).unref();
const fail = (m) => { console.error('FAIL: ' + m); process.exit(1); };

// The ids are those of web/hub.json. "position" is where the crop holds on to;
// "extract" first cuts a region out of a picture whose shape is far from the cover's.
const COVERS = [
  {
    id: 'look-over-there',
    source: 'https://raw.githubusercontent.com/groot99-droid/Look_Over_There/HEAD/docs/renders/parking_lot/1_arrival.jpg',
    position: 'centre',
    alt: 'A render from Look Over There: a shop front in blue and yellow with a sign that reads Look Over There, and a table with an umbrella and pastel chairs in the car park.',
    credit: '',
  },
  {
    id: 'who-did-it',
    source: 'https://groot99-droid.github.io/Who-Did-It/assets/video/intro.jpg',
    position: 'centre',
    alt: 'Pixel art from Who-Did-It: a castle against mountains at night, a full moon, and two torches burning between bare trees.',
    credit: '',
  },
  {
    id: 'right-door-wrong-exit',
    source: 'https://groot99-droid.github.io/Right-Door-Wrong-Exit/0.PNG',
    extract: { left: 0, top: 640, width: 1520, height: 798 },
    position: 'centre',
    alt: 'An arcade cabinet marked Exit Arcade in a yellow room. Its screen reads Right Door, Wrong Exit. A closed door stands behind it.',
    credit: '',
  },
  {
    id: 'the-intern',
    source: 'https://groot99-droid.github.io/The-Intern/blender/renders/_game/img/S1_C_IMG_IN.png',
    position: 'centre',
    alt: 'A pale, bare room: red chairs set out in rows facing a desk, and a circle marked on the floor.',
    note: 'An earlier render. The game has changed since.',
    credit: '',
  },
  {
    id: 'strategy-planner',
    source: 'https://groot99-droid.github.io/Strategy-Planner/images/sections/quiz.jpg',
    position: 'north',
    alt: 'Raphael, The School of Athens: philosophers gathered under the arches of a great hall.',
    credit: 'The School of Athens, Raphael. Public domain, via Wikimedia Commons.',
    licence: 'Public domain',
    credit_source: 'https://commons.wikimedia.org/wiki/File:%22The_School_of_Athens%22_by_Raffaello_Sanzio_da_Urbino.jpg',
  },
  {
    id: 'world-building',
    source: 'https://groot99-droid.github.io/Earth_Worldbuild/_Site/images/_hero/hero.jpg',
    position: 'centre',
    alt: 'An engraving in an old style: a dark globe under an arc of stars, and a small telescope on the ground before it.',
    credit: '',
  },
  {
    id: 'juniper-collective',
    source: 'https://groot99-droid.github.io/Juniper-Collective/assets/img/cliff-juniper-1200.webp',
    position: 'centre',
    alt: 'A juniper tree on a cliff edge above a sea of cloud at dusk.',
    credit: '',
  },
  { id: 'gamechat', typeset: true },
];

const cache = join(tmpdir(), 'hub-covers');
mkdirSync(cache, { recursive: true });
mkdirSync(OUT, { recursive: true });
async function fetchOnce(url) {
  const key = join(cache, createHash('sha1').update(url).digest('hex'));
  if (existsSync(key) && !process.argv.includes('--refetch')) return readFileSync(key);
  const res = await fetch(url, { signal: AbortSignal.timeout(90_000), headers: { 'user-agent': 'hub-cover-builder' } });
  if (!res.ok) fail(`${url} answered ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(key, buf);
  return buf;
}

const records = [];
let total = 0;
for (const c of COVERS) {
  if (c.typeset) { records.push({ id: c.id, typeset: true }); console.log(`ok   ${c.id}: typeset card, no picture`); continue; }
  const buf = await fetchOnce(c.source);
  const meta = await sharp(buf).metadata();
  const files = {};
  for (const [w, h] of [[1200, 630], [600, 315]]) {
    const name = `${c.id}-${w}x${h}.webp`;
    let out = null;
    for (const quality of [80, 72, 64, 56, 48]) {
      out = await (c.extract ? sharp(buf).extract(c.extract) : sharp(buf)).resize(w, h, { fit: 'cover', position: c.position }).webp({ quality }).toBuffer();
      if (out.length <= LIMIT * 0.9) break;
    }
    if (out.length > LIMIT) fail(`${name} is over 200 KB`);
    writeFileSync(join(OUT, name), out);
    files[`${w}x${h}`] = name;
    total += out.length;
  }
  records.push({
    id: c.id,
    source: c.source,
    source_size: `${meta.width}x${meta.height}`,
    alt: c.alt,
    ...(c.note ? { note: c.note } : {}),
    credit: c.credit || 'The owner\'s own picture, from the work\'s own public page or repository.',
    ...(c.credit ? { credit_line: c.credit, licence: c.licence, credit_source: c.credit_source } : {}),
    files,
  });
  console.log(`ok   ${c.id}: ${meta.width}x${meta.height} -> ${Object.values(files).map((f) => `${f} ${(statSync(join(OUT, f)).size / 1024).toFixed(0)} KB`).join(', ')}`);
}
writeFileSync(join(OUT, 'covers.json'), JSON.stringify({ note: 'Made by web/scripts/build-covers.mjs. Do not edit by hand.', covers: records }, null, 1) + '\n');
console.log(`ok   ${records.length} works, ${(total / 1024).toFixed(0)} KB of pictures in all`);
process.exit(0);
