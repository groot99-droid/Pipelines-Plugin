# The morphing logo

`MorphLogo.astro` puts one logo picture in the page. `boot.js` waits for the right moment and fetches the rest.
`controller.js` decides when to change and which picture is next. A driver draws. How to use the component comes
first; how to write a driver comes after it.

## Using it

```astro
<MorphLogo priority sizes="(min-width: 960px) 900px, 96vw" />                     the large logo with the name
<MorphLogo name={false} every={5000} width={132} controls="none" id="mine" />     a small mark, no buttons in it
<MorphPause for="mine" />                                                         its pause button, anywhere
```

All props are optional.

| Prop | What it does |
|---|---|
| `order` | Which logos, in which order, by the number in their file names: 1 glass, 2 felt, 3 cartoon, 4 collage, 5 geometric, 7 sunflower. Usual: `[1, 2, 3, 4, 5, 7]`. There is no 6; asking for it stops the build. |
| `every` | One change **starts** every so many milliseconds. `every={5000}` with the usual change of 1400 ms is a hold of 3600. The clock counts from when a change was due, so it does not drift. |
| `hold`, `duration` | The same said in two parts: how long a logo stays (usual 2600) and how long a change takes (usual 1400). |
| `driver` | `melt` (usual) or `fade`. |
| `name` | `false` leaves out the studio's name, a still picture under the mark. |
| `controls` | `row` (usual): Pause and Next under the picture. `none`: no buttons, and no room kept for them. Anything that moves by itself for more than five seconds needs a way to stop it, so then put a `MorphPause` near it (never inside a link), unless it is gone sooner. |
| `start` | `near` (usual): when it is near the window. `idle`: after the page has loaded and the browser is idle. `signal`: it rests until told to run, see below. |
| `yields` | It rests while the page is told to be quiet, see below. |
| `remember` | A pause holds for the visit, on every page (`sessionStorage`, key `rosw-logo-paused`, only there while paused). A logo paused on an earlier page fetches nothing until it is played. |
| `plate` | `true`: on a strip of paper colour. Every design is made for paper, so anywhere dark or over a picture it needs this; there is no dark version. `'set'`: only where `data-theme="set"`. The strip's padding is `--plate-pad`. |
| `width` | The most CSS pixels it is ever wide. Up to 150, the page offers the 300 file first and never the 1200 one. |
| `density` | The most device pixels to a CSS pixel its pictures are fetched for (`2` on the loading screen: a phone with three then loads the 600 files). Write `sizes` to match, for the first picture. |
| `sizes`, `loading`, `priority`, `alt`, `id`, `class` | As on a picture. `priority` fetches the first picture before others, `loading="eager"` with the page. |

The pictures come 300, 600 and 1200 pixels wide. The controller fetches the smallest that is sharp in the box it draws
in, so a small logo never loads a large file. (The name comes at 600 and 1200 only.)

## Signals: start later, stop, give the graphics card back

Both are attributes, so they work before any script of the logo has arrived, and none is missed.

- **One logo:** `figure.dataset.run = 'no'` stops it. It keeps the picture it shows, plain, and frees its WebGL context
  at once. `figure.dataset.run = 'yes'` starts it (again). `start="signal"` puts `data-run="no"` in the page for you; such a
  logo has fetched only its first picture until then. Set `'no'` before you take a logo out of the page.
- **Every logo with `yields`** (the one in the header): `quiet(why)` from `signals.js` returns a function that ends it.
  Until all who asked have ended it, `<html data-quiet="...">` is there and those logos rest as above. An inline script can
  set and remove the attribute itself, with a word of its own.

```js
import { quiet } from '../components/brand/morph/signals.js';
const go = quiet('cover');   // the header logo waits
go();                        // the cover has gone: it starts
```

The 3D viewer (`three/index.js`) does this with the word `set` from `mount()` until the set has passed its speed test
(its first second of frames), gives way, fails or is disposed of; the home page already does when it begins to fetch the
viewer. After that the small logo changes beside the running set.

### The loading screen

`../loading/` holds it, in two places with one mark (`LoadingMark.astro`: this logo on a short beat, with no buttons and no
`yields`, or it would stop for the very set it waits for). All its times are in `../loading/times.js`.

