// Contact sheets of every cover the site would show, for a person to look at before publishing.
//
//   node web/scripts/make-contact-sheets.mjs --out <folder> [--media <folder>]
//
// Reads web/site/src/data/scenes.json and film-sets.json, and the 480 px files under <media>.
// Writes one JPG per project (and per sheet of 60) into <folder>, which should be outside git.
// A text check cannot see a picture: this is how the covers get looked at.
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { PROJECT_CODES, PROJECTS, args, mediaDir, readJson, fail, exists } from './lib/common.mjs';
import { FILES } from './lib/scenes.mjs';

const a = args();
if (!a.out || a.out === true) fail('usage: node web/scripts/make-contact-sheets.mjs --out <folder>');
const media = mediaDir(a);
mkdirSync(a.out, { recursive: true });

const COLS = 5, W = 384, H = 216, LABEL = 40, PAD = 8, HEAD = 56, PER = 60;
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '...' : s);

async function sheet(file, heading, cells) {
  const rows = Math.ceil(cells.length / COLS);
  const width = PAD + COLS * (W + PAD);
  const height = HEAD + rows * (H + LABEL + PAD) + PAD;
  const layers = [];
  let text = `<text x="${PAD}" y="36" font-family="Arial, sans-serif" font-size="26" font-weight="700" fill="#f2f0ea">${esc(heading)}</text>`;
  for (let i = 0; i < cells.length; i++) {
    const x = PAD + (i % COLS) * (W + PAD);
    const y = HEAD + Math.floor(i / COLS) * (H + LABEL + PAD);
    const c = cells[i];
    if (c.file && existsSync(c.file)) {
      layers.push({ input: await sharp(c.file).resize(W, H, { fit: 'cover' }).toBuffer(), left: x, top: y });
    } else text += `<rect x="${x}" y="${y}" width="${W}" height="${H}" fill="#2a2a2a"/><text x="${x + 12}" y="${y + 30}" font-family="Arial, sans-serif" font-size="14" fill="#c9c4b8">no file</text>`;
    text += `<text x="${x}" y="${y + H + 16}" font-family="Consolas, monospace" font-size="13" font-weight="700" fill="#ffd166">${esc(c.tag)}</text>`;
    text += `<text x="${x}" y="${y + H + 33}" font-family="Arial, sans-serif" font-size="12" fill="#dcd8cf">${esc(clip(c.title, 58))}</text>`;
  }
  layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text}</svg>`), left: 0, top: 0 });
  await sharp({ create: { width, height, channels: 3, background: '#141414' } }).composite(layers).jpeg({ quality: 82 }).toFile(file);
  console.log(`  ${file.split(/[\\/]/).pop()}: ${cells.length} covers`);
}

const fileOf = (st) => (st?.sizes?.length ? join(media, ...`${st.media}-${st.sizes[0].w}.webp`.split('/')) : null);
let n = 1;
const num = () => String(n++).padStart(2, '0');

if (!exists(FILES.scenes)) fail('STOPPED: no scenes.json. Run build-scenes.mjs first.');
const scenes = readJson(FILES.scenes).scenes;
for (const code of PROJECT_CODES) {
  const mine = scenes.filter((s) => s.project === code && s.cover);
  for (let i = 0; i < mine.length; i += PER) {
    const part = mine.slice(i, i + PER);
    const page = mine.length > PER ? `, sheet ${i / PER + 1} of ${Math.ceil(mine.length / PER)}` : '';
    await sheet(join(a.out, `${num()}-covers-${code}${mine.length > PER ? '-' + (i / PER + 1) : ''}.jpg`),
      `${PROJECTS[code].name}: ${mine.length} covers of scenes in production or ready${page}`,
      part.map((s) => ({ file: fileOf(s.cover), tag: `${s.number}  ${s.state === 'ready' ? 'READY' : 'in production'}  ${s.cover.label}`, title: s.title })));
  }
}
if (exists(FILES.filmSets)) {
  const sets = readJson(FILES.filmSets).sets;
  await sheet(join(a.out, `${num()}-film-sets-first-still.jpg`), `Film sets: the first still of each of the ${sets.length}`,
    sets.map((s) => ({ file: fileOf(s.images[0]), tag: `${s.slug}${s.share_alike ? '  share-alike' : ''}`, title: `${s.name} (${s.images.length} stills)` })));
  for (const s of sets) {
    await sheet(join(a.out, `${num()}-set-${s.slug}.jpg`), `${s.name}: ${s.images.length} stills`,
      s.images.map((im) => ({ file: fileOf(im), tag: im.name, title: im.label })));
  }
}
