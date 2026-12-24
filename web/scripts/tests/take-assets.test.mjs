// Tests for take-assets.mjs on made indexes, and for the snapshot it wrote. The made ones live in a temp folder, so no
// test writes into the site's data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA, STILLS_HOSTS, neverListed, onStillsHost, readJson } from '../lib/common.mjs';
import { KINDS, LICENCES, ofHeldProject } from '../lib/assets.mjs';

const TAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'take-assets.mjs');
const EMPTY = { version: 1, hold: [] };

const entry = (id, more = {}) => ({
  kind: 'model', id, source: 'prop', title: `Thing ${id}`, project: 'Who-Did-It', group: 'prop', licence: "owner's own", authors: [], tags: ['wood'],
  still: `${STILLS_HOSTS[1]}/assets-1/assets/1/prop/${id}.jpg`, path: `prop/${id}.jpg`, width: 1024, height: 1024, bytes: 5, triangles: 12, size_m: [1, 2, 3], size_basis: 'real', ...more,
});
const poly = (id, more = {}) => entry(id, { source: 'polyhaven', project: 'Poly Haven', group: 'Furniture', licence: 'CC0 1.0', authors: ['A. Maker'], link: `https://polyhaven.com/a/${id}`, ...more });
const filler = Array.from({ length: 1000 }, (_, i) => entry(`filler_${i}`));
const list = (...extra) => ({ failed: [], assets: [...filler, ...extra] });

/** Runs the script on an index in a folder of its own. */
function take(doc, { check = false, before = null, hold = EMPTY } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-assets-'));
  try {
    if (hold) writeFileSync(join(dir, 'assets-hold.json'), JSON.stringify(hold));
    const snap = join(dir, 'assets.snapshot.json');
    if (before) writeFileSync(snap, before);
    const file = join(dir, 'assets.json');
    writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
    const r = spawnSync(process.execPath, [TAKE, file, '--data', dir, ...(check ? ['--check'] : [])], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr, text: existsSync(snap) ? readFileSync(snap, 'utf8') : null };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('take-assets accepts a good index, keeps only what the page needs, and writes nothing with --check', () => {
  const doc = list(poly('Chair_01', { exposure_added: 1, maps: ['arm'], polyhaven_id: 'Chair_01' }));
  const r = take(doc);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ACCEPTED: 1001 entries/);
  assert.match(r.out, /the date of the file/);
  const row = JSON.parse(r.text).assets.find((e) => e.id === 'Chair_01');
  assert.deepEqual(Object.keys(row).sort(), ['authors', 'bytes', 'group', 'height', 'id', 'kind', 'licence', 'link', 'project', 'size_basis', 'size_m', 'still', 'tags', 'title', 'triangles', 'width']);
  const c = take(doc, { check: true });
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /nothing written/);
  assert.equal(c.text, null);
});

const CUT = `${STILLS_HOSTS[1]}/assets-7/assets/1/cut/prop/x.webp`;
test('take-assets keeps a cutout and its size beside the still, and nothing for an entry without one', () => {
  const r = take(list(entry('x', { cutout: CUT, cutout_bytes: 7 }), poly('sky', { kind: 'hdri' })));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /with a cutout 1: 1 model, 0 hdri, 0 texture/);
  const of = Object.fromEntries(JSON.parse(r.text).assets.map((e) => [e.id, e]));
  assert.deepEqual([of.x.cutout, of.x.cutout_bytes], [CUT, 7]);
  assert.match(of.x.still, /x\.jpg$/);
  assert.ok(!('cutout' in of.sky) && !('cutout_bytes' in of.sky));
});

