// The seven logo pictures: LOGOS[0] is number 1. Each has its key (the file name without the size)
// and the address of its 600 and its 1200 pixel file. Drivers do not need this file.
const files = import.meta.glob('../../../assets/brand/logos/logo-*.webp', { eager: true, query: '?url', import: 'default' });
const byKey = {};
for (const path of Object.keys(files).sort()) {
  const [, key, size] = path.match(/(logo-\d-[a-z]+)-(\d+)\.webp$/);
  (byKey[key] ??= { key })[size] = files[path];
}
export const LOGOS = Object.values(byKey);

// The studio's name, a picture of its own that never changes. layout.json says where it goes under the mark.
const name = import.meta.glob('../../../assets/brand/logos/name-line-*.webp', { eager: true, query: '?url', import: 'default' });
export const NAME = {};
for (const path of Object.keys(name)) NAME[path.match(/-(\d+)\.webp$/)[1]] = name[path];