- **Over a page.** `CoverHead.astro` in the head of `Base.astro` decides and later takes it away; `Cover.astro`, first in
  the body, holds it in a `<template>`. It shows on the first page of a visit until that page has loaded, for at least one
  change, and is gone after six seconds at most. `?loading=show` in an address shows it, `?loading=off` leaves it out.
  While it is up, `<html>` has `data-cover`, and the word `cover` in `data-quiet`; `document` hears `cover:gone` after it.
  `window.__cover.play()` shows it again and returns its logo; pass that to `boot()` from `boot.js`.
- **Over a set that loads.** `<LoadingMark kind="set" hidden words="Loading the set" />` over the still, worked by
  `setWait()` from `../loading/set-wait.js`: `show`, `say`, `rest` (the file is here, give the graphics card back), `hide`.

A script that opens pages of the site to take pictures or press keys should first call `noCover(context)` from
`scripts/lib/no-cover.mjs`: to it, every new browser context is a new visit.

A logo made inside a `<template>` takes `script={false}`, and the page needs a `<MorphBoot />` outside it.

## Writing a driver

A **driver** draws. It is given two pictures and a number `t`, and paints that moment of the change. A driver
never keeps time, never fetches a logo and never listens for the visitor.

## Where a driver lives

One file: `drivers/<name>.js`. It is found by itself (`import.meta.glob('./drivers/*.js')`) and appears on the lab
page `/lab/logo/` as `?morph=<name>`. Only the chosen driver's code is downloaded.

Every `.js` file directly in `drivers/` counts as a driver. Put helper modules in `drivers/<name>/` or `lib/`
beside this file. Keep to plain JavaScript, no new packages, and no file over 200 KB.

## The contract

```js
export default {
  name: 'example',                 // the same as the file name
  supported() { return true; },    // boolean, at once; asked before create()
  create(stage, opts) {            // returns the instance, or a Promise of it
    return {
      show(image) {},              // draw this one picture, exactly
      setProgress(fromImage, toImage, t) {},   // draw the change at t, 0 to 1
      destroy() {},                // let go of everything
      resize(width, height, dpr) {},           // optional
      prepare(fromImage, toImage) {},          // optional; may return a Promise
    };
  },
};
```

### `image`

| Field | What it is |
|---|---|
| `key` | The logo: `logo-1-glass`, `logo-2-felt`, `logo-3-cartoon`, `logo-4-collage`, `logo-5-geometric`, `logo-7-sunflower`. Use this for anything that belongs to one logo. |
| `index` | Its place in the cycle, from 0. With the usual order that is the logo's number minus 1 (sunflower, number 7, is at 5), but `order` can change it. |
| `el` | An `HTMLImageElement`, already decoded. Same origin, so a canvas may read it. |
| `width`, `height` | Size of the file in pixels: 1200 x 600, 600 x 300 or 300 x 150. The two pictures of one change can differ in size. |

The same picture comes back as the same object every time, so a `WeakMap` keyed by `image` is a good place for
textures. If the logo grows on the page, a larger file arrives later as a new object with the same `key`.
All pictures are see-through round the mark, and some have soft shadows that are only partly there. They lie over one
another exactly. Where both pictures of a change are empty, the driver must leave the stage empty: the page shows through.
In WebGL that means premultiplied alpha all the way (upload, sums and canvas), or dark rims appear. Never paint a
background.

### `stage`

An empty `<div>` that belongs to this instance alone. It covers the 2:1 box of the mark exactly. The studio's name is outside it. Every direct child is laid out by
the component's CSS to fill it (`position: absolute; inset: 0; width: 100%; height: 100%`), so a canvas needs only its
`width` and `height` in device pixels. It is already in the page when `create` runs, and it is hidden from screen
readers. The box cuts off anything outside it. The page's own picture lies underneath and turns invisible after
the first `show`.

A driver may put `image.el` itself in the stage, as `fade` does. If it sets a style on `image.el`, `destroy()` must
take that style off again.

### `opts`

| Field | What it is |
|---|---|
| `width`, `height` | Size of the box in CSS pixels when the instance is made. |
| `dpr` | `devicePixelRatio` at that moment. |
| `fail(reason)` | Call it when something breaks outside a call from the controller, such as `webglcontextlost`. `reason` is an `Error` or a string. |

