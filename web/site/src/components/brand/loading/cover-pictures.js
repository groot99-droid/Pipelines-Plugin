// The two pictures the cover begins with, for the hint in the head. They have to be asked for in the same words as in
// the picture itself (LoadingMark.astro), or the browser fetches two files.
import { LOGOS, NAME, pictures } from '../morph/logos.js';

/** How wide the mark is on the cover: 520 px at most, about three quarters of a phone, and never taller than the window. */
export const COVER_WIDTH = 'min(520px, 76vw, 120vh)';

/** Two device pixels to a CSS pixel are enough for something that melts and is gone in two seconds. Said in "sizes", a
    screen with three asks for a third less, and a phone gets the 600 file (50 KB) instead of the 1200 one (120 KB). */
export const DENSITY = 2;
export const sizesFor = (width) => `(min-resolution: 2.5dppx) calc(${width} * 0.66), ${width}`;
export const COVER_SIZES = sizesFor(COVER_WIDTH);
export const coverPictures = [LOGOS[1], NAME].map((of) => ({ srcset: pictures(of).srcset }));
