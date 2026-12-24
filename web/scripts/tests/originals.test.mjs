// Tests for the download of scene stills (lib/originals.mjs). Nothing here touches the network:
// the download itself is a stand-in, and every file goes into a temporary folder.
//
//   node --test web/scripts/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { STILLS_HOST, STILLS_HOSTS, onStillsHost } from '../lib/common.mjs';
import { originals } from '../lib/originals.mjs';

const FIRST = `${STILLS_HOSTS[0]}/branch/night2/1/out/esc/a/b`;
const SECOND = `${STILLS_HOSTS[1]}/branch/night2/1/out/esc/a/b`;
const KEY = 'stills/esc/a-b/RF_Cam_Wide';

// A stand-in for fetch: it answers from a table of address -> text, and counts what it was asked.
function net(table) {
  const asked = [];
  const impl = async (url, opts) => {
    asked.push(url);
    assert.equal(opts.redirect, 'error', 'a redirect must never be followed');
    if (!(url in table)) return { ok: false, status: 404 };
    if (table[url] === 'throw') throw new Error('offline');
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode(table[url]).buffer };
  };
  return { impl, asked };
}
const inTemp = (fn) => async () => {
  const media = mkdtempSync(join(tmpdir(), 'hub-originals-'));
  try { await fn(media); } finally { rmSync(media, { recursive: true, force: true }); }
};

test('stills host: both public repositories are accepted, and nothing that only looks like one', () => {
  assert.equal(STILLS_HOSTS.length, 2);
  assert.equal(STILLS_HOSTS[0], STILLS_HOST, 'the stand-in still builds its addresses from the first');
  assert.ok(onStillsHost(`${FIRST}/stills_final/x.jpg`));
  assert.ok(onStillsHost(`${SECOND}/stills_r1/x.jpg`), 'the second repository');
  for (const bad of [
    `${STILLS_HOSTS[0]}-3/b/x.jpg`, `${STILLS_HOSTS[1]}2/b/x.jpg`, STILLS_HOSTS[0], `${STILLS_HOSTS[0]}.evil.example/x.jpg`,
    'https://raw.githubusercontent.com/someone-else/blender-scenes/b/x.jpg',
    'http://raw.githubusercontent.com/groot99-droid/blender-scenes/b/x.jpg',
    'https://example.com/https://raw.githubusercontent.com/groot99-droid/blender-scenes/b/x.jpg', '', null, undefined, 7,
  ]) assert.ok(!onStillsHost(bad), `refused: ${bad}`);
});

test('originals: a still in the second repository is downloaded', inTemp(async (media) => {
  const url = `${SECOND}/stills_r1/RF_Cam_Wide.jpg`;
  const { impl, asked } = net({ [url]: 'first stills' });
  const o = originals({ media, fetchImpl: impl });
  const file = await o.get({ key: KEY, url });
  assert.equal(readFileSync(file, 'utf8'), 'first stills');
  assert.deepEqual(asked, [url]);
  assert.equal(o.stat.fetched, 1);
  assert.equal(o.stat.again, 0);
}));

test('originals: an address anywhere else is never asked for', inTemp(async (media) => {
  const { impl, asked } = net({});
  const o = originals({ media, fetchImpl: impl });
  assert.equal(await o.get({ key: KEY, url: 'https://example.com/night2/1/out/esc/a/b/stills_final/x.jpg' }), null);
  assert.equal(await o.get({ key: KEY, url: null }), null);
  assert.deepEqual(asked, []);
  assert.equal(o.stat.refused, 1);
}));

test('originals: the same address is not downloaded twice, on this run or the next', inTemp(async (media) => {
  const url = `${FIRST}/stills_final/RF_Cam_Wide.jpg`;
  const { impl, asked } = net({ [url]: 'final' });
  const o = originals({ media, fetchImpl: impl });
  await o.get({ key: KEY, url });
  await o.get({ key: KEY, url });
  o.save();
  const later = originals({ media, fetchImpl: impl });
  assert.equal(readFileSync(await later.get({ key: KEY, url }), 'utf8'), 'final');
  assert.equal(asked.length, 1);
  assert.equal(later.stat.fetched, 0);
}));

test('originals: a scene rendered again (same name, new address) is downloaded again', inTemp(async (media) => {
  const r1 = `${FIRST}/stills_r1/RF_Cam_Wide.jpg`;
  const fin = `${SECOND}/stills_final/RF_Cam_Wide.jpg`;
  const { impl, asked } = net({ [r1]: 'first stills', [fin]: 'final stills' });
  const o = originals({ media, fetchImpl: impl });
  await o.get({ key: KEY, url: r1 });
  o.save();
  const later = originals({ media, fetchImpl: impl });
  const file = await later.get({ key: KEY, url: fin });
  assert.equal(readFileSync(file, 'utf8'), 'final stills', 'the old picture must not be handed back');
  assert.deepEqual(asked, [r1, fin]);
  assert.equal(later.stat.again, 1);
  later.save();
  assert.equal(readJson(media).from[KEY], fin);
}));

