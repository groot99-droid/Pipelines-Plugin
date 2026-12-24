// Prints WCAG contrast ratios for the token pairs the site uses.
//   node web/mockups/contrast.mjs            (reads web/site/src/styles/tokens.css)
// Exit 1 when a pair that carries text is under 4.5:1 (3:1 for large type and marks).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'site', 'src', 'styles', 'tokens.css'), 'utf8');
const tok = {};
for (const m of css.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)) tok[m[1]] = m[2];

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const projects = ['scenes', 'esc', 'lot', 'wdi', 'intern', 'tools'];
// [text colour, background, minimum, what it is used for]
const pairs = [
  ['ink', 'paper', 4.5, 'body text on paper'],
  ['ink-2', 'paper', 4.5, 'secondary text on paper'],
  ['ink', 'paper-2', 4.5, 'text on a shaded cell'],
  ['ink-2', 'paper-2', 4.5, 'secondary text on a shaded cell'],
  ['ink', 'paper-3', 4.5, 'text on the ground behind a picture'],
  ['ink-2', 'paper-3', 4.5, 'secondary text on the ground behind a picture'],
  ['paper', 'ink', 4.5, 'paper text on an inked button, chip or stamp'],
  ['ink', 'hair', 4.5, 'ink text on plain paper tape (Work, and pages with no colour)'],
  ['hair', 'paper', 1.4, 'hairline on paper (decoration, no minimum in WCAG)'],
  ['ink', 'paper', 3, 'focus ring on paper'],
  ['ink', 'paper-2', 3, 'focus ring on a shaded panel'],
  ['paper', 'ink', 3, 'the two rings of a control on a picture, against each other'],
  ['paper', 'ink', 3, 'focus ring on an inked button (hover and focus together)'],
  ['sig-tools', 'ink', 3, 'focus ring on a chosen, inked cell of the catalogue search'],
  ['ink', 'paper', 3, 'the line over the tape of the current page in the header'],
  ['ink-2', 'paper-2', 3, 'dashed edge of a disabled button'],
  ['sig-scenes-ink', 'paper-2', 3, 'ring round the model a link went to, and round a picked frame'],
];
for (const p of projects) {
  pairs.push([`ink`, `sig-${p}`, 4.5, `ink text on the ${p} tape`]);
  pairs.push([`sig-${p}-ink`, 'paper', 4.5, `${p} text colour on paper`]);
  pairs.push([`sig-${p}-ink`, 'paper-2', 4.5, `${p} text colour on a shaded cell`]);
}
// Two kinds of pair are left out because the site must not use them. web/scripts/tests/paper-look.test.mjs has a test for each:
//   a tape colour as a word, ring or edge on paper (1.3:1 to 2.6:1);
//   secondary ink on a tape (3.0:1 to 5.9:1). That test knows the grounds by name, so a new one has to be looked at.
// Text that sits on a picture lies on an opaque strip of paper, so its pairs are the ones on paper above.
// The grain darkens the paper a little. Its worst case is a grain that is ink at full strength of its alpha (.13).
const alpha = Number((css.match(/0 0 0 (\.\d+) 0'\/%3E%3C\/filter/) || [])[1]);
if (!alpha) { console.log('MISSING the strength of the grain in --grain'); process.exit(1); }
const mix = (hex, over, share) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - share) + parseInt(over.slice(i, i + 2), 16) * share).toString(16).padStart(2, '0')).join('');
for (const g of ['paper', 'paper-2', 'paper-3']) {
  tok[`${g}-grain`] = mix(tok[g], tok.ink, alpha);
  pairs.push(['ink', `${g}-grain`, 4.5, `text on the darkest grain of ${g}`]);
  pairs.push(['ink-2', `${g}-grain`, 4.5, `secondary text on the darkest grain of ${g}`]);
}

// A coloured letter lies over many grains, so its ground is the paper as it looks on average: measured in a picture of
// the site, the grain takes 4.5% of the way to ink where its alpha is .13, so about 35% of its alpha.
for (const g of ['paper', 'paper-2']) {
  tok[`${g}-average`] = mix(tok[g], tok.ink, alpha * 0.35);
  for (const p of projects) pairs.push([`sig-${p}-ink`, `${g}-average`, 4.5, `${p} text colour on ${g} with its grain`]);
}

let bad = 0;
for (const [fg, bg, min, use] of pairs) {
  if (!tok[fg] || !tok[bg]) { console.log(`MISSING ${fg} or ${bg}`); bad++; continue; }
  const r = ratio(tok[fg], tok[bg]);
  const ok = r >= min;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.toFixed(2).padStart(5)}:1  (min ${min})  ${fg} ${tok[fg]} on ${bg} ${tok[bg]}  ${use}`);
}
process.exit(bad ? 1 : 0);
