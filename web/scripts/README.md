# web/scripts: data and media

These scripts turn what is on the build machine into the small JSON files the site is built from, and
into resized stills. They run with Node 22 or later, from the repo root, after `npm ci` in `web/scripts`.

Nothing they write holds a path from a machine. Input folders come from options or from two settings:

| Setting | Option | Default (from the repo root) | Holds |
|---|---|---|---|
| `HUB_ROOM3D` | `--room3d` | `../room-3d` | `refine/`, `refine_out/` and the old scenes site in `site/` |
| `HUB_MEDIA_DIR` | `--media` | `../hub-media-local` | resized media, outside git |

Both are read only, except that resized files are written under the media folder.

## Every script

Each one says more in the comment at its top.

| Script | What it does |
|---|---|
| `build-catalogue.mjs` | Makes the list of every scene, with frozen numbers |
| `make-standin-delivery.mjs` | Makes a stand-in delivery file until a real one arrives |
| `take-delivery.mjs` | Checks a delivery file and makes it the snapshot the site uses |
| `take-blends.mjs` | Checks the list of Blender files and makes it the snapshot the scene pages offer downloads from |
| `take-assets.mjs` | Checks the index of every asset behind the scenes and makes it the snapshot the asset library reads |
| `build-film-sets.mjs` | Makes the data for the film sets and the model library |
| `build-scenes.mjs` | Joins catalogue, delivery, overnight check and sizes into what pages read |
| `resize-stills.mjs` | Makes the WebP stills and thumbnails |
| `resize-assets.mjs` | Makes the WebP stills of the asset library |
| `encode-clips.mjs` | Makes web-sized copies of the film-set clips, and a lighter one of each for phones (needs ffmpeg) |
| `cut-models.py` | Cuts the film-set models out of their dark pictures, for paper (needs Python with opencv) |
| `make-contact-sheets.mjs` | Puts the covers on sheets for a person to look at |
| `build-esc.mjs` | Makes the public copy of the ESC-zine99 prototypes, their key art and their data |
| `build-covers.mjs` | Fetches and crops a cover for each linked work |
| `build-ui-design-data.mjs` | Makes the data for the catalogue search |
| `build-brush-data.mjs` | Makes the index for the brush search, and its stroke pictures |
| `build-brush-engine.mjs` | Makes the shapes, grains and settings the live brush draws with, from the owner's own packs only (needs Python 3) |
| `build-share-cards.mjs` | Takes the pictures a shared link shows |
| `build-site-icon.mjs` | Makes the site icon files from the rose of the logo; `--check` compares them |
| `build-logo-assets.mjs` | Makes the see-through pictures of the morphing logo and of the studio's name from the cut-outs (`--src`), and says where the name goes |
| `pack-set.mjs` | Packs one 3D set for the web; `--clean sets/<name>.clean.json` first mends named faults of its bake (`lib/clean-set.mjs`) |
| `sync-site-data.mjs` | Copies `web/hub.json` and the ui-design licence texts into the site's data |
| `serve-media.mjs` | Serves a built site and the media folder on this machine |
| `shoot-home.mjs` | Pictures and frame times of the home page |
| `shoot-set.mjs` | Pictures and measurements of a packed set |
| `check-hub.mjs` | Checks `web/hub.json` |
| `check-output.mjs` | Checks a folder before it is published: denied words, local paths, dead links, page weight, and with `--site` the address the pages name |
| `check-links.mjs` | Asks every outside address in the built site whether it answers, clips included, and whether the preview picture is a picture |
| `check-model-thumbs.mjs` | Asks the media address for every model thumbnail the data names |
| `measure-first-view.mjs` | Weighs a page's first view in a real browser, media included |
| `check-push.mjs` | Checks everything a push would add |
| `tests/ui-design-page-check.mjs` | Checks the catalogue search in a real browser. Run by hand |
| `tests/blend-save-check.mjs` | Checks the button that saves a Blender file in a real browser, against made-up pieces. Run by hand |