## What each call must do

- **`show(image)`** draws the picture as it is, with no trace of a change. It must look the same as the plain
  `<img>` at that size: same colours, same crop.
- **`setProgress(from, to, t)`** depends on nothing but its three arguments. At `t = 0` the result equals `show(from)`;
  at `t = 1` it equals `show(to)`. Calls can come in any order, with any pair (the last to the first as well as 1 to 2, and `from` may
  be the same object as `to`), and without a `show` first. Draw before returning. Do not use `Date`, `Math.random`
  or an animation frame of your own: a frozen frame has to come out the same twice.
- **`t` is already eased** (cubic, slow at both ends) during the cycle. Do not ease it again as a whole. `freeze` passes
  its `t` as given, with no easing.
- **`destroy()`** removes listeners, frees GPU objects and empties the stage. It can be called on a half-made or broken
  instance. The controller calls it when the instance is being replaced or the logo is told to rest, and may make a new
  one later. Give a WebGL context back here (`WEBGL_lose_context`), not when the browser gets round to it.
- **`resize(width, height, dpr)`** (optional) is called when the box changes size, and once soon after the start. The
  controller draws again right after it, so only set sizes here. Without it, nothing is called.
- **`prepare(from, to)`** (optional) is called while `from` is still on show, before the first `setProgress` of a pair.
  Upload textures or measure pictures here. The change waits for it. Do not alter what is on screen. The usual case
  is the next pair of the cycle, but it can be called for a pair that is then never drawn.

The order of calls: `supported`, `create`, `show(first)`, then for each change `prepare`, many `setProgress` (starting
at `t = 0`), `show(to)`. The controller calls `setProgress` once per animation frame during a change and draws nothing
while a logo is held.

A WebGL canvas keeps its last frame on the page while nothing is drawn. If a script has to read the pixels back with
`toDataURL` or `readPixels`, make the context with `preserveDrawingBuffer: true`; a screenshot does not need it.

## When a driver cannot run

`melt` is the usual driver. The controller changes to `fade` and writes the reason in `fallbackReason`, as `<name>: <reason>`, when:

- there is no file of that name, or it does not load;
- `supported()` returns false or throws;
- `create`, `show`, `setProgress`, `resize` or `prepare` throws, or a Promise from `create` or `prepare` is rejected;
- the driver calls `opts.fail(reason)`.

If this happens in the middle of a change, the nearer of the two pictures is put up plain at once, and the cycle goes
on from there. So do not catch an error only to hide it: throw it.

## Trying a driver

Build the site, serve `dist`, and open `/lab/logo/?morph=<name>`. Every logo figure (`[data-morph-logo]`) carries
`__morph` once the controller has arrived (at once near the window; later with `start`):

| Name | What it is |
|---|---|
| `state` | `resting` (told to, see Signals), `idle` (not near the window yet), `loading`, `hold`, `transition`, `paused`, `suspended` (off screen or tab hidden), `frozen`, `still` (reduced motion, or nothing could draw) |
| `index` | Place in the cycle of the logo on show, from 0. During a change it is still the old one. |
| `driver` | Name of the driver in use, `null` before there is one |
| `fallbackReason` | `null`, or why `fade` took over |
| `frames` | How many times the controller has drawn |
| `pause()` | Stop the cycle. A change that has begun runs to its end first. |
| `play()` | Go on, also after `freeze` |
| `next()` | Change to the next logo now. Returns a Promise that settles when the change begins. Works while paused. |
| `goto(i)` | Show logo `i` at once, with no change drawn. Returns a Promise. |
| `freeze(from, to, t)` | Stop, and hold exactly this frame. `from` and `to` are places from 0. Returns a Promise that settles when the frame is on screen. |

So the middle of the change from logo 1 to logo 2 is
`await document.querySelector('[data-morph-logo]').__morph.freeze(0, 1, 0.5)`.

`freeze`, `goto` and `next` also start a logo that is still `idle`. Under `prefers-reduced-motion: reduce`, `next` swaps
at once and `setProgress` is only called by `freeze`.
