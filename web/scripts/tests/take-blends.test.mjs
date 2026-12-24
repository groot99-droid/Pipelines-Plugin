// Tests for take-blends.mjs and the snapshot it wrote. The made lists live in a temp folder, so no test writes into the
// site's data. The parts of the joiner that need no browser are tested in blend-pages.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA, STILLS_HOSTS, readJson } from '../lib/common.mjs';
import { addressEnd, blendName, heldBySite, olderThanDelivery, plainAddress } from '../lib/blends.mjs';

const TAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'take-blends.mjs');
const catalogue = readJson(join(DATA, 'scene-catalogue.json')).scenes;
const scenes = readJson(join(DATA, 'scenes.json')).scenes;
const hold = readJson(join(DATA, 'blends-hold.json'));
const snapshot = readJson(join(DATA, 'blends.snapshot.json'));
const manEater = catalogue.filter((c) => c.family === 'man-eater').map((c) => c.id);
const SHA = 'a'.repeat(64);

const row = (id, sizes = [5, 3], more = {}) => ({
  id, project: id.split('/')[0], scene: id.split('/').slice(1).join('/'), status: 'ready',
  blend: {
    name: 'refined.blend', bytes: sizes.reduce((n, x) => n + x, 0), sha256: SHA, pieces: sizes.length, piece_bytes: sizes,
    urls: sizes.map((_, i) => `${STILLS_HOSTS[i % 2]}/night/out/${id}/refined.blend${sizes.length > 1 ? `.part${String(i).padStart(3, '0')}` : ''}`), self_contained: true, needs: [], ...more,
  },
});
const list = (...rows) => ({ version: 1, generated: '2026-12-24T07:18:38Z', scenes: rows });

