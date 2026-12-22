// Checks web/hub.json, the registry of linked works.
//
//   node web/scripts/check-hub.mjs [<file>]
//
// Fails (exit 1) when the file does not fit web/schemas/hub-registry.schema.json and
// hub-entry.schema.json, when an id comes twice, when two entries of one section share an order,
// when a link points at a code-hosting profile rather than at one repository or one live page,
// or when text a visitor reads holds an exclamation mark, an em dash or a path from a machine.
// It makes no network request: whether a link answers is the link check's job.
import { join, resolve } from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import { WEB, SCHEMAS, LOCAL_PATH, args, readJson, exists } from './lib/common.mjs';

const a = args();
const file = a._[0] ? resolve(a._[0]) : join(WEB, 'hub.json');
if (!exists(file)) { console.error('FAIL: no registry file found'); process.exit(1); }

const problems = [];
let doc;
try { doc = readJson(file); } catch (e) { console.error(`FAIL: not valid JSON: ${String(e.message).slice(0, 120)}`); process.exit(1); }

const ajv = new Ajv({ allErrors: true, strict: false });
ajv.addSchema(readJson(join(SCHEMAS, 'hub-entry.schema.json')));
const validate = ajv.compile(readJson(join(SCHEMAS, 'hub-registry.schema.json')));
if (!validate(doc)) {
  for (const e of validate.errors) {
    if (e.keyword === 'if') continue;
    const where = e.instancePath.replace(/^\/entries\/(\d+)/, (_, n) => `entry ${doc.entries?.[n]?.id ?? '#' + n}`);
    problems.push(`schema: ${where || 'top level'} ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
  }
}

const entries = Array.isArray(doc?.entries) ? doc.entries : [];
const ids = new Set();
const orders = new Set();
// One repository, a file or page inside it, or a page on a project site: never a bare profile.
const PROFILE = /^https:\/\/(?:www\.)?(?:github\.com|gitlab\.com|codeberg\.org)\/[^/?#]+\/?(?:[?#].*)?$/i;
const BARE_PAGES = /^https:\/\/[^/]+\.github\.io\/?(?:[?#].*)?$/i;
for (const e of entries) {
  if (ids.has(e.id)) problems.push(`id used twice: ${e.id}`);
  ids.add(e.id);
  const slot = `${e.section}/${e.order}`;
  if (orders.has(slot)) problems.push(`${e.id}: another entry of section "${e.section}" has order ${e.order}`);
  orders.add(slot);
  const entry = e.entry;
  if (!entry) continue;
  const hrefs = [...(entry.links || []).map((l) => l.href), ...(entry.items || []).map((i) => i.href).filter(Boolean)];
  for (const h of hrefs) {
    if (PROFILE.test(h) || BARE_PAGES.test(h)) problems.push(`${e.id}: a link points at a profile, not at one repository or page`);
    if (typeof h === 'string' && h.includes(`/${doc.owner}/`) && !h.toLowerCase().includes(`/${String(e.repo).toLowerCase()}`)) problems.push(`${e.id}: a link goes to a different repository than "${e.repo}"`);
  }
  const texts = [entry.title, entry.summary, entry.licence, entry.cover?.alt, entry.cover?.credit,
    ...(entry.links || []).map((l) => l.label), ...(entry.items || []).flatMap((i) => [i.title, i.summary])].filter(Boolean);
  for (const t of texts) {
    if (/[!\u2014]/.test(t)) problems.push(`${e.id}: text holds an exclamation mark or an em dash`);
    if (LOCAL_PATH.test(t)) problems.push(`${e.id}: text holds a path from a machine`);
  }
}

if (problems.length) {
  console.error(`FAIL: ${problems.length} problem(s) in the registry`);
  for (const p of [...new Set(problems)]) console.error('  - ' + p);
  process.exit(1);
}
console.log(`ok   ${entries.length} entries`);
for (const e of [...entries].sort((x, y) => x.section.localeCompare(y.section) || x.order - y.order)) {
  const en = e.entry;
  console.log(`  ${e.section.padEnd(15)} ${String(e.order).padStart(3)}  ${(en?.title ?? '(remote)').padEnd(24)} ${(en?.status ?? '').padEnd(14)} ${en ? en.links.length + ' link(s)' : ''}${en?.cover ? '' : '  no cover'}${e.enabled === false ? '  off' : ''}`);
}
