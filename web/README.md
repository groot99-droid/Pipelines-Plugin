# web: the hub website

One website that shows the film sets, the games and the tools, and links to the work kept in the author's other
repositories.

| Folder | What it is |
|---|---|
| `site/` | The static site (Astro). Pages are built ahead; 3D loads only after the still image. |
| `api/` | A small accounts API (Node and Postgres). The public site does not depend on it or link to it. |
| `scripts/` | Scripts that build the site's data and media, and the checks that guard a build. See its README. |
| `schemas/` | The shapes of `hub.json`, the scene catalogue and the scene delivery file. |
| `mockups/` | Early studies, and the contrast check for the colours. |
| `hub.json` | The registry: which linked works appear on the site, and in which section. |

Media (stills, clips, models, the prototypes) is not kept in this repo. It has a host of its own, and pages reach it
through `PUBLIC_MEDIA_BASE`.

## Build

```
npm ci --prefix web/site
npm ci --prefix web/scripts
npm run build --prefix web/site      # static output in web/site/dist
```

A build reads three settings:

| Setting | What it does | Left out |
|---|---|---|
| `SITE_URL` | The public address of this build. Canonical links, share pictures, the sitemap and robots.txt use it. | `http://localhost:4321` |
| `PUBLIC_MEDIA_BASE` | Where media is served from. | `/media`, for a local preview |
| `PUBLIC_INDEXABLE` | Only the exact value `true` lets search engines in. | Every page says "noindex, nofollow" and robots.txt disallows everything |

Git Bash on Windows rewrites a value such as `/media` into a Windows path. Leave `PUBLIC_MEDIA_BASE` unset there.

## Check

Build first: some tests read the built site, and are skipped without one.

```
node web/scripts/check-output.mjs web/site/dist --budget index.html 1572864
node --test "web/scripts/tests/*.test.mjs"
node web/scripts/sync-site-data.mjs --check
node web/scripts/build-ui-design-data.mjs --check
node web/scripts/build-brush-data.mjs --check
```

`check-output.mjs` needs a deny list, in `HUB_DENY` or in the untracked file `web/.deny.local`. Without one it fails.

## Preview

```
node web/scripts/serve-media.mjs --site web/site/dist --media <media folder> --port 4330
```

The site is at `/` and the media folder at `/media`, on this machine only.

## Take a delivery file

```
node web/scripts/take-delivery.mjs <path to delivery.json>
node web/scripts/build-scenes.mjs
node web/scripts/resize-stills.mjs --fetch
```

A refused file changes nothing. `scripts/README.md` has the detail.

## Counts

Every count comes from the files in `site/src/data`. `site/src/components/site.ts` works out the shared ones. Do not
type a number into a page. A test compares the built home page with the data.

The share cards are pictures, so their counts do not change by themselves. When a test says a card is out of date, run
`scripts/build-share-cards.mjs` and build again.

## The host

The pages are built on Railway by Railpack, from `web/site`.

- `site/Staticfile` turns off the fall back to the home page for unknown addresses.
- `site/Caddyfile` is Railpack's own server file with three changes: an unknown address answers 404 with the site's 404
  page, a referrer rule is set, and browsers keep the files in `/_astro/` for a year (their names change with their
  content) and ask again for everything else.

**Staging is checked by what a page contains, never by its status alone.** With the host's own settings every address
answers 200 with the home page, so a 200 proves nothing. Ask for the page and look for words only that page has. Then
ask for an address that does not exist and expect status 404 and the words "Scene missing".

## The API

```
npm ci --prefix web/api
npm test --prefix web/api
```
