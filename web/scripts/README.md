# web/scripts: data and media

These scripts turn what is on the build machine into the small JSON files the site is built from, and
into resized stills. They run with Node 22 or later, from the repo root, after `npm ci` in `web/scripts`.

Nothing they write holds a path from a machine. Input folders come from options or from two settings:

| Setting | Option | Default (from the repo root) | Holds |
|---|---|---|---|
| `HUB_ROOM3D` | `--room3d` | `../room-3d` | `refine/`, `refine_out/` and the old scenes site in `site/` |
| `HUB_MEDIA_DIR` | `--media` | `../hub-media-local` | resized media, outside git |

Both are read only, except that resized files are written under the media folder.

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

Tests, which need only the committed data and never write into it:

```
node --test web/scripts/tests/
```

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

After a real delivery, `resize-stills.mjs` makes every still of each ready scene. Run
`build-scenes.mjs --require-media` before a publish: a still with no resized file drops out, and a
scene whose cover drops out becomes a title slate.

## The files in web/site/src/data

| File | Made by | What it is |
|---|---|---|
| `scene-catalogue.json` | `build-catalogue.mjs` | id, key, slug, project, family, tier, title, call-sheet number. Numbers already given never change |
| `delivery.standin.json` | `make-standin-delivery.mjs` | a delivery file made from the stills index of 21 December; every scene needs work |
| `delivery.snapshot.json` | `take-delivery.mjs` | the last accepted delivery file, normalised |
| `overnight-ok.json` | `build-scenes.mjs --overnight` | which stills the overnight check rated ok, frozen |
| `scenes.json` | `build-scenes.mjs` | catalogue + snapshot + overnight check + sizes. This is what pages read |
| `film-sets.json`, `models.json` | `build-film-sets.mjs` | the ten film sets and the model library |
| `still-sizes.json` | `resize-stills.mjs` | width, height and bytes of every resized file |
| `clip-sizes.json` | `encode-clips.mjs` | size and length of every web-sized clip |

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

The media folder also holds `stills-manifest.json`, `clips-manifest.json` and `_originals/` (downloaded
stills). They are working files and are not for upload.

## Slugs and keys

`slug` is the scene name in lower case with `/` turned into `--`; it is unique inside a project.
`key` is `<project>--<slug>` and is unique on the whole site. `id` is the id the delivery file uses
(`wdi/bakery`, `esc/heartstream/raft`).
