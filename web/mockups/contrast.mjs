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
  ['bone', 'set', 4.5, 'body text on the dark stage'],
  ['bone-2', 'set', 4.5, 'secondary text on the dark stage'],
  ['bone', 'set-2', 4.5, 'text on a raised dark cell'],
  ['bone-2', 'set-2', 4.5, 'secondary text on a raised dark cell'],
  ['hair', 'paper', 1.4, 'hairline on paper (decoration, no minimum in WCAG)'],
  ['ink', 'paper', 3, 'focus ring on paper'],
  ['bone', 'set', 3, 'focus ring on the stage'],
];
for (const p of projects) {
  pairs.push([`ink`, `sig-${p}`, 4.5, `ink text on the ${p} tape`]);
  pairs.push([`sig-${p}-ink`, 'paper', 4.5, `${p} text colour on paper`]);
  pairs.push([`sig-${p}-ink`, 'paper-2', 4.5, `${p} text colour on a shaded cell`]);
  pairs.push([`sig-${p}`, 'set', 4.5, `${p} tape colour as text on the stage`]);
}
// Text that sits on a picture has a dark box behind it that lets a little of the
// picture through. The worst case is a white picture: mix the box with white.
const mix = (hex, share) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * share + 255 * (1 - share)).toString(16).padStart(2, '0')).join('');
tok['slate-over-white'] = mix(tok['set'], 0.86);
tok['subtitle-over-white'] = mix(tok['set'], 0.9);
pairs.push(['bone', 'slate-over-white', 4.5, 'slate text over the brightest possible picture']);
pairs.push(['bone-2', 'slate-over-white', 4.5, 'slate labels over the brightest possible picture']);
pairs.push(['bone', 'subtitle-over-white', 4.5, 'subtitle over the brightest possible picture']);
for (const p of projects) pairs.push([`sig-${p}`, 'set-2', 4.5, `${p} link colour on a raised dark row`]);
pairs.push(['set', 'bone', 4.5, 'dark text on a light button on the stage']);
pairs.push(['set', 'sig-lot', 4.5, 'dark text on the yellow hover of that button']);

let bad = 0;
for (const [fg, bg, min, use] of pairs) {
  if (!tok[fg] || !tok[bg]) { console.log(`MISSING ${fg} or ${bg}`); bad++; continue; }
  const r = ratio(tok[fg], tok[bg]);
  const ok = r >= min;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.toFixed(2).padStart(5)}:1  (min ${min})  ${fg} ${tok[fg]} on ${bg} ${tok[bg]}  ${use}`);
}
process.exit(bad ? 1 : 0);