const BS = String.fromCharCode(92);
const REFUSED = {
  'not JSON': ['{"assets": [', /not valid JSON/],
  'no list': [{ things: [] }, /no "assets" list/],
  'far too few entries': [{ assets: filler.slice(0, 999) }, /only 999 entries/],
  'a still over http': [list(entry('x', { still: `${STILLS_HOSTS[0].replace('https', 'http')}/a/x.jpg` })), /not a plain https address/],
  'a still on another host': [list(entry('x', { still: 'https://example.com/x.jpg' })), /not a plain https address/],
  'a still in another repository': [list(entry('x', { still: `${STILLS_HOSTS[1]}-evil/x.jpg` })), /not a plain https address/],
  'a still that climbs out of the repository': [list(entry('x', { still: `${STILLS_HOSTS[0]}/../other/x.jpg` })), /not a plain https address/],
  'a still that is not named at all': [list(entry('x', { still: undefined })), /not a plain https address/],
  'a cutout over http': [list(entry('x', { cutout: CUT.replace('https', 'http') })), /x: the cutout is not a plain https address/],
  'a cutout on another host': [list(entry('x', { cutout: 'https://example.com/x.webp' })), /the cutout is not a plain https address/],
  'a cutout in another repository': [list(entry('x', { cutout: `${STILLS_HOSTS[1]}-evil/x.webp` })), /the cutout is not a plain https address/],
  'a cutout that climbs out of the repository': [list(entry('x', { cutout: `${STILLS_HOSTS[0]}/../other/x.webp` })), /the cutout is not a plain https address/],
  'an empty cutout': [list(entry('x', { cutout: '' })), /the cutout is not a plain https address/],
  'a bad cutout on a hidden entry': [list(entry('x', { hide: true, cutout: 'https://example.com/x.webp' })), /the cutout is not a plain https address/],
  'a cutout on an HDRI': [list(poly('sky', { kind: 'hdri', cutout: CUT, cutout_bytes: 7 })), /sky: an HDRI has a cutout/],
  'a cutout size that is no size': [list(entry('x', { cutout: CUT, cutout_bytes: -1 })), /cutout_bytes is not a whole number/],
  'an id twice within a kind': [list(entry('x'), entry('x')), /listed twice: model\/x/],
  'an id twice, on two shelves, with other triangles': [list(poly('x'), poly('x', { source: 'prop', triangles: 13 })), /listed twice: model\/x/],
  'two ids that differ only in capitals': [list(entry('Door'), entry('door')), /only in capitals/],
  'an id that climbs out of the folder': [list(entry('../x')), /could not be a file name/],
  'an id whose folder ends in a dot': [list(entry('a./b')), /could not be a file name/],
  'an id that Windows keeps for itself': [list(entry('Nul/x')), /could not be a file name/],
  'another kind': [list(entry('x', { kind: 'sound' })), /the kind is not/],
  'an unknown licence': [list(entry('x', { licence: 'CC BY-NC 4.0' })), /a licence the page does not know/],
  'a Poly Haven link on the owner\'s own': [list(entry('x', { link: 'https://polyhaven.com/a/x' })), /do not agree/],
  'a link over http': [list(poly('x', { link: 'http://polyhaven.com/a/x' })), /not the page of an asset/],
  'a link to another host': [list(poly('x', { link: 'https://polyhaven.com.example.com/a/x' })), /not the page of an asset/],
  'a link that runs a script': [list(poly('x', { link: 'javascript:alert(1)' })), /not the page of an asset/],
  'a path from a machine': [list(entry('x', { path: `D:${BS}secret-place${BS}x.jpg` })), /entry 1001, path: a path from someone's machine/],
  'a path from a machine in a hidden entry': [list(entry('x', { hide: true, hide_reason: `see /Users/${'someone'}/notes` })), /hide_reason: a path from someone's machine/],
  'a size that is no size': [list(entry('x', { size_m: [1, 2] })), /size_m is not three numbers/],
};
for (const [what, [doc, why]] of Object.entries(REFUSED)) {
  test(`take-assets refuses: ${what}`, () => {
    const last = JSON.stringify({ generated: '2026-12-01T00:00:00Z', taken: '2026-12-01T00:00:00Z', assets: [] });
    const r = take(doc, { before: last });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /REFUSED/);
    assert.match(r.out, why);
    assert.doesNotMatch(r.out, /secret-place/);
    assert.equal(r.text, last, 'the last good snapshot stays');
  });
}

const LEFT_OUT = {
  'a hidden entry': [entry('gone', { title: 'Gone thing', hide: true, hide_reason: 'broken: a very odd lump' }), /marked "hide": 1/],
  'an entry with no still': [entry('gone', { title: 'Gone thing', still: null }), /no still: 1/],
  'an nsfw entry': [entry('gone', { title: 'Gone thing', nsfw: true }), /marked "nsfw": 1/],
  'an entry with a flag': [entry('gone', { title: 'Gone thing', flag: 'odd lump' }), /carries a "flag": 1/],
  'the held project, by its group': [entry('gone', { title: 'Gone thing', group: 'Man eater' }), /of the held project: 1/],
  'the held project, by a tag': [entry('gone', { title: 'Gone thing', tags: ['wood', 'ManEater'] }), /of the held project: 1/],
  'the held project, by its id': [entry('man-eater/gone', { title: 'Gone thing' }), /of the held project: 1/],
  'the held project, by its title': [entry('gone', { title: 'Gone thing, Man_Eater' }), /of the held project: 1/],
  'the held project, with an accent': [entry('gone', { title: 'Gone thing', tags: ['m\u00e1n eater'] }), /of the held project: 1/],
  'the held project, with a possessive': [entry('gone', { title: 'Gone thing', group: 'Man\u2019s eater' }), /of the held project: 1/],
  'the held project, by its author': [entry('gone', { title: 'Gone thing', authors: ['Man Eater'] }), /of the held project: 1/],
  'the held project, by its shelf': [entry('gone', { title: 'Gone thing', source: 'man-eater' }), /of the held project: 1/],
  'a reason to hide without the mark': [entry('gone', { title: 'Gone thing', hide_reason: 'odd lump' }), /marked "hide": 1/],
  'an empty flag': [entry('gone', { title: 'Gone thing', flag: '' }), /carries a "flag": 1/],
  'plan.jpg': [entry('gone', { title: 'Gone thing', path: 'prop/gone/plan.jpg' }), /never lists: 1/],
  'a hidden entry with a cutout': [entry('gone', { title: 'Gone thing', hide: true, cutout: CUT.replace('x.webp', 'gone.webp'), cutout_bytes: 7 }), /marked "hide": 1/],
  'a cutout with a name the site never lists': [entry('gone', { title: 'Gone thing', cutout: CUT.replace('x.webp', 'gone_n7_windigo.webp') }), /never lists: 1/],
  'n7_windigo': [entry('gone_n7_windigo', { title: 'Gone thing' }), /never lists: 1/],
};
for (const [what, [e, says]] of Object.entries(LEFT_OUT)) {
  test(`take-assets leaves out: ${what}`, () => {
    const r = take(list(e));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, says);
    assert.match(r.out, /LEFT OUT 1,/);
    assert.equal(JSON.parse(r.text).assets.length, 1000);
    assert.doesNotMatch(r.text, /gone|odd lump|hide|nsfw|flag/i);
  });
}

