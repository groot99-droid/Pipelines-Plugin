// Hand-placed routes, by set name: { stops, loop } and, for a route that is a map,
// { links, seconds, ease } (see rail.js). A set without one uses its sidecar's own
// camera positions (see stopsFromSidecar in rail.js).
import { galleries } from './galleries.js';
import { ten_bells } from './ten_bells.js';

export const routes = { galleries, ten_bells };
