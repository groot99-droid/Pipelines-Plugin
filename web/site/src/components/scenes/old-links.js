// The scenes front used to hold every scene, one part for each family. Those parts are on the project pages now.
// A link to /scenes/#esc-dr-tox-rise goes to /scenes/esc/#esc-dr-tox-rise. A link to a project (#esc) stays here.

/**
 * @param {string} hash the part of the address from "#" on
 * @param {string[]} codes the project codes
 * @returns {string} the new address, or '' when the link still leads somewhere on the scenes front
 */
export function oldFamilyLink(hash, codes) {
  const m = /^#([a-z0-9]+)-([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(hash);
  return m && codes.includes(m[1]) ? `/scenes/${m[1]}/${hash}` : '';
}