test('take-assets: the hold list takes an asset off, needs a reason, must name a real one, and must be there', () => {
  const hold = (h) => ({ version: 1, hold: [h] });
  const r = take(list(entry('gone')), { hold: hold({ kind: 'model', id: 'gone', reason: 'asked' }) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /named in assets-hold\.json: 1/);
  assert.doesNotMatch(r.text, /gone/);
  assert.match(take(list(), { hold: hold({ kind: 'model', id: 'gone', reason: 'asked' }) }).out, /REFUSED[\s\S]*names model\/gone, which is not in the index/);
  assert.match(take(list(entry('gone')), { hold: hold({ kind: 'model', id: 'gone' }) }).out, /REFUSED[\s\S]*needs a kind, an id and a reason/);
  assert.match(take(list(), { hold: null }).out, /REFUSED[\s\S]*assets-hold\.json is missing/);
});

test('take-assets: one id on two shelves is one Poly Haven asset, or two things with a name of their own each', () => {
  const r = take(list(poly('clock', { source: 'prop', group: 'polyhaven' }), poly('clock'), entry('lamp', { source: 'library' }), entry('lamp')));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /that is already shown: 1/);
  assert.match(r.out, /model\/lamp \(Who-Did-It\) as lamp--prop/);
  const rows = JSON.parse(r.text).assets;
  assert.deepEqual(rows.filter((e) => e.id === 'clock').map((e) => e.group), ['Furniture']);
  assert.deepEqual(rows.filter((e) => /^lamp/.test(e.id)).map((e) => [e.id, e.listed]), [['lamp', undefined], ['lamp--prop', 'lamp']]);
});

test('take-assets: a Poly Haven asset under two ids is shown once, from the Poly Haven shelf, with its authors', () => {
  const copy = poly('ph/sofa', { source: 'library', project: 'shared', triangles: 5, authors: ['B. Maker'], link: 'https://polyhaven.com/a/sofa' });
  for (const two of [[poly('sofa', { authors: [] }), copy], [copy, poly('sofa', { authors: [] })]]) {
    const r = take(list(...two));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /that is already shown: 1/);
    assert.deepEqual(JSON.parse(r.text).assets.filter((e) => e.link).map((e) => [e.id, e.authors]), [['sofa', ['B. Maker']]]);
  }
});