The media folder can always be given with an option (`--media`, or `--out` for `pack-set.mjs`). Its setting is
`HUB_MEDIA_DIR` for the data scripts and `build-share-cards.mjs`, and `HUB_MEDIA_LOCAL` for `build-esc.mjs`,
`pack-set.mjs`, `serve-media.mjs`, `shoot-home.mjs` and `shoot-set.mjs`.

The site opens with a loading screen on the first page of a visit. `shoot-home.mjs`, `tests/ui-design-page-check.mjs` and
the scripts in `web/mockups` leave it out with `lib/no-cover.mjs`. `measure-first-view.mjs` does not: it weighs a first visit.

## Order

```
node web/scripts/build-catalogue.mjs          # 1. scene-catalogue.json: 407 scenes, frozen numbers
node web/scripts/make-standin-delivery.mjs    # 2. delivery.standin.json (only until a real file arrives)
node web/scripts/take-delivery.mjs web/site/src/data/delivery.standin.json
                                              # 3. delivery.snapshot.json, after every check
node web/scripts/build-film-sets.mjs          # 4. film-sets.json and models.json
node web/scripts/build-scenes.mjs             # 5. scenes.json: the join the pages read
node web/scripts/resize-stills.mjs --fetch    # 6. WebP files, still-sizes.json, then 4 and 5 again
node web/scripts/encode-clips.mjs             # 7. web-sized film-set clips (needs ffmpeg), clip-sizes.json
node web/scripts/check-hub.mjs                # 8. checks web/hub.json
node web/scripts/make-contact-sheets.mjs --out <folder outside git>
                                              # 9. the covers on sheets, for a person to look at
```

Before a commit, run the output check over what changed, for example:

```
node web/scripts/check-output.mjs web/site/src/data --no-links
```

Tests, which never write into the data:

```
node --test "web/scripts/tests/*.test.mjs"
```

`site-output.test.mjs` reads the built site: the counts on the home page, the share cards, the head tags, robots.txt and
the sitemap. `way-in.test.mjs` reads it too: the studio's name and the three things to start with on the home page, the foot
of every page, and the order of Games, Work and ESC-zine99. Build first, or both are skipped. `paper-look.test.mjs` reads the built site and the stylesheets: the site is ink on
paper everywhere, and it fails when a dark theme, a dark browser bar or a dark fill bigger than a button comes back,
or when a bright tape colour is used for a word, a ring or an edge on paper. After a change to the header, run
`node shoot-home.mjs --header`: it measures the header against the heights written in `home.css`. The
colours and the three paper grounds are explained in `web/site/src/styles/tokens.css`.

## The live brush

```
node web/scripts/build-brush-engine.mjs --media <media folder>
node web/scripts/build-brush-engine.mjs --media <media folder> --check
```

This makes `web/site/src/data/tools/brushes/engine.json` and `<media>/brushes/engine/<hash>.webp`, which the live brush
(`web/site/src/tools/brushes/engine/`) draws with. It takes about four minutes: each brush is fitted to its own stroke
picture (`lib/brush-raster.mjs`), which gives its diameter, its strength and the size of its grain. `--check` does the
same work and writes nothing; it also fails on an image that is damaged or that no brush uses. In a worktree always give
`--media`: the default folder lies beside the worktree. `--worst 40` lists the brushes that look least like their picture, and `--pack <id>` works on one pack.

Only packs of kind `own` in the brush index are read. Any other pack is refused, by this script and again by
`build-brush-engine.py`, which reads the brush files. Some of the owner's brushes use a shape or a grain that ships inside
Procreate, or that a seller's pack holds too. Those images are not published: a made one stands in, and the
manifest says so with `"standin"`. A brush the engine cannot draw well enough is named in `AS_PICTURE`: it gets no
entry, and the page shows its stroke picture and does not count it as live. Upload the folder `brushes/engine` with the rest of the media before a publish.

Look at the engine on `/lab/brush-engine/`. Its tests are in `tests/brush-engine.test.mjs`. What only a browser can show is in
`check-brush-page.mjs`: cards let go of their canvases, the bench recovers after a failure, a sheet does not play in step
after a pause, the filters work on a phone, and nothing moves under reduced motion. Build the site first, then run
`node web/scripts/check-brush-page.mjs --media <media folder>`.

