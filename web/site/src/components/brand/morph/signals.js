// The signals that make a logo hold still and give its WebGL context back. They are attributes, so they can be
// set before any script of the logo has loaded, and nothing is missed. No imports in here: it is in every page.
//
//   <figure data-morph-logo data-run="no">   this one logo rests. "yes", or no attribute: it runs.
//   <html data-quiet="set">                  something on the page needs the graphics card to itself. Every logo
//                                            made with "yields" rests until the attribute is gone.
const page = document.documentElement;
const claims = [];

/** Keeps the yielding logos still. Returns the function that lets them go on; calling that twice does no harm. */
export function quiet(why) {
  const claim = { why };
  claims.push(claim);
  tell(why);
  return () => {
    const i = claims.indexOf(claim);
    if (i < 0) return;
    claims.splice(i, 1);
    tell(why);
  };
}

// Only the one word changes: another may have been put there by hand.
function tell(why) {
  const words = new Set((page.dataset.quiet || '').split(' ').filter(Boolean));
  if (claims.some((c) => c.why === why)) words.add(why);
  else words.delete(why);
  if (words.size) page.dataset.quiet = [...words].join(' ');
  else delete page.dataset.quiet;
}

/** Is this logo told to rest? */
export const rests = (root) => root.dataset.run === 'no' || ('yields' in root.dataset && !!page.dataset.quiet);

/** Calls back whenever that may have changed. Returns the function that stops watching. */
export function watch(root, changed) {
  const seer = new MutationObserver(changed);
  seer.observe(root, { attributeFilter: ['data-run'] });
  if ('yields' in root.dataset) seer.observe(page, { attributeFilter: ['data-quiet'] });
  return () => seer.disconnect();
}
