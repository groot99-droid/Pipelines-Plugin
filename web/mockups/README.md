# web/mockups

Working files for the site shell and the two home-page mock-ups. Nothing here is published.

The mock-ups themselves are pages of the site:

| Address | What it is |
|---|---|
| `/lab/mockup-1/` | "Call sheet". Paper leads, the set is a framed monitor, sections are rows with scene numbers. |
| `/lab/mockup-2/` | "On set". The set fills the first screen, the headline is set as subtitles, sections are marks in the room and a numbered shot list. |
| `/lab/mockup-1/galleries/`, `/lab/mockup-2/galleries/` | The same two with the other candidate set. `ten-bells` works the same way. |
| `/` | The home page: "On set", with the Ten Bells as a live set over a still of the same view. |
| `/lab/fallback/` | The fallback home page: mock-up 1 with the Ten Bells and a silent loop further down. |

The home set is one variable: `HOME_SET` in `web/site/src/components/sets.ts`. A set is three widths of one
still, a slug line, a status and five marks.

## For the 3D loader

Both home layouts hold one element with the id `set-stage`. It contains the still as an `<img>` with its
width and height set, and carries `data-set` with the set's key. Draw over that element. In mock-up 2 it sits
inside `.os-plate`, a 16:9 box scaled to cover the screen, so the marks (`.os-marks`, placed in percent of the
picture) stay on their doors. Replace the marks with real door targets when the set is live.

## Scripts

Run them from `web/scripts`, which holds sharp and Playwright.

```
cd web/scripts
node ../mockups/contrast.mjs        # contrast ratio of every token pair that carries text
node ../mockups/fx-check.mjs        # proves the scroll-driven type runs on the fallback layout
node ../mockups/motion-check.mjs    # the scroll movement on one page of each kind, at two sizes; about 4 minutes
OUT=<folder> MEDIA_DIR=<folder served as /media> node ../mockups/shots.mjs
                                    # screenshots, first-view weight, keyboard pass, scripts-off pass
SETS_SRC=<set pictures> GALLERIES_SRC=<galleries stills> KEYART_SRC=<game folders> node ../mockups/make-assets.mjs
                                    # rebuilds the small WebP images in web/site/src/assets/home
```

`shots.mjs`, `fx-check.mjs` and `motion-check.mjs` serve `web/site/dist` themselves, so build the site first.

## The scroll movement

It is all in `web/site/src/styles/fx.css`, and it is CSS only. Titles move with the first screen of scrolling, one
move per page family: Scenes opens wide, ESC-zine99 pans, Games cuts, Work slides apart and goes soft, tool pages
pull back, scene and film set pages go soft while the picture is pushed in. Names and headings come into focus at
the foot of the screen, and row numbers cut from heavy to thin. Whatever stands in the first view never moves in.

`motion-check.mjs` fails when something does not move enough to be noticed while it is on the screen, when a line out
of focus is cut off by its box, when a title is soft after the skip link or at the end of the page, when the first view is not the one without motion, when type
is soft in the middle of the screen, when anything moves with reduced motion or in print, when a page scrolls
sideways, and when the layout shifts. `--only tools,work` checks some page kinds, `--media <folder>` serves the
pictures kept outside the site, `--out <folder>` keeps both pictures of a first view that differs. It exits 1 when it
printed a FAIL; behind a pipe the shell shows the exit code of the last command instead (`set -o pipefail`).
On the brush page the strokes are paused for the picture of the first view, with motion and without, because the bench
draws by itself when motion is allowed; they play again for the rest of the check.

## The loop

The home page reads the film's address from `PUBLIC_MEDIA_BASE` and falls back to `/media`, so the file is
expected at `<base>/home/ten-bells-loop.mp4`. It is not in git. It was made with:

```
ffmpeg -i pub.mp4 -an -filter_complex "[0:v]scale=1024:-2,split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1[o]" \
  -map "[o]" -c:v libx264 -profile:v high -pix_fmt yuv420p -preset slow -crf 30 -movflags +faststart ten-bells-loop.mp4
```

With no film at that address the page keeps the poster and hides the play button.
