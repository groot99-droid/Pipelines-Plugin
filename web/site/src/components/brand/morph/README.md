# The morphing logo: how to write a driver

`MorphLogo.astro` puts one logo picture in the page. `controller.js` decides when to change and which picture is
next. A **driver** draws: it is given two pictures and a number `t`, and paints that moment of the change. A driver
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
| `key` | The logo: `logo-1-glass`, `logo-2-felt`, `logo-3-cartoon`, `logo-4-collage`, `logo-5-geometric`, `logo-6-ink`, `logo-7-sunflower`. Use this for anything that belongs to one logo. |
| `index` | Its place in the cycle, from 0. With the usual order that is the logo's number minus 1, but `order` can change it. |
| `el` | An `HTMLImageElement`, already decoded. Same origin, so a canvas may read it. |
| `width`, `height` | Size of the file in pixels: 1200 x 600 or 600 x 300. The two pictures of one change can differ in size. |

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
  at `t = 1` it equals `show(to)`. Calls can come in any order, with any pair (6 to 1 as well as 1 to 2, and `from` may
  be the same object as `to`), and without a `show` first. Draw before returning. Do not use `Date`, `Math.random`
  or an animation frame of your own: a frozen frame has to come out the same twice.
- **`t` is already eased** (cubic, slow at both ends) during the cycle. Do not ease it again as a whole. `freeze` passes
  its `t` as given, with no easing.
- **`destroy()`** removes listeners, frees GPU objects and empties the stage. It can be called on a half-made or broken
  instance. The controller calls it only when the instance is being replaced.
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
`__morph`:

| Name | What it is |
|---|---|
| `state` | `idle` (not near the window yet), `loading`, `hold`, `transition`, `paused`, `suspended` (off screen or tab hidden), `frozen`, `still` (reduced motion, or nothing could draw) |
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

## The component

`<MorphLogo order={[1,2,3,4,5,6,7]} hold={2600} duration={1400} driver="melt" name={true} priority sizes="220px" class="x" />`.
All are optional. `name={false}` leaves out the studio's name; it is one still picture under the mark and never changes. `priority` fetches the first picture at once. `sizes` is the width it is shown at, so the browser can
pick the small file. The buttons sit under the picture, in a row that is part of the figure's height.
