// What the library page knows at build time: the index, and every count the page states.
import snapshot from '../../data/assets.snapshot.json';
import sizesFile from '../../data/asset-sizes.json';
import { MODELS } from './models';
import { KINDS, SOURCES, emptyState, openIndex, packIndex, search } from './library.js';

const models = new Map((MODELS as unknown as { id: string; slug: string }[]).map((m) => [m.id, m.slug]));
export const PACKED = packIndex(snapshot.assets, sizesFile.stills as unknown as Record<string, number[][]>, models, sizesFile.cutouts);
export const LIBRARY = openIndex(PACKED);
export const TOTAL = LIBRARY.items.length;
export const COUNTS = search(LIBRARY, emptyState()).counts;
export const KIND_LINE = KINDS.map((k, i) => `${COUNTS.kind[i].toLocaleString('en-GB')} ${COUNTS.kind[i] === 1 ? k.one.replace(/^[MT]/, (c) => c.toLowerCase()) : k.more.replace(/^[MT]/, (c) => c.toLowerCase())}`);
export const FROM = Object.fromEntries(SOURCES.map((s, i) => [s.key, COUNTS.source[i]])) as Record<string, number>;
export const ON_MODELS_PAGE = Object.keys(PACKED.model).length;
/** Everyone whose Poly Haven work is shown, by name. */
export const AUTHORS: string[] = [...PACKED.authors].sort((a, b) => a.localeCompare(b, 'en'));
/** The page asks for the index with this in the address, so an old copy is never read by a new page. */
export const INDEX_URL = `/scenes/library/index.json?v=${snapshot.taken.replace(/\D/g, '')}-${PACKED.v}`;
export const INDEX_DATE = new Date(snapshot.generated).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
