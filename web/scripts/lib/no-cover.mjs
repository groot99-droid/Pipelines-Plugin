// The site shows a loading screen on the first page of a visit, and to a script every new browser context is a new
// visit. A script that takes pictures or presses keys calls this first, and its pages then open as later ones do.
import { SEEN } from '../../site/src/components/brand/loading/times.js';

/** @param {import('playwright').BrowserContext | import('playwright').Page} context */
export const noCover = (context) => context.addInitScript((key) => {
  try { sessionStorage.setItem(key, 'yes'); } catch { /* about:blank and the like store nothing */ }
}, SEEN);
