// Turns the form's values into the layout description check() reads, and its findings
// into the rows of the result sheet. Pure functions: no page, no network.
import { check, ppiAt } from './check.js';

// The fix for each finding. The first five are the wording of the tool's own
// print-preflight skill; the rest repeat the advice in the finding itself.
export const FIXES = {
  bleed: 'Extend background and images to the bleed edge.',
  'safe-zone': 'Pull live text inward.',
  'image-resolution': 'Replace the image or place it smaller. Upscaling adds no detail.',
  'colour-mode': "Convert to the printer's profile and proof the colours that shifted.",
  fonts: 'Embed or outline them.',
  'ink-limit': "Check the printer's limit and lighten the heaviest mix.",
  'text-size': 'Set the text at 6 pt or larger.',
  hairline: 'Thicken the stroke to 0.25 pt or more.',
  'pdf-standard': 'Ask the printer what they accept.',
  images: 'Give the pixel size and the placed size in millimetres.',
};
const NOT_CHECKED_FIX = 'Fill in the value to run this check.';

export const CHECKS = [
  { code: 'bleed', name: 'Bleed', key: 'bleed_mm' },
  { code: 'safe-zone', name: 'Safe margin', key: 'safe_mm' },
  { code: 'colour-mode', name: 'Colour mode', key: 'colour_mode' },
  { code: 'ink-limit', name: 'Total ink', key: 'total_ink_pct' },
  { code: 'text-size', name: 'Smallest text', key: 'min_text_pt' },
  { code: 'hairline', name: 'Thinnest stroke', key: 'min_stroke_pt' },
  { code: 'fonts', name: 'Fonts', key: 'fonts' },
  { code: 'images', name: 'Images', key: 'images' },
  { code: 'pdf-standard', name: 'PDF standard', key: 'pdf_standard' },
];

/** A typed number, or null when the field is empty or not a number. */
export function toNumber(text) {
  const t = String(text ?? '').trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * The layout description. A value left empty leaves its key out, so the check reports
 * it as not checked.
 *   values: { target, trimW, trimH, bleed, safe, colour, ink, text, stroke,
 *             fonts: '' | 'all' | 'some', fontNames, pdf: '' | 'pdfx' | 'other',
 *             images: [{ name, pxW, pxH, mmW, mmH }] }
 */
export function buildSpec(values) {
  const spec = { target: values.target === 'large-format' ? 'large-format' : 'print' };
  const trimW = toNumber(values.trimW);
  const trimH = toNumber(values.trimH);
  if (trimW !== null && trimH !== null) spec.trim_mm = [trimW, trimH];
  const put = (key, text) => { const n = toNumber(text); if (n !== null) spec[key] = n; };
  put('bleed_mm', values.bleed);
  put('safe_mm', values.safe);
  if (values.colour === 'CMYK' || values.colour === 'RGB') spec.colour_mode = values.colour;
  put('total_ink_pct', values.ink);
  put('min_text_pt', values.text);
  put('min_stroke_pt', values.stroke);
  if (values.fonts === 'all') spec.fonts = [{ name: 'All fonts', embedded: true }];
  if (values.fonts === 'some') {
    const names = String(values.fontNames ?? '').split(',').map((n) => n.trim()).filter(Boolean);
    spec.fonts = (names.length ? names : ['(no name given)']).map((name) => ({ name, embedded: false }));
  }
  if (values.pdf === 'pdfx') spec.pdf_standard = 'PDF/X';
  if (values.pdf === 'other') spec.pdf_standard = 'Plain PDF';
  const images = (values.images ?? []).filter((im) => [im.name, im.pxW, im.pxH, im.mmW, im.mmH].some((v) => String(v ?? '').trim() !== ''));
  if (images.length) {
    spec.images = images.map((im, i) => {
      const out = { name: String(im.name ?? '').trim() || `Image ${i + 1}` };
      const px = [toNumber(im.pxW), toNumber(im.pxH)];
      const mm = [toNumber(im.mmW), toNumber(im.mmH)];
      if (px[0] !== null && px[1] !== null) out.px = px;
      if (mm[0] !== null && mm[1] !== null) out.placed_mm = mm;
      return out;
    });
  }
  return spec;
}

const ORDER = { error: 0, warn: 1, info: 2, clear: 3 };
const sentence = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) + (/[.?]$/.test(s) ? '' : '.') : s);

/**
 * The result sheet: one row per finding, and one row for every check that found nothing
 * or did not run. Errors first, then warnings, then what was not checked.
 * Returns { rows: [{ level, check, finding, fix }], errors, warnings, notChecked: [names], ran }.
 */
export function report(spec) {
  const findings = check(spec);
  const rows = [];
  for (const c of CHECKS) {
    const own = findings.filter((f) => f.code === c.code || (c.code === 'images' && f.code === 'image-resolution'));
    const given = Object.prototype.hasOwnProperty.call(spec, c.key);
    if (!given) {
      rows.push({ level: 'info', check: c.name, finding: 'Not checked. No value was given.', fix: NOT_CHECKED_FIX });
      continue;
    }
    if (c.code === 'images') {
      // Each image is checked by itself, so every row is tied to its own image.
      for (const im of spec.images) {
        const mine = check({ target: spec.target, images: [im] }).filter((f) => f.code === 'images' || f.code === 'image-resolution');
        // A file name keeps its own capitals.
        for (const f of mine) rows.push({ level: f.level, check: c.name, finding: f.code === 'images' ? sentence(f.message) : `${f.message}.`, fix: FIXES[f.code] });
        if (mine.length === 0) {
          const ppi = Math.round(ppiAt(im.px, im.placed_mm));
          rows.push({ level: 'clear', check: c.name, finding: `${im.name} is ${ppi} ppi at its placed size. No fault found.`, fix: '' });
        }
      }
      continue;
    }
    if (own.length === 0) {
      rows.push({ level: 'clear', check: c.name, finding: 'No fault found in this check.', fix: '' });
      continue;
    }
    for (const f of own) rows.push({ level: f.level, check: c.name, finding: sentence(f.message), fix: FIXES[f.code] ?? '' });
  }
  rows.sort((a, b) => ORDER[a.level] - ORDER[b.level]);
  const errors = rows.filter((r) => r.level === 'error').length;
  const warnings = rows.filter((r) => r.level === 'warn').length;
  const notChecked = rows.filter((r) => r.level === 'info').map((r) => r.check);
  return { rows, errors, warnings, notChecked, ran: CHECKS.length - notChecked.length };
}

/** The line above the sheet. It never calls a layout ready for print. */
export function verdict(result) {
  const { errors, warnings, notChecked, ran } = result;
  if (ran === 0) return { head: 'Nothing checked', text: 'No value was given, so no check ran. Fill in what you know.' };
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const head = errors ? plural(errors, 'error') : 'No errors in the checks that ran';
  const parts = [];
  if (errors && warnings) parts.push(`${plural(warnings, 'warning')}.`);
  if (!errors && warnings) parts.push(`${plural(warnings, 'warning')} to look at.`);
  parts.push(notChecked.length ? `${plural(notChecked.length, 'check')} did not run: ${notChecked.join(', ')}.` : 'Every check ran.');
  parts.push('This tests what you typed, not the file. Ask the printer for a proof.');
  return { head, text: parts.join(' ') };
}

export const LEVEL_WORDS = { error: 'Error', warn: 'Warning', info: 'Not checked', clear: 'No fault' };
