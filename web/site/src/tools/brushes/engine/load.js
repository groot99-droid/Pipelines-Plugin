// The manifest and the images of a brush. Needs a page.

import { readModel } from './model.js';
import { extentOf, grainSprites, greyOf, shapeSprites } from './sprites.js';

const KEEP = 60;                                 // brushes held ready; older ones are let go
const manifests = new Map();
const brushes = new Map();
const grains = new Map();

function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
  return value;
}

/** Fetch the manifest once. It rejects when the file cannot be had, and the next call tries again. */
export function loadManifest(url) {
  const key = String(url);
  if (!manifests.has(key)) {
    const wait = fetch(key).then((r) => { if (!r.ok) throw new Error(`the brush list answered ${r.status}`); return r.json(); });
    manifests.set(key, wait);
    wait.catch(() => manifests.delete(key));
  }
  return manifests.get(key);
}

export const hasBrush = (manifest, id) => !!(manifest && manifest.brushes && Object.hasOwn(manifest.brushes, id));

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('an image of the brush did not load'));
    image.src = src;
  });
}

function loadGrain(src, inverted) {
  const key = `${src}|${inverted}`;
  if (!grains.has(key)) {
    const wait = loadImage(src).then((image) => grainSprites(greyOf(image), inverted));
    remember(grains, key, wait, 30);
    wait.catch(() => grains.delete(key));
  }
  return grains.get(key);
}

async function make(manifest, id, base) {
  if (!hasBrush(manifest, id)) throw new Error('this brush has no live version');
  const entry = manifest.brushes[id];
  const folder = `${String(base || '').replace(/\/+$/, '')}/${manifest.folder}/`;
  const model = readModel(entry.params, entry.stamp);
  const [shape, grain] = await Promise.all([
    loadImage(folder + entry.shape).then(greyOf),
    entry.grain ? loadGrain(folder + entry.grain, model.grain.inverted) : null,
  ]);
  let sprites = null;
  return {
    id, model, grain, extent: extentOf(shape), standin: entry.standin || [], error: null,
    sprites: () => (sprites ||= shapeSprites(shape, model.wet)),
  };
}

/**
 * Fetch and decode one brush. It never rejects: when something is missing it gives a brush whose `error` says what,
 * and a surface given that brush says 'error' and stays blank. A failed brush is not remembered.
 */
export function loadBrush(manifest, id, mediaBase) {
  const key = `${mediaBase}|${id}`;
  if (brushes.has(key)) return remember(brushes, key, brushes.get(key), KEEP);
  const wait = make(manifest, id, mediaBase).catch((error) => { brushes.delete(key); return { id, error }; });
  return remember(brushes, key, wait, KEEP);
}
