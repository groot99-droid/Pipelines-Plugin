// Tests for the two checks made before a publish: that the pages name the address they will be served from
// (check-output.mjs --site), and that every clip and preview picture is really on its host (check-links.mjs).
// The pages are made here, and the hosts are small servers on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WEB } from '../lib/common.mjs';

const run = (script, args) => new Promise((done) => {
  execFile(process.execPath, [join(WEB, 'scripts', script), ...args], { env: { ...process.env, HUB_DENY: 'zzzunused' } },
    (err, stdout, stderr) => done({ code: err ? err.code : 0, out: stdout + stderr }));
});
const page = (site, body = '') => `<!doctype html><html lang="en"><head><title>x</title><link rel="canonical" href="${site}/">
<meta property="og:url" content="${site}/"><meta property="og:image" content="${site}/card.jpg"></head><body>${body}</body></html>`;
async function inFolder(files, work) {
  const dir = mkdtempSync(join(tmpdir(), 'guards-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return await work(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('check-output --site: a page or a site map that names another address is reported', async () => {
  const good = 'https://site.example';
  const map = (site) => `User-agent: *\nAllow: /\nSitemap: ${site}/sitemap-index.xml\n`;
  const go = (files) => inFolder(files, (dir) => run('check-output.mjs', [dir, '--no-links', '--site', good + '/']));
  assert.equal((await go({ 'index.html': page(good), 'robots.txt': map(good) })).code, 0);
  const unset = await go({ 'index.html': page('http://localhost:4321') });
  assert.equal(unset.code, 1);
  assert.match(unset.out, /names http:\/\/localhost:4321 as the address of the site, not https:\/\/site\.example/);
  assert.match((await go({ 'index.html': page(good), 'robots.txt': map('https://old.example') })).out, /robots\.txt: names https:\/\/old\.example/);
  assert.equal((await go({ 'index.html': '<!doctype html><title>x</title>' })).code, 1, 'no address at all is no pass');
  assert.equal((await inFolder({ 'index.html': page(good) }, (dir) => run('check-output.mjs', [dir, '--site']))).code, 2);
});

test('check-links: a clip that is not on the media host is found, and so is a preview picture that is a web page', { skip: process.platform === 'darwin' ? 'needs a second loopback address' : false }, async () => {
  // 127.0.0.2, because the checker never asks localhost and 127.0.0.1.
  const kinds = { '/here.mp4': 'video/mp4', '/card.jpg': 'image/jpeg', '/parked/card.jpg': 'text/html' };
  const server = createServer((req, res) => {
    const type = kinds[req.url] ?? (req.url.endsWith('/') ? 'text/html' : '');
    res.writeHead(type ? 200 : 404, { 'content-type': type || 'text/plain' }).end();
  });
  await new Promise((ok) => server.listen(0, '127.0.0.2', ok));
  const host = `http://127.0.0.2:${server.address().port}`;
  const go = (site, clip) => inFolder({ 'index.html': page(site, `<video data-src="/media/${clip}"></video>`) },
    (dir) => run('check-links.mjs', [dir, '--media-base', host, '--limit', '30', '--quiet']));
  try {
    const good = await go(host, 'here.mp4');
    assert.equal(good.code, 0, good.out);
    const gone = await go(host, 'gone.mp4');
    assert.equal(gone.code, 1);
    assert.match(gone.out, /404 {2}http:\/\/127\.0\.0\.2:\d+\/gone\.mp4/);
    const parked = await go(host + '/parked', 'here.mp4');
    assert.equal(parked.code, 1);
    assert.match(parked.out, /the preview picture answers as text\/html/);
  } finally { server.close(); }
});
