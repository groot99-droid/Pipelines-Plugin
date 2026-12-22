// A small local server for looking at packed sets before anything is uploaded.
//
//   node serve-media.mjs [--site <built site folder>] [--media <media folder>] [--port 4330]
//
// It serves the built site at / and the media folder at /media, on this machine
// only (127.0.0.1). The media folder comes from --media or HUB_MEDIA_LOCAL.
// With no --site it serves media alone, with open cross-origin headers, so
// "astro dev" can read it through PUBLIC_MEDIA_BASE=http://127.0.0.1:4330/media
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
};

function inside(root, urlPath) {
  const file = normalize(join(root, decodeURIComponent(urlPath)));
  return file === root || file.startsWith(root + sep) ? file : null;
}

export function startServer({ site = null, media, port = 4330 } = {}) {
  const siteRoot = site ? resolve(site) : null;
  const mediaRoot = media ? resolve(media) : null;
  const server = createServer((req, res) => {
    let path;
    try { path = new URL(req.url, 'http://local').pathname; } catch { res.writeHead(400).end(); return; }
    let file = null;
    if (path.startsWith('/media/') && mediaRoot) file = inside(mediaRoot, path.slice('/media'.length));
    else if (siteRoot) file = inside(siteRoot, path);
    if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!file || !existsSync(file)) { res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found'); return; }
    const head = {
      'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': statSync(file).size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };
    if (!siteRoot) head['access-control-allow-origin'] = '*';
    res.writeHead(200, head);
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(file).pipe(res);
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => done({ server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
  const media = arg('media', process.env.HUB_MEDIA_LOCAL || '');
  if (!media) { console.error('Give the media folder with --media or HUB_MEDIA_LOCAL.'); process.exit(2); }
  const { url } = await startServer({ site: arg('site'), media, port: Number(arg('port', 4330)) });
  console.log(`Serving on ${url}`);
}
