// Tests for measure-first-view.mjs and check-model-thumbs.mjs. No browser and no network: only the sums.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DATA, readJson } from '../lib/common.mjs';
import { tally, VIEWS } from '../measure-first-view.mjs';
import { thumbFiles } from '../check-model-thumbs.mjs';

test('first view: every answer is counted once, by kind, and media counts too', () => {
  const t = tally([
    { path: '/scenes/', bytes: 100, status: 200 },
    { path: '/media/stills/a-480.webp', bytes: 20, status: 200 },
    { path: '/media/stills/b-480.webp', bytes: 30, status: 200 },
    { path: '/_astro/x.css', bytes: 5, status: 200 },
    { path: '/_astro/f.woff2', bytes: 7, status: 200 },
  ]);
  assert.equal(t.bytes, 162);
  assert.equal(t.files, 5);
  assert.deepEqual(t.kinds.pictures, { files: 2, bytes: 50 });
  assert.deepEqual(t.failed, []);
});

test('first view: a missing file or a request that never answered is named', () => {
  const t = tally([{ path: '/media/a.webp', bytes: 9, status: 404 }, { path: '/b.js', bytes: 0, status: 0 }]);
  assert.deepEqual(t.failed, ['404 /media/a.webp', '0 /b.js']);
});

test('first view: a desktop and a phone are both measured', () => {
  assert.ok(VIEWS.some((v) => v.width === 1440 && v.height === 900));
  assert.ok(VIEWS.some((v) => v.width === 390 && v.height === 844));
});

test('model thumbnails: each size is one file, a model with none is listed apart', () => {
  const r = thumbFiles([
    { slug: 'a', thumb_web: { media: 'model-thumbs/a', sizes: [{ w: 480, bytes: 1 }, { w: 640, bytes: 2 }] } },
    { slug: 'b' },
    { slug: 'c', thumb_web: { media: 'model-thumbs/c', sizes: [] } },
  ]);
  assert.deepEqual(r.files.map((f) => f.path), ['model-thumbs/a-480.webp', 'model-thumbs/a-640.webp']);
  assert.deepEqual(r.none, ['b', 'c']);
});

test('model library: addresses on the page are unique and do not clash with the page parts', () => {
  const { models } = readJson(join(DATA, 'models.json'));
  const slugs = models.map((m) => m.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  for (const s of slugs) {
    assert.match(s, /^[a-z][a-z0-9_-]*$/);
    assert.ok(!['main', 'find', 'characters', 'props'].includes(s) && !/^(characters|props)-/.test(s), s);
  }
});