/** Runs the script on a list against the real catalogue and scenes, in a folder of its own. */
function take(doc, { check = false, before = null, holds = hold, delivery = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-blends-'));
  try {
    for (const f of ['scene-catalogue.json', 'scenes.json']) writeFileSync(join(dir, f), readFileSync(join(DATA, f)));
    if (holds) writeFileSync(join(dir, 'blends-hold.json'), JSON.stringify(holds));
    const snap = join(dir, 'blends.snapshot.json');
    if (delivery) writeFileSync(join(dir, 'delivery.snapshot.json'), JSON.stringify(delivery));
    if (before) writeFileSync(snap, before);
    const file = join(dir, 'blends.json');
    writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
    const r = spawnSync(process.execPath, [TAKE, file, '--data', dir, ...(check ? ['--check'] : [])], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr, text: existsSync(snap) ? readFileSync(snap, 'utf8') : null };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const offered = (r) => JSON.parse(r.text).scenes;

test('take-blends accepts a good list, keeps only what a page needs, and writes nothing with --check', () => {
  const doc = list(row('wdi/bakery'), row('esc/behind-the-peephole/office', [7]));
  const r = take(doc);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ACCEPTED: 2 rows/);
  assert.match(r.out, /offered 2 files/);
  const [a, b] = offered(r);
  assert.deepEqual(Object.keys(a), ['id', 'name', 'bytes', 'sha256', 'urls', 'piece_bytes', 'complete']);
  assert.deepEqual(a.urls, doc.scenes[0].blend.urls);
  assert.equal(a.name, 'wdi_bakery.blend');
  assert.equal(b.name, 'esc_behind-the-peephole_office.blend');
  const c = take(doc, { check: true });
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /nothing written/);
  assert.equal(c.text, null);
});

const change = (fn) => { const r = row('wdi/bakery'); fn(r.blend, r); return list(r); };
const url = (s) => change((b) => { b.urls[0] = s; });
const BS = String.fromCharCode(92);
const REFUSED = {
  'http, not https': [url(`${STILLS_HOSTS[0].replace('https', 'http')}/n/wdi/bakery/a`), /not a plain https address/],
  'another host': [url('https://example.com/groot99-droid/blender-scenes/n/wdi/bakery/a'), /not a plain https address/],
  'another repository': [url('https://raw.githubusercontent.com/groot99-droid/other/n/wdi/bakery/a'), /not a plain https address/],
  'a repository whose name only begins the same': [url(`${STILLS_HOSTS[1]}-evil/n/wdi/bakery/a`), /not a plain https address/],
  'an address that climbs out of the repository': [url(`${STILLS_HOSTS[0]}/../other/n/wdi/bakery/a`), /not a plain https address/],
  'the same, escaped': [url(`${STILLS_HOSTS[0]}/%2e%2e/other/n/wdi/bakery/a`), /not a plain https address/],
  'an address with a query': [url(`${STILLS_HOSTS[0]}/n/wdi/bakery/a?token=1`), /not a plain https address/],
  'an address of another scene': [url(`${STILLS_HOSTS[0]}/n/${manEater[0]}/refined.blend`), /address 1 does not end in \/out\/wdi\/bakery\//],
  'an address of a held scene with the id of the row before it': [url(`${STILLS_HOSTS[0]}/n/wdi/bakery/out/${manEater[0]}/refined.blend.part000`), /address 1 does not end in/],
  'a file of another name': [url(`${STILLS_HOSTS[0]}/n/out/wdi/bakery/evil.exe`), /address 1 does not end in/],
  'pieces out of order': [change((b) => { b.urls.reverse(); }), /address 1 does not end in .*part000[\s\S]*address 2 does not end in .*part001/],
  'a gap in the pieces': [change((b) => { b.urls[1] = b.urls[1].replace('part001', 'part007'); }), /address 2 does not end in .*part001/],
  'one piece twice, from two branches': [change((b) => { b.urls[1] = b.urls[0].replace('/night/', '/other/'); }), /address 2 does not end in .*part001/],
  'one piece that is only the first of several': [list(row('wdi/bakery', [4], { urls: [`${STILLS_HOSTS[0]}/n/out/wdi/bakery/refined.blend.part000`] })), /address 1 does not end in \/out\/wdi\/bakery\/refined\.blend$/m],
  'a piece over 100 MB': [list(row('wdi/bakery', [100 * 1048576 + 1, 1])), /a piece is over 100 MB/],
  'more than 50 pieces': [list(row('wdi/bakery', Array(51).fill(1))), /more than 50 pieces/],
  'the same address twice': [change((b) => { b.urls[1] = b.urls[0]; }), /comes twice/],
  'no address': [change((b) => { b.urls = []; b.pieces = 0; b.piece_bytes = []; }), /no address/],
  'sizes that do not add up': [change((b) => { b.bytes += 1; }), /do not add up/],
  'fewer addresses than pieces': [change((b) => { b.urls.pop(); }), /says 2 piece\(s\), lists 1 address/],
  'fewer sizes than pieces': [change((b) => { b.piece_bytes = [8]; }), /and 1 size/],
  'a wrong number of pieces': [change((b) => { b.pieces = 3; }), /says 3 piece/],
  'a size that is no whole number': [change((b) => { b.piece_bytes = [5.5, 2.5]; }), /whole number/],
  'a short sha256': [change((b) => { b.sha256 = 'a'.repeat(63); }), /64 hex/],
  'a sha256 that is not hex': [change((b) => { b.sha256 = 'g'.repeat(64); }), /64 hex/],
  'an unknown id': [list(row('wdi/no_such_scene')), /not in the site's scene catalogue/],
  'an id twice': [list(row('wdi/bakery'), row('wdi/bakery')), /listed twice/],
  'a row with no id': [list({ blend: null }), /no id/],
  'a path in an address': [url(['file:///C:', 'Users', 'someone', 'wdi/bakery/a'].join('/')), /path from someone's machine/],
  'a path in a note': [change((b) => { b.needs = [`from D:${BS}renders${BS}a.blend`]; }), /path from someone's machine/],
  'no date': [{ ...list(row('wdi/bakery')), generated: 'today' }, /"generated" is not a date/],
  'no list': [{ version: 1 }, /no "scenes" list/],
  'broken JSON': ['{"version":1,', /not valid JSON/],
};
for (const [what, [doc, want]] of Object.entries(REFUSED)) {
  test(`take-blends refuses: ${what}`, () => {
    const before = JSON.stringify({ generated: 'g', taken: 't', scenes: [] });
    const r = take(doc, { before });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /REFUSED/);
    assert.match(r.out, want);
    assert.match(r.out, /keeps the last good snapshot/);
    assert.equal(r.text, before, 'the last good snapshot is left as it is');
    assert.ok(!/someone[\\/]|renders/.test(r.out), 'a path is never printed');
  });
}

test('take-blends refuses a bad row even when the scene would be left out', () => {
  const bad = row('wdi/pal_guild', [4], { sha256: 'x' });
  assert.equal(take(list(bad)).code, 1);
});

test('take-blends refuses to run with no hold list, or with a name in it that no scene has', () => {
  assert.match(take(list(row('wdi/bakery')), { holds: null }).out, /blends-hold\.json is missing/);
  const r = take(list(row('wdi/bakery')), { holds: { hold: [{ id: 'wdi/pal_gild', reason: 'x' }] } });
  assert.equal(r.code, 1);
  assert.match(r.out, /wdi\/pal_gild, which is not in the catalogue/);
});

test('take-blends leaves out held scenes, the hold list, stale rows and rows with no file, and counts each', () => {
  const none = row('lot/meadow'); none.blend = null;
  const staleRow = { ...row('lot/market'), stale: true };
  const r = take(list(
    row('wdi/bakery'), ...manEater.map((id) => row(id)), ...hold.hold.map((h) => row(h.id)),
    row('wdi/cellar', [4], { stale: true }), staleRow, none,
  ));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(offered(r).map((s) => s.id), ['wdi/bakery']);
  assert.match(r.out, /held by the site[^:]*: 15:/);
  assert.match(r.out, new RegExp(`blends-hold\\.json: ${hold.hold.length}:`));
  assert.match(r.out, /marked stale: 2:/);
  assert.match(r.out, /no file: 1:/);
  for (const id of [...manEater, ...hold.hold.map((h) => h.id)]) assert.ok(!r.text.includes(`/${id}/`), id);
});

test('take-blends: a title slate or a scene with no page is held, whatever its family', () => {
  const cat = { project: 'lot', family: 'mall' };
  const cover = { sizes: [{ w: 480 }] };
  assert.equal(heldBySite(cat, { state: 'ready', cover }), '');
  assert.equal(heldBySite(cat, { state: 'in-production-cover', cover }), '');
  assert.ok(heldBySite(cat, { state: 'in-production-slate', cover: null }));
  assert.ok(heldBySite(cat, { state: 'ready', cover: { } }));
  assert.ok(heldBySite(cat, undefined));
  assert.ok(heldBySite({ project: 'esc', family: 'man-eater' }, { state: 'ready', cover }));
});

test('take-blends keeps what is missing only where the list says the file is not complete', () => {
  const r = take(list(
    row('wdi/bakery', [4], { self_contained: null, needs: ['not checked'] }),
    row('wdi/pal_wharf', [4], { self_contained: false, needs: ['textures are not packed in this file (pal_kit_2)'] }),
  ));
  const [a, b] = offered(r);
  assert.equal(a.complete, null); assert.equal(a.needs, undefined);
  assert.equal(b.complete, false); assert.equal(b.needs.length, 1);
});

test('names: safe characters only, and an address is written plainly', () => {
  assert.equal(blendName('esc', 'heartstream/raft'), 'esc_heartstream_raft.blend');
  assert.equal(blendName('lot', 'gbi_B1_2'), 'lot_gbi_B1_2.blend');
  assert.equal(blendName('lot', '../a b&c;"d'), 'lot__a_b_c_d.blend');
  assert.ok(plainAddress(`${STILLS_HOSTS[1]}/night2-1/out/a/refined.blend`));
  for (const bad of [`${STILLS_HOSTS[0]}/a//b`, `${STILLS_HOSTS[0]}/a/./b`, `${STILLS_HOSTS[0]}/`, `${STILLS_HOSTS[0]}/a'b`, `${STILLS_HOSTS[0]}/a#b`, null]) assert.ok(!plainAddress(bad), String(bad));
});

test('a list older than the delivery is warned about, not refused', () => {
  const at = (generated) => ({ generated });
  assert.match(olderThanDelivery(at('2026-12-24T06:00:00Z'), at('2026-12-24T07:00:00Z')), /is older than the delivery/);
  assert.equal(olderThanDelivery(at('2026-12-24T07:00:00Z'), at('2026-12-24T07:00:00Z')), '');
  assert.equal(olderThanDelivery(at('2026-12-24T08:00:00Z'), null), '');
  const doc = list(row('wdi/bakery'));
  for (const [generated, warns] of [['2026-12-24T07:18:39Z', true], ['2026-12-24T07:18:37Z', false]]) {
    const r = take(doc, { delivery: { generated } });
    assert.equal(r.code, 0, r.out);
    assert.equal(/WARNING: the list of Blender files/.test(r.out), warns, r.out);
  }
});

test('the committed snapshot: no held scene, only the two repositories, sizes that add up, one name each', () => {
  const site = new Map(scenes.map((s) => [s.id, s]));
  const cats = new Map(catalogue.map((c) => [c.id, c]));
  const text = JSON.stringify(snapshot);
  assert.equal(manEater.length, 15);
  for (const id of [...manEater, 'man-eater', ...hold.hold.map((h) => h.id)]) assert.ok(!text.includes(id), id);
  for (const id of ['wdi/pal_gallows', 'wdi/pal_guild', 'wdi/pal_abbey']) assert.ok(hold.hold.some((h) => h.id === id), id);
  assert.ok(snapshot.scenes.length > 300);
  for (const s of snapshot.scenes) {
    assert.equal(heldBySite(cats.get(s.id), site.get(s.id)), '', s.id);
    for (const [n, u] of s.urls.entries()) assert.ok(plainAddress(u) && u.endsWith(addressEnd(s.id, n, s.urls.length)), u);
    assert.equal(s.urls.length, s.piece_bytes.length, s.id);
    assert.equal(s.piece_bytes.reduce((n, x) => n + x, 0), s.bytes, s.id);
    assert.match(s.sha256, /^[0-9a-f]{64}$/, s.id);
    assert.match(s.name, /^(esc|lot|wdi|itn)_[A-Za-z0-9_-]+\.blend$/, s.id);
  }
  assert.equal(new Set(snapshot.scenes.map((s) => s.name.toLowerCase())).size, snapshot.scenes.length);
});