## Share cards

```
npm run build --prefix web/site
node web/scripts/build-share-cards.mjs --media <media folder>
npm run build --prefix web/site
```

The cards are drawn as pages under `/lab/cards/` and saved to `web/site/public/cards/`. Their words and pictures are set
in `web/site/src/components/site.ts`. Look at all of them at `/lab/cards/`.

## Taking a new delivery file

One command, then the join and the resize:

```
node web/scripts/take-delivery.mjs <path to delivery.json>
node web/scripts/build-scenes.mjs
node web/scripts/resize-stills.mjs --fetch
```

`take-delivery.mjs` prints `ACCEPTED` with the counts (ready, needs work, with stills, without), or
`REFUSED` with the reasons and exit code 1. When it refuses it writes nothing: the site keeps the last
good snapshot, and the message says which one that is. It refuses a file that does not fit
`web/schemas/delivery.schema.json`, lists fewer scenes than the catalogue, leaves a catalogue scene out,
lists an id twice, marks a scene ready with no look time, or holds a path from a machine anywhere.
`--check` runs every test and writes nothing.

It accepts both forms of the file: a still as an object or as a plain address, and `looked` for
`looked_at`. Extra fields are ignored. Only the fields the site uses are kept.

After a real delivery, `resize-stills.mjs` makes every still of each ready scene. With `--fetch` it
downloads a still from its address in either public stills repository (`STILLS_HOSTS` in
`lib/common.mjs`) and from nowhere else. It writes down the address each download came from, so a
scene that was rendered again, which keeps its name but has a new address, is downloaded and resized
again; nothing needs deleting by hand. If the new address cannot be had, the run ends with
`OLDER PICTURE KEPT` and the names. Run
`build-scenes.mjs --require-media` before a publish: a still with no resized file drops out, and a
scene whose cover drops out becomes a title slate.

## Taking the list of Blender files

Run it after every delivery, once `scenes.json` is made again: it reads there which scenes have a page.

```
node web/scripts/take-blends.mjs <path to blends.json>
```

It prints `ACCEPTED` with the counts, or `REFUSED` with the reasons and exit code 1, and then the site keeps the last
good snapshot. `--check` writes nothing. It refuses a list where an address is not a plain https address in one of the
two public repositories (`STILLS_HOSTS`), an address does not end in `out/<id>/refined.blend` (for several pieces with
`.part000`, `.part001` and so on, in order), a piece is over 100 MB or there are more than 50, piece sizes do not add up to the size of the file,
pieces, addresses and sizes disagree in number, a sha256 is not 64 hex characters, an id is not in the catalogue or
comes twice, two files would be saved under one name, or any text holds a path from a machine.

This script and `build-scenes.mjs` print a `WARNING` when the list is older than the delivery the site shows. Scenes made
again since then would offer their old file, so take a new list before a publish.

It leaves out, and counts: scenes the site holds (title slates, scenes with no page), scenes named in
`web/site/src/data/blends-hold.json`, rows marked stale, and rows with no file. To hold a file back, add its id and the
reason to `blends-hold.json` and run the script again. To offer it, take the entry out and run it again.

The page side is `components/scenes/BlendFile.astro`. Addresses are read at build time, so each page has those of its
own file and no script has the list. The browser joins the pieces (`blend-join.js`) and saves one file
(`blend-save.js`); after a change to either, build and run `node --test web/scripts/tests/blend-save-check.mjs`.
The addresses work only while their branches exist. `check-links.mjs` asks for every piece as well, by HEAD.

## Taking the index of assets

Run both again when the index changes, also when only its stills were rendered again:

```
node web/scripts/take-assets.mjs <path to assets.json>
node web/scripts/resize-assets.mjs --fetch
```