test('take-assets: what is left out takes its copies on other shelves with it, in either order', () => {
  const marks = { hide: { hide: true, hide_reason: 'odd lump' }, nsfw: { nsfw: true }, flag: { flag: 'odd lump' }, still: { still: null } };
  for (const [what, mark] of Object.entries(marks)) {
    const pairs = {
      'one id, the owner\'s': [entry('gone', { source: 'library' }), entry('gone', mark)],
      'one id, marked on the first shelf': [entry('gone', { source: 'library', ...mark }), entry('gone')],
      'one id, Poly Haven': [poly('gone'), poly('gone', { source: 'prop', ...mark })],
      'one id, marked on the Poly Haven shelf': [poly('gone', mark), poly('gone', { source: 'prop' })],
      'one page under two ids': [poly('gone'), poly('ph/gone', { source: 'library', link: 'https://polyhaven.com/a/gone', ...mark })],
    };
    for (const [how, two] of Object.entries(pairs)) for (const doc of [list(...two), list(...two.toReversed())]) {
      const r = take(doc);
      assert.equal(r.code, 0, r.out);
      assert.doesNotMatch(r.text, /gone|odd lump/, `${what}: ${how}`);
      assert.equal(JSON.parse(r.text).assets.length, 1000);
    }
  }
});

test('take-assets: the code of a shelf goes from a title, and only when the id has it too', () => {
  const r = take(list(entry('esc_bear_bin', { title: 'Esc bear bin' }), entry('rdwe/HY-00_Hypnos_Lamp', { title: 'HY 00 Hypnos Lamp' }), entry('lot_sign', { title: 'Sign' }), entry('sale', { title: 'Lot for sale' })));
  assert.equal(r.code, 0, r.out);
  const of = Object.fromEntries(JSON.parse(r.text).assets.map((e) => [e.id, e.title]));
  assert.deepEqual([of.esc_bear_bin, of['rdwe/HY-00_Hypnos_Lamp'], of.lot_sign, of.sale], ['Bear bin', 'Hypnos Lamp', 'Sign', 'Lot for sale']);
});

test('take-assets: the first page is a mix of kinds and projects, and working files come last', () => {
  const r = take(list(entry('raw', { title: 'Aardvark (Meshy source)' }), entry('other', { project: 'esc-ZINE99' }), poly('sky', { kind: 'hdri' }), poly('brick', { kind: 'texture' })));
  assert.equal(r.code, 0, r.out);
  const rows = JSON.parse(r.text).assets;
  assert.deepEqual(rows.slice(0, 4).map((e) => e.kind), ['model', 'hdri', 'model', 'texture']);
  assert.notEqual(rows[0].project, rows[2].project);
  assert.equal(rows.at(-1).id, 'raw');
});

test('the snapshot: every still is in a public stills repository, every key is one file, and every credit is there', () => {
  const { assets } = readJson(join(DATA, 'assets.snapshot.json'));
  assert.ok(assets.length >= 1000);
  const keys = new Set(), pages = new Set();
  for (const e of assets) {
    assert.ok(onStillsHost(e.still), e.id);
    assert.ok(e.cutout === undefined ? !('cutout_bytes' in e) : onStillsHost(e.cutout) && e.cutout !== e.still && e.kind !== 'hdri', `${e.id}: cutout`);
    assert.ok(KINDS.includes(e.kind) && LICENCES.includes(e.licence), e.id);
    const key = `${e.kind}/${e.id}`.toLowerCase();
    assert.ok(!keys.has(key), `twice: ${key}`);
    keys.add(key);
    if (e.link) { assert.ok(!pages.has(`${e.kind} ${e.link}`), `shown twice: ${e.link}`); pages.add(`${e.kind} ${e.link}`); }
    assert.ok(!ofHeldProject(e) && !neverListed(e.still) && !neverListed(e.cutout ?? ''), e.id);
    for (const k of ['hide', 'hide_reason', 'nsfw', 'flag', 'path']) assert.ok(!(k in e), `${e.id}: ${k}`);
    if (e.licence === 'CC0 1.0') { assert.match(e.link, /^https:\/\/polyhaven\.com\/a\/[\w-]+$/); assert.ok(e.authors?.length, `${e.id}: no author`); }
  }
  const held = readJson(join(DATA, 'assets-hold.json')).hold;
  for (const h of held) assert.ok(!keys.has(`${h.kind}/${h.id}`.toLowerCase()), h.id);
});
