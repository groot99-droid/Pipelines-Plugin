// Print preflight: a line-for-line port of check(spec) in the graphic-design tool's
// catalog/scripts/preflight.py. It checks a description of a layout against print rules
// and never opens the artwork itself. Plain JavaScript with no imports, so the page and
// the tests (web/scripts/tests/preflight.test.mjs) run the same file.
//
// Every key is optional; a missing key is reported as "not checked", never as a pass.

export const MM_PER_INCH = 25.4;
export const RULES = {
  print: { min_ppi_error: 150, min_ppi_warn: 250, bleed_mm: 3.0, safe_mm: 3.0 },
  'large-format': { min_ppi_error: 72, min_ppi_warn: 100, bleed_mm: 3.0, safe_mm: 10.0 },
};
export const INK_LIMIT = 300;
export const MIN_TEXT_PT = 6;
export const MIN_STROKE_PT = 0.25;

// The Python original writes its rule values 3.0 and 10.0 as floats, so they print with
// a decimal ("3.0 mm"). These two helpers keep the messages the same, character for character.
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
/** A float as Python's str() prints it: whole numbers keep ".0". */
function pyFloat(n) {
  return Number.isInteger(n) ? n.toFixed(1) : String(n);
}
/** A number as Python's ":.0f" prints it: an exact half goes to the even neighbour. */
function pyRound0(n) {
  const floor = Math.floor(n);
  const diff = n - floor;
  let r;
  if (diff < 0.5) r = floor;
  else if (diff > 0.5) r = floor + 1;
  else r = floor % 2 === 0 ? floor : floor + 1;
  return String(r === 0 ? 0 : r);
}
/** Python's dict.get(key, fallback): only a missing key gives the fallback. */
function get(obj, key, fallback = null) {
  return obj !== null && typeof obj === 'object' && has(obj, key) ? obj[key] : fallback;
}
/** Python's "not value": empty text, zero, an empty list and an empty object are all false. */
function falsy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}
/** Python compares numbers only; anything else raises there, so it raises here. */
function num(value, key) {
  if (typeof value !== 'number' || Number.isNaN(value)) throw new TypeError(`${key} must be a number`);
  return value;
}

export function finding(level, code, message) {
  return { level, code, message };
}

export function check(spec) {
  const findings = [];
  const target = get(spec, 'target', 'print');
  if (!has(RULES, target)) {
    throw new RangeError(`target must be one of ['large-format', 'print']`);
  }
  const rule = RULES[target];

  if (has(spec, 'bleed_mm')) {
    if (num(spec.bleed_mm, 'bleed_mm') < rule.bleed_mm) {
      findings.push(finding('error', 'bleed', `bleed is ${spec.bleed_mm} mm; at least ${pyFloat(rule.bleed_mm)} mm is needed`));
    }
  } else {
    findings.push(finding('info', 'bleed', 'bleed not checked: bleed_mm missing'));
  }

  if (has(spec, 'safe_mm')) {
    if (num(spec.safe_mm, 'safe_mm') < rule.safe_mm) {
      findings.push(finding('warn', 'safe-zone', `live content sits ${spec.safe_mm} mm from the trim; keep it at least ${pyFloat(rule.safe_mm)} mm in`));
    }
  } else {
    findings.push(finding('info', 'safe-zone', 'safe zone not checked: safe_mm missing'));
  }

  const mode = get(spec, 'colour_mode');
  if (mode === null) {
    findings.push(finding('info', 'colour-mode', 'colour mode not checked: colour_mode missing'));
  } else if (String(mode).toUpperCase() === 'RGB') {
    findings.push(finding('warn', 'colour-mode', "artwork is RGB; convert to the printer's CMYK profile and proof the result"));
  }

  if (has(spec, 'total_ink_pct') && num(spec.total_ink_pct, 'total_ink_pct') > INK_LIMIT) {
    findings.push(finding('warn', 'ink-limit', `total ink ${spec.total_ink_pct}% is over ${INK_LIMIT}%; check the printer's limit`));
  } else if (!has(spec, 'total_ink_pct')) {
    findings.push(finding('info', 'ink-limit', 'ink limit not checked: total_ink_pct missing'));
  }

  if (has(spec, 'min_text_pt') && num(spec.min_text_pt, 'min_text_pt') < MIN_TEXT_PT) {
    findings.push(finding('warn', 'text-size', `smallest text is ${spec.min_text_pt} pt; under ${MIN_TEXT_PT} pt may not read`));
  }
  if (has(spec, 'min_stroke_pt') && num(spec.min_stroke_pt, 'min_stroke_pt') < MIN_STROKE_PT) {
    findings.push(finding('error', 'hairline', `thinnest stroke is ${spec.min_stroke_pt} pt; under ${MIN_STROKE_PT} pt may not print`));
  }

  const fonts = get(spec, 'fonts');
  if (fonts === null) {
    findings.push(finding('info', 'fonts', 'fonts not checked: fonts missing'));
  } else {
    for (const font of fonts) {
      if (falsy(get(font, 'embedded'))) {
        findings.push(finding('error', 'fonts', `font ${get(font, 'name', '?')} is not embedded or outlined`));
      }
    }
  }

  const images = get(spec, 'images');
  if (images === null) {
    findings.push(finding('info', 'images', 'images not checked: images missing'));
  } else {
    for (const image of images) {
      let ppi;
      try {
        // Python unpacks two pairs here; a missing key, a wrong length, a value that is
        // not a number or a zero size all land in the same warning.
        if (!has(image, 'px') || !has(image, 'placed_mm')) throw new Error('KeyError');
        const px = image.px;
        const mm = image.placed_mm;
        if (!Array.isArray(px) || !Array.isArray(mm)) throw new Error('TypeError');
        if (px.length !== 2 || mm.length !== 2) throw new Error('ValueError');
        const [pxW, pxH] = px;
        const [mmW, mmH] = mm;
        if (![pxW, pxH, mmW, mmH].every((v) => typeof v === 'number' && !Number.isNaN(v))) throw new Error('TypeError');
        if (mmW === 0 || mmH === 0) throw new Error('ZeroDivisionError');
        if (mmW / MM_PER_INCH === 0 || mmH / MM_PER_INCH === 0) throw new Error('ZeroDivisionError');
        ppi = Math.min(pxW / (mmW / MM_PER_INCH), pxH / (mmH / MM_PER_INCH));
      } catch {
        findings.push(finding('warn', 'images', `image ${get(image, 'name', '?')}: needs px and placed_mm`));
        continue;
      }
      const name = get(image, 'name', '?');
      if (ppi < rule.min_ppi_error) {
        findings.push(finding('error', 'image-resolution', `${name} is ${pyRound0(ppi)} ppi at its placed size; under ${rule.min_ppi_error} ppi will look soft`));
      } else if (ppi < rule.min_ppi_warn) {
        findings.push(finding('warn', 'image-resolution', `${name} is ${pyRound0(ppi)} ppi at its placed size; ${rule.min_ppi_warn}+ is safer`));
      }
    }
  }

  const standard = get(spec, 'pdf_standard');
  if (standard !== null && !String(standard).toUpperCase().replaceAll(' ', '').startsWith('PDF/X')) {
    findings.push(finding('warn', 'pdf-standard', `${standard} is not a PDF/X standard; ask the printer what they accept`));
  }
  return findings;
}

/** Resolution of one image at its placed size, as check() works it out. */
export function ppiAt(px, placedMm) {
  return Math.min(px[0] / (placedMm[0] / MM_PER_INCH), px[1] / (placedMm[1] / MM_PER_INCH));
}