`take-assets.mjs` prints `ACCEPTED` with the counts, or `REFUSED` with the reasons and exit code 1, and then the site
keeps the last good snapshot. `--check` writes nothing. It refuses an index with fewer than 1,000 entries, a still or a
cutout that is not a plain https address in one of the two public repositories (`STILLS_HOSTS`), a cutout on an HDRI, a link that is not an asset's page on
polyhaven.com, a kind that is not model, hdri or texture, a licence the page does not know, an id that could not be a
file name or that comes twice within a kind, a hold list that names an unknown asset, and any path from a machine.

One id twice is accepted in two cases, and only when the entries come from different shelves of the index (`source`).
The same Poly Haven asset (same id, same page, same triangle count) is one. Two different things that share a
name are both shown: the second gets its shelf added to its id (`wall_clock--prop`), and `listed` keeps the old one.

A Poly Haven asset is known by its page and shown once, whatever ids the shelves give it: the entry of the Poly Haven
shelf stays. The code of a shelf in front of a title ("Esc bear bin", "HY 00 Hypnos Lamp") is taken off. The order of
the snapshot is the order of the sheet: kinds, projects and groups take turns, and working files come last.

It leaves out, and counts: entries marked `hide` (or with a `hide_reason`) or `nsfw`, with no still or with a `flag`,
everything of the held project, file names the site never lists, and what `web/site/src/data/assets-hold.json` names.
Every entry with the same id or the same Poly Haven page as one of those goes with it. Nothing of such an entry is written
into the snapshot, so nothing of it is on the site.

A `cutout` is the same picture as the `still` on a see-through ground, with its shadow. HDRIs have none: their picture is
the sky or room itself. The snapshot keeps both addresses.

`resize-assets.mjs` makes `<media>/asset-stills/<kind>/<id>-<w>.webp`, w 320 and 640, and `asset-sizes.json`. It takes the
cutout where there is one and keeps its see-through ground, and the still where there is none; `cutouts` in
`asset-sizes.json` names the first sort, and the page lays those straight on the paper. It writes
down the address of each download, so a still with a new address is fetched and made again. It deletes from
`asset-stills` and from its own originals what belongs to no asset of the snapshot: a still taken off the page must be
deleted on the media host as well. An asset with no file shows as a slate. It names every download whose size is not the one the index states;
`--fetch --again` downloads those once more. Give `--media` (or `HUB_MEDIA_DIR`) when you work in a git worktree.

The page is `pages/scenes/library/`. Its slim index is made from the snapshot at build time (`index.json.ts`) and
fetched once by that page alone. The search, the words on a card and the address of a search are in
`components/scenes/library.js`.

## The files in web/site/src/data

| File | Made by | What it is |
|---|---|---|
| `scene-catalogue.json` | `build-catalogue.mjs` | id, key, slug, project, family, tier, title, call-sheet number. Numbers already given never change |
| `scene-names.json` | by hand | plain titles, and a small line under some, that `build-catalogue.mjs` puts on the scenes. Set `on` to false and run `build-catalogue.mjs` and `build-scenes.mjs` to have the old titles back |
| `stills-keep.json` | by hand | the stills each scene shows, in order, with their captions. The first is the cover. A scene that is not listed shows its first five |
| `sets-keep.json` | by hand | the same for each film set, in the order of a visit |
| `scene-leads.json` | by hand | the best six scenes of each project, for the Scenes front |
| `delivery.standin.json` | `make-standin-delivery.mjs` | a delivery file made from the stills index of 21 December; every scene needs work |
| `delivery.snapshot.json` | `take-delivery.mjs` | the last accepted delivery file, normalised |
| `blends.snapshot.json` | `take-blends.mjs` | the Blender file of each scene that offers one: name, size, sha256, pieces in order |
| `blends-hold.json` | by hand | scenes whose Blender file is not offered, with the reason |
| `assets.snapshot.json` | `take-assets.mjs` | every asset the library shows: title, project, group, licence, authors, tags, size, still, cutout |
| `assets-hold.json` | by hand | assets the library does not show, with the reason |
| `asset-sizes.json` | `resize-assets.mjs` | width, height and bytes of every still of the asset library, and which are cutouts |
| `overnight-ok.json` | `build-scenes.mjs --overnight` | which stills the overnight check rated ok, frozen |
| `scenes.json` | `build-scenes.mjs` | catalogue + snapshot + overnight check + sizes. This is what pages read |
| `film-sets.json`, `models.json` | `build-film-sets.mjs` | the ten film sets and the model library |
| `still-sizes.json` | `resize-stills.mjs` | width, height and bytes of every resized file |
| `clip-sizes.json` | `encode-clips.mjs` | size and length of every web-sized clip, and of its phone copy |
| `model-cuts.json` | `cut-models.py` | the cut-out picture of every film-set model |

