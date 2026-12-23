// The six logo pictures, by number: LOGOS[1] to LOGOS[5], and LOGOS[7]. The number is the one in the file name.
// (Number 6 was taken out, and the others kept theirs.) Each has its key (the file name without the size) and the
// address of its file in every size: LOGOS[1][300]. Drivers do not need this file.
import layout from '../../../assets/brand/logos/layout.json';

/** The widths the pictures come in, the smallest first. */
export const SIZES = layout.sizes;
/** The smallest file that is sharp at so many device pixels, or else the largest there is. */
export const fit = (pixels) => SIZES.find((size) => size >= pixels) ?? SIZES.at(-1);

const files = import.meta.glob('../../../assets/brand/logos/logo-*.webp', { eager: true, query: '?url', import: 'default' });
export const LOGOS = {};
for (const path of Object.keys(files)) {
  const [, key, number, size] = path.match(/(logo-(\d)-[a-z]+)-(\d+)\.webp$/);
  (LOGOS[number] ??= { key })[size] = files[path];
}

// The studio's name, a picture of its own that never changes. layout.json says where it goes under the mark.
const name = import.meta.glob('../../../assets/brand/logos/name-line-*.webp', { eager: true, query: '?url', import: 'default' });
export const NAME = {};
for (const path of Object.keys(name)) NAME[path.match(/-(\d+)\.webp$/)[1]] = name[path];

/** What a picture in a page needs: every file it may use, for up to three device pixels to a CSS pixel when "width" says
    how wide it ever is. A browser that reads no srcset gets the file for two. */
export function pictures(of, width) {
  const have = SIZES.filter((s) => of[s]);
  const least = (pixels) => have.find((s) => s >= pixels) ?? have.at(-1);
  return {
    src: of[least(width ? 2 * width : Infinity)],
    srcset: have.filter((s) => !width || s <= least(3 * width)).map((s) => `${of[s]} ${s}w`).join(', '),
  };
}