test('originals: when the new address cannot be had, the old file is not passed off as it', inTemp(async (media) => {
  const r1 = `${FIRST}/stills_r1/RF_Cam_Wide.jpg`;
  const gone = `${SECOND}/stills_final/RF_Cam_Wide.jpg`;
  const off = `${SECOND}/stills_final/RF_Cam_Detail.jpg`;
  const { impl } = net({ [r1]: 'first stills', [off]: 'throw' });
  const o = originals({ media, fetchImpl: impl });
  await o.get({ key: KEY, url: r1 });
  assert.equal(await o.get({ key: KEY, url: gone }), null, 'a 404');
  assert.equal(await o.get({ key: KEY, url: off }), null, 'no network');
  assert.equal(readFileSync(await o.get({ key: KEY, url: r1 }), 'utf8'), 'first stills', 'the file and its record are as they were');
}));

test('originals: a file from before addresses were written down is trusted only by its byte count', inTemp(async (media) => {
  const url = `${FIRST}/stills_final/RF_Cam_Wide.jpg`;
  const o0 = originals({ media });
  const file = o0.fileOf(KEY);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'old picture');

  // The delivery states the size this file has: it is the same still, and is now written down.
  let { impl, asked } = net({ [url]: 'new picture!' });
  let o = originals({ media, bytesOf: new Map([[url, 11]]), fetchImpl: impl });
  assert.equal(readFileSync(await o.get({ key: KEY, url }), 'utf8'), 'old picture');
  assert.deepEqual(asked, []);
  o.save();
  assert.equal(readJson(media).from[KEY], url);

  // Another size, or none stated: it may be an older render, so it is downloaded.
  for (const bytesOf of [new Map([[url, 12]]), new Map()]) {
    rmSync(join(media, '_originals', '_addresses.json'), { force: true });
    writeFileSync(file, 'old picture');
    ({ impl, asked } = net({ [url]: 'new picture!' }));
    o = originals({ media, bytesOf, fetchImpl: impl });
    assert.equal(readFileSync(await o.get({ key: KEY, url }), 'utf8'), 'new picture!');
    assert.deepEqual(asked, [url]);
  }
}));

test('originals: a download of another size than the delivery states is used, and reported', inTemp(async (media) => {
  const url = `${FIRST}/stills_final/RF_Cam_Wide.jpg`;
  const { impl } = net({ [url]: 'twelve bytes' });
  const o = originals({ media, bytesOf: new Map([[url, 999]]), fetchImpl: impl });
  assert.ok(existsSync(await o.get({ key: KEY, url })));
  assert.deepEqual(o.stat.sizeOff, [KEY]);
}));

test('originals: an empty answer is not kept', inTemp(async (media) => {
  const url = `${FIRST}/stills_final/RF_Cam_Wide.jpg`;
  const { impl } = net({ [url]: '' });
  const o = originals({ media, fetchImpl: impl });
  assert.equal(await o.get({ key: KEY, url }), null);
  assert.ok(!existsSync(o.fileOf(KEY)));
}));

test('originals: a still replaced at the same address is downloaded once more when asked', inTemp(async (media) => {
  const url = `${FIRST}/x.jpg`;
  const table = { [url]: 'dark' };
  const o = originals({ media, fetchImpl: net(table).impl });
  await o.get({ key: KEY, url });
  table[url] = 'light';
  assert.equal(readFileSync(await o.get({ key: KEY, url }), 'utf8'), 'dark');
  assert.equal(readFileSync(await o.get({ key: KEY, url }, { again: true }), 'utf8'), 'light');
}));

test('originals: what is not wanted any more is deleted, in its own folder only', inTemp(async (media) => {
  const url = `${FIRST}/x.jpg`;
  const o = originals({ media, fetchImpl: net({ [url]: 'x' }).impl });
  for (const key of [KEY, 'asset-stills/model/a', 'asset-stills/model/ph/b']) await o.get({ key, url });
  assert.equal(o.prune('asset-stills', new Set(['asset-stills/model/a'])), 1);
  o.save();
  assert.deepEqual(Object.keys(readJson(media).from), [KEY, 'asset-stills/model/a']);
  assert.ok(existsSync(o.fileOf(KEY)) && existsSync(o.fileOf('asset-stills/model/a')) && !existsSync(o.fileOf('asset-stills/model/ph/b')));
}));

test('originals: a still that is now a cutout is downloaded under its own name, and the dark one goes', inTemp(async (media) => {
  const still = `${FIRST}/a.jpg`, cutout = `${FIRST}/cut/a.webp`, key = 'asset-stills/model/a', sky = 'asset-stills/hdri/a';
  const { impl, asked } = net({ [still]: 'dark', [cutout]: 'see-through' });
  const before = originals({ media, fetchImpl: impl });
  for (const k of [key, sky]) await before.get({ key: k, url: still });
  before.save();
  const now = originals({ media, fetchImpl: impl, endOf: (k) => (k === key ? '.webp' : '.jpg') });
  const file = await now.get({ key, url: cutout });
  assert.match(file, /a\.webp$/);
  assert.equal(readFileSync(file, 'utf8'), 'see-through');
  assert.equal(await now.get({ key, url: cutout }), file);
  assert.deepEqual(asked, [still, still, cutout], 'and only once');
  assert.equal(now.prune('asset-stills', new Set([key, sky])), 1);
  assert.ok(!existsSync(before.fileOf(key)) && existsSync(file) && existsSync(now.fileOf(sky)));
}));

function readJson(media) { return JSON.parse(readFileSync(join(media, '_originals', '_addresses.json'), 'utf8')); }
