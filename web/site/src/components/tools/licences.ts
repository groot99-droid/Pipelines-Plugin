// Licence facts for the credits page, read at build time from the packages the site is built
// with, so the page follows package.json and is never typed by hand.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

function modulesDir(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const at = join(dir, 'node_modules');
    if (existsSync(join(at, '@fontsource-variable'))) return at;
    dir = dirname(dir);
  }
  throw new Error('credits: node_modules with the site fonts was not found from ' + process.cwd());
}

export interface Licence { name: string; version: string; licence: string; copyright: string; home: string }

function read(dir: string): Licence {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  const lines = file ? readFileSync(join(dir, file), 'utf8').split(/\r?\n/) : [];
  // The copyright line, without the list of font files that some licences add after it.
  const raw = lines.find((l) => /^copyright/i.test(l.trim())) ?? '';
  const copyright = raw.trim().replace(/\s*\(https?:[^)]*\).*$/, '').replace(/\s+/g, ' ');
  return { name: pkg.fontName ?? pkg.name, version: pkg.version, licence: pkg.license ?? 'Not stated', copyright, home: typeof pkg.homepage === 'string' ? pkg.homepage : '' };
}

/** Every font package the site installs, with the name of its family. */
export function fontLicences(): Licence[] {
  const root = join(modulesDir(), '@fontsource-variable');
  return readdirSync(root).sort().map((d) => {
    const l = read(join(root, d));
    const family = d.split('-').map((w) => (w === 'jetbrains' ? 'JetBrains' : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
    return { ...l, name: family };
  });
}

export function packageLicence(name: string): Licence {
  return read(join(modulesDir(), ...name.split('/')));
}
