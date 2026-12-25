// Small things both stores use.
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const HOUR = 3600000, DAY = 86400000;

// The path kept in the admin log: no query string, and never longer than 200 characters.
export function cleanPath(path) {
  if (path === undefined || path === null) return null;
  return String(path).split("?")[0].slice(0, 200);
}
