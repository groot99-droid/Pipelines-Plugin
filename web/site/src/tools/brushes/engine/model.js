// Ported from brushes/app/js/engine/model.js in this repository (the same owner).
// Changed here: the settings that do not show in a brush's own picture are left out (the size and opacity sliders,
// max transfer, grain depth); the size of a grain follows a new rule, measured on the pictures (GRAIN_TILE_U); three
// numbers measured from the brush's own stroke picture are read (fitDiameter, fitAlpha, fitGrain); and the
// wet-mix settings give one "wet" amount.
//
// The brush settings the stroke engine reads, as plain numbers, with the neutral value for every key a brush
// does not hold. This is not Procreate's code: the rules below are inferred or guessed.

import { makeCurve } from './curves.js';

/** Units: U is the stroke picture's own unit. A picture is 1060 U wide, so a stamp D U wide is D/1060 of the canvas. */
export const CALIBRATION = {
  UNIT: 256,               // U for a size of 1.0 in a stamp picture
  STROKE_K: 90,            // stroke diameter = K * maxSize^EXP, used only when a brush has no measured diameter
  STROKE_EXP: 0.3,
  SPACING_K: 1.0,          // step = K * plotSpacing * diameter   (guess)
  FLOW_REF_STEP: 0.1,      // below this step, in diameters, the flow is spread so fine spacing does not fill up at once
  JITTER_K: 0.5,           // position jitter radius = plotJitter * K * diameter   (guess)
  TAPER_LEN_K: 12,         // taper length = fraction * min(length, K diameters)   (guess)
  FALLOFF_LEN: 40,         // falloff is complete after this many diameters   (guess)
  TILT_SIZE_K: 1.5,        // size gain per unit of tilt   (guess)
  GRAIN_TILE_U: 370,       // width of the whole grain image at textureScale 1, whatever its pixels   (measured on 12 pattern brushes, 357 to 394)
  MIN_STEP_U: 0.4,
};

/** Every setting the engine reads. The asset script writes only these, and only where they differ from the neutral value. */
export const NEUTRAL = {
  minSize: 0, maxSize: 1, previewSize: 0.3,
  plotSpacing: 0.1, plotJitter: 0, dynamicsFalloff: 0,
  taperStartLength: 0, taperEndLength: 0, taperSize: 0, taperOpacity: 0,
  shapeScatter: 0, shapeRotation: 0, shapeRandomise: false, shapeAzimuth: false,
  shapeAngle: 0, shapeRoundness: 1, shapeFlipXJitter: false, shapeFlipYJitter: false,
  textureMovement: 1, textureScale: 1, textureInverted: false,
  dynamicsSpeedSize: 0, dynamicsSpeedOpacity: 0, dynamicsJitterSize: 0, dynamicsJitterOpacity: 0,
  dynamicsPressureSize: 0, dynamicsPressureOpacity: 0, dynamicsTiltSize: 0, dynamicsTiltOpacity: 0,
  dynamicsPressureSizeCurve: null, dynamicsPressureOpacityCurve: null,
  dynamicsPressureBleed: 0, dynamicsGlazeFlow: 1, dynamicsGlazedFlow: 1,
  dynamicsRenderType: 0, dynamicsMix: 0, dynamicsWetAccumulation: 0,
  fitDiameter: 0, fitAlpha: 1, fitGrain: 1,
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function readModel(p = {}, stamp = false) {
  const num = (key, fallback = NEUTRAL[key]) => (typeof p[key] === 'number' && Number.isFinite(p[key]) ? p[key] : fallback);
  const flag = (key) => p[key] === true;
  // Wet mix is on when the render type says so (the rule of the brush catalogue). How wet comes from the mix
  // and accumulation settings. The engine only softens and pools with it: see soak() in stamps.js.
  const wet = num('dynamicsRenderType') === 3
    ? clamp(0.3 + 0.35 * num('dynamicsMix') + 0.35 * num('dynamicsWetAccumulation'), 0, 1) : 0;
  return {
    stamp,
    minSize: num('minSize'), maxSize: num('maxSize'), previewSize: num('previewSize'),
    spacing: num('plotSpacing'), jitter: num('plotJitter'), falloff: num('dynamicsFalloff'),
    // A brush can hold one taper for the pen and one for the finger. The asset script puts here the one its picture shows.
    taper: { start: num('taperStartLength'), end: num('taperEndLength'), size: num('taperSize'), opacity: num('taperOpacity') },
    scatter: num('shapeScatter'), rotation: num('shapeRotation'), randomise: flag('shapeRandomise'), azimuth: flag('shapeAzimuth'),
    shapeAngle: num('shapeAngle'), roundness: clamp(num('shapeRoundness'), 0.05, 1),
    flipX: flag('shapeFlipXJitter'), flipY: flag('shapeFlipYJitter'),
    grain: {
      movement: clamp(num('textureMovement'), 0, 1),
      tile: CALIBRATION.GRAIN_TILE_U * Math.max(0.02, num('textureScale')) * num('fitGrain'),
      inverted: flag('textureInverted'),
    },
    speedSize: num('dynamicsSpeedSize'), speedOpacity: num('dynamicsSpeedOpacity'),
    jitterSize: num('dynamicsJitterSize'), jitterOpacity: num('dynamicsJitterOpacity'),
    pressureSize: num('dynamicsPressureSize'), pressureOpacity: num('dynamicsPressureOpacity'),
    sizeCurve: makeCurve(p.dynamicsPressureSizeCurve), opacityCurve: makeCurve(p.dynamicsPressureOpacityCurve),
    bleed: clamp(num('dynamicsPressureBleed'), 0, 1),
    tiltSize: num('dynamicsTiltSize'), tiltOpacity: num('dynamicsTiltOpacity'),
    flow: clamp(num('dynamicsGlazedFlow', num('dynamicsGlazeFlow')), 0, 1),
    wet, fitDiameter: num('fitDiameter'), fitAlpha: num('fitAlpha'),
  };
}

/**
 * How dry a stamp is, in DRY_STEPS steps: a brush with pressure bleed runs dry where the hand is light, and only the
 * strongest parts of its shape still mark. An approximation (a threshold on the shape), read off the pictures.
 */
export const DRY_STEPS = 4;
export const dryOf = (model, p) => (model.bleed > 0 ? Math.round(DRY_STEPS * model.bleed * (1 - clamp(p, 0, 1))) : 0);
/** The coverage (0 to 255) of a shape at a dryness. */
export const dried = (v, dry) => { const at = 200 * dry / DRY_STEPS; return v <= at ? 0 : Math.min(255, (v - at) * 255 / (255 - at)); };

/** The stamp diameter at full pressure, in U: measured from the brush's own picture where there is one. */
export function baseDiameter(model) {
  if (model.fitDiameter > 0) return model.fitDiameter;
  if (model.stamp) return CALIBRATION.UNIT * Math.max(0, model.minSize + (model.maxSize - model.minSize) * model.previewSize);
  return CALIBRATION.STROKE_K * Math.pow(Math.max(1e-4, model.maxSize), CALIBRATION.STROKE_EXP);
}
