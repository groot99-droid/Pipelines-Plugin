// The find field of a project page compares letters only, so "dont look" finds "Don't look" and "creme" finds "Crème".
// Colour and color are one word, and so are grey and gray.
/** @param {string} s */
export const findKey = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').replace(/œ/g, 'oe').replace(/colour/g, 'color').replace(/grey/g, 'gray');

/**
 * Every word typed must stand somewhere in the scene's words.
 * @param {string} words what findKey made of the scene's title, small line, number, family and setting
 * @param {string} typed
 */
export const finds = (words, typed) => findKey(typed).split(/\s+/).filter(Boolean).every((w) => words.includes(w.replace(/colou$/, 'colo')));
