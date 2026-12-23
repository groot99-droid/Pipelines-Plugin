// Measures what a browser fetches for a page before any scrolling, media included.
//
//   node measure-first-view.mjs --media <media folder> [--site <built site>] [--page scenes/] [--budget 1572864]
//        [--port 4342] [--settle 2500] [--limit 180] [--json <file>] [--list]
//
// check-output.mjs reads the page's own files only: pictures on the media base are not in its count.
// This one opens the page in a browser at 1440 by 900 and at 390 by 844, with scripts on and off, waits until
// the network has been quiet for --settle milliseconds, and adds up the body of every answer.
// Sizes are the files as stored; a web host that compresses text sends less.
// Give the page without a leading slash: Git Bash turns "/scenes/" into a Windows path.
// It fails (exit 1) when a view is over --budget or a request fails. A run that takes longer than --limit
// seconds is ended with exit code 3.
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIEWS = [
  { name: '1440x900', width: 1440, height: 900, scale: 1 },
  { name: '390x844', width: 390, height: 844, scale: 1 },
  { name: '390x844 at 3x', width: 390, height: 844, scale: 3 },
];

/** Adds up requests by kind. A request is { path, bytes, status }. */
export function tally(requests) {
  const kinds = {};
  let bytes = 0;
  const failed = [];
  for (const r of requests) {
    if (!(r.status >= 200 && r.status < 400)) failed.push(`${r.status} ${r.path}`);
    const path = r.path.split('?')[0];
    const kind = /\.(webp|jpe?g|png|avif|svg|gif)$/i.test(path) ? 'pictures'
      : /\.woff2?$/i.test(path) ? 'fonts'
      : /\.css$/i.test(path) ? 'styles'
      : /\.m?js$/i.test(path) ? 'scripts'
      : /(\/|\.html)$/i.test(path) ? 'page' : 'other';
    kinds[kind] ??= { files: 0, bytes: 0 };
    kinds[kind].files++;
    kinds[kind].bytes += r.bytes;
    bytes += r.bytes;
  }
  return { files: requests.length, bytes, kinds, failed };
}

async function main() {
  const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
  const limit = Number(arg('limit', 180)) * 1000;
  setTimeout(() => { console.error(`HARD LIMIT: ${limit / 1000} s passed, giving up.`); process.exit(3); }, limit).unref();
  const HERE = dirname(fileURLToPath(import.meta.url));
  const site = resolve(arg('site', join(HERE, '..', 'site', 'dist')));
  const media = arg('media', process.env.HUB_MEDIA_LOCAL || '');
  if (!media) { console.error('Give the media folder with --media or HUB_MEDIA_LOCAL.'); process.exit(2); }
  const page = '/' + arg('page', 'scenes/').replace(/^\/+/, '');
  const budget = Number(arg('budget', 1572864));
  const settle = Number(arg('settle', 2500));
  const { chromium } = await import('playwright');
  const { startServer } = await import('./serve-media.mjs');
  const { server, url } = await startServer({ site, media, port: Number(arg('port', 0)) });
  const browser = await chromium.launch({ headless: true, timeout: 30000 });
  const report = [];
  let bad = 0;
  try {
    for (const v of VIEWS) {
      for (const scripts of [true, false]) {
        const context = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: v.scale, isMobile: v.width < 600, javaScriptEnabled: scripts });
        const p = await context.newPage();
        const requests = [];
        let last = Date.now();
        p.on('request', () => { last = Date.now(); });
        p.on('response', (r) => {
          last = Date.now();
          const u = new URL(r.url());
          requests.push({ path: u.pathname, bytes: Number(r.headers()['content-length'] || 0), status: r.status() });
        });
        p.on('requestfailed', (r) => { requests.push({ path: new URL(r.url()).pathname, bytes: 0, status: 0 }); });
        await p.goto(url + page, { waitUntil: 'load', timeout: 30000 });
        const stop = Date.now() + 20000;
        while (Date.now() - last < settle && Date.now() < stop) await new Promise((r) => setTimeout(r, 100));
        const t = tally(requests);
        const over = t.bytes > budget;
        if (over || t.failed.length) bad++;
        report.push({ view: v.name, scripts, ...t, ...(process.argv.includes('--list') ? { requests } : {}) });
        const parts = Object.entries(t.kinds).map(([k, x]) => `${k} ${x.files}/${Math.round(x.bytes / 1024)} KB`).join(', ');
        console.log(`${over || t.failed.length ? 'OVER' : 'ok  '} ${page} ${v.name}, scripts ${scripts ? 'on ' : 'off'}: ${t.bytes} bytes in ${t.files} files (${parts})`);
        for (const f of t.failed.slice(0, 10)) console.log(`     failed: ${f}`);
        await context.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  const out = arg('json');
  if (out) writeFileSync(resolve(out), JSON.stringify({ page, budget, report }, null, 1));
  console.log(bad ? `FAIL: ${bad} view(s) over ${budget} bytes or with a failed request` : `ok   every view is within ${budget} bytes`);
  process.exit(bad ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
