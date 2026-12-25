// The only script of the logo that a page loads with itself. It waits for the right moment, then fetches the
// controller, which fetches the driver and the other pictures. When a logo starts:
//   data-start="near"   as soon as it is near the window
//   data-start="idle"   after the page has loaded and the browser has nothing to do
// and in both cases not while it is told to rest (signals.js).
import { rests, watch } from './signals.js';

const motion = matchMedia('(prefers-reduced-motion: reduce)');

const idle = () => new Promise((done) => {
  const soon = () => ('requestIdleCallback' in window ? requestIdleCallback(done, { timeout: 4000 }) : setTimeout(done, 400));
  if (document.readyState === 'complete') soon();
  else addEventListener('load', soon, { once: true });
});

// With reduced motion a logo without a "Next" button never changes, so there is nothing to fetch.
const wanted = (root) => !rests(root) && !(motion.matches && !root.querySelector('[data-next]'));

const until = (root) => new Promise((done) => {
  const look = () => {
    if (!wanted(root)) return;
    leave();
    motion.removeEventListener('change', look);
    done();
  };
  const leave = watch(root, look);
  motion.addEventListener('change', look);
  look();
});

/** Starts one logo when it may. For a logo put into the page later, too. */
export async function boot(root) {
  if (root.dataset.start === 'idle') await idle();
  await until(root);
  (await import('./controller.js')).mount(root);
}

// Without the controller (the line is down, say) the still picture stays.
for (const root of document.querySelectorAll('[data-morph-logo]')) boot(root).catch(() => {});
