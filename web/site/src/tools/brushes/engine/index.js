// The live brush of the brush search: a stamp engine that draws with a brush's own shape, grain and settings.
//
// The model, the placing of stamps, the curves and the random numbers are ported from the brush designer's engine in
// this repository (brushes/app/js/engine/, the same owner); each file says what changed. Painting, playing, erasing
// and free drawing are new. This is not Procreate's code, and a stroke here is a likeness, not a copy. What is only
// approximated: wet mix (a soft edge and a little pooling, no water), and the shapes and grains that ship inside
// Procreate, which are replaced by made ones (the manifest marks those brushes with "standin"). Blend modes, colour
// changes, smudging and line smoothing are not drawn.

export { hasBrush, loadBrush, loadManifest } from './load.js';
export { createSurface } from './surface.js';
export { scheduler } from './scheduler.js';
