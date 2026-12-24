// The one door between the brush page and the brush engine. Page code reaches the engine through here and nowhere
// else (web/scripts/tests/brush-page.test.mjs checks that; the engine's own lab page is the one exception).
//
// The engine and its list of brushes are fetched on the first call, not with the page: the search works without them.
import manifestUrl from '../../data/tools/brushes/engine.json?url';

let opening = null;

/** Gives { has(id), brush(id, mediaBase), createSurface, scheduler }. After a failure the next call tries again. */
export function openEngine() {
  if (!opening) {
    opening = import('./engine/index.js').then(async (engine) => {
      const manifest = await engine.loadManifest(manifestUrl);
      return {
        has: (id) => engine.hasBrush(manifest, id),
        /** The engine hands over a failed brush with its error on it. The page wants to be told at once. */
        async brush(id, mediaBase) {
          const brush = await engine.loadBrush(manifest, id, mediaBase);
          if (brush.error) throw brush.error;
          return brush;
        },
        createSurface: engine.createSurface,
        scheduler: engine.scheduler,
      };
    });
    opening.catch(() => { opening = null; });
  }
  return opening;
}