`src/content.config.ts` exposes `scenes`, `filmSets`, `models` and `works` (from `web/hub.json`) as
content collections. `getCollection` does not keep the file's order: sort scenes by `n` inside a
project, and works by `order` inside a section.

## Scene states

| `state` | When | What it carries |
|---|---|---|
| `ready` | the delivery says ready and lists stills | `cover` and every still in `stills` |
| `in-production-cover` | not ready, and the overnight check rated at least one still ok | `cover` only |
| `in-production-slate` | no usable still | no still at all |

Scenes of the esc family `man-eater` are always `in-production-slate`, and their stills are removed
when a delivery file is taken. A file named `plan.jpg` or `n7_windigo` is never listed.

A cover is the exact file the check rated: same scene, same box, same camera. Its `url` is present
when a delivery file lists that copy; some covers have only a `path` under `refine_out`.

## Media addresses

A still has `media` (for example `stills/wdi/bakery/RF_Cam_Wide`) and `sizes`. Its files are

```
<media base>/<media>-<w>.webp        w is 480, 960 or 1600
```

Film-set stills and clip posters are under `sets-stills/<set>/`. A still with no `sizes` has not been
resized yet and must not be linked.

A model's thumbnail is `thumb_web` in `models.json`: `<media base>/model-thumbs/<slug>-<w>.webp`, with
w 480 or 640. A film-set clip's web-sized copy is `web` on the clip: `<media base>/sets-clips/<file>`.
The model files themselves (`models/...glb`) are not copied anywhere by these scripts.

The media folder also holds `stills-manifest.json`, `assets-manifest.json`, `clips-manifest.json` and `_originals/` (downloaded
stills). They are working files and are not for upload.

## Slugs and keys

`slug` is the scene name in lower case with `/` turned into `--`; it is unique inside a project.
`key` is `<project>--<slug>` and is unique on the whole site. `id` is the id the delivery file uses
(`wdi/bakery`, `esc/heartstream/raft`).

## The upright clip of the home page

`<media>/home/ten-bells-tall-1.mp4` is what a phone gets in place of the live set: 720 x 1280, 12.9 s, no sound, under 1.5 MB.
It is an upright window cut from `sets-clips/pub.mp4` that moves from the bar to the beer pumps as the camera goes in, and then
the same way back, so the loop has no cut. Its first frame is the still under it (`site/src/assets/home/ten-bells-tall-*.webp`):
change the two together. A new cut gets a new number in its name, because the media host lets a browser keep a file for long.

```
ffmpeg -i pub.mp4 -an -vf "scale=3840:2160:flags=lanczos,crop=w=1216:h=2160:x='3840*(0.735-0.565*(0.5-0.5*cos(PI*min(t/5.958\,1))))-608':y=0,scale=720:1280:flags=lanczos,unsharp=5:5:0.35:5:5:0" -c:v libx264 -qp 6 -pix_fmt yuv420p there.mkv
ffmpeg -i there.mkv -filter_complex "[0]split[a][b];[b]reverse,trim=start_frame=1:end_frame=143,setpts=PTS-STARTPTS[r];[a]tpad=stop_mode=clone:stop_duration=0.6[f];[f][r]concat=n=2:v=1,tpad=stop_mode=clone:stop_duration=0.4,format=yuv420p[v]" -map "[v]" -an -r 24 -c:v libx264 -preset veryslow -b:v 900k -maxrate 2200k -bufsize 4400k -profile:v high -movflags +faststart ten-bells-tall-1.mp4   (in two passes)
```
