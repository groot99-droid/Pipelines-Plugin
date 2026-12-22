# three: the live set

A viewer for walkable sets whose light is baked into their textures. It draws them unlit, in sRGB, with no
tone mapping, as the first walk viewer did.

| File | What it does |
|---|---|
| `index.js` | `mount()`: the whole thing for the shell. Canvas over a still, rail camera, keys, fall back |
| `probe.js` | `graphicsCard()`: can this browser draw the set? No three.js inside, safe for the first view |
| `loadSet.js` | Loads a GLB and its sidecar JSON; material rules by name prefix; gain, sky, fog |
| `rail.js` | The rail camera: eased moves along a fixed route of stops and waypoints |
| `stops/` | Hand-placed routes, one file per set |
| `walk.js`, `collider.js` | Free walking with collision. Lab page only; the home page never loads them |
| `meter.js` | Frame times over a sliding window |

## Use

```js
import { graphicsCard } from '../three/probe.js';
import { routes } from '../three/stops/index.js';

if (graphicsCard().ok) {
  const { mount } = await import('../three/index.js'); // about 690 KB, 142 KB with brotli: load it after the still
  const set = mount(element, {
    setUrl, sidecarUrl,
    stops: routes.galleries.stops,
    loop: routes.galleries.loop,
    coverAspect: 1440 / 900, // the still's shape, when the still is shown with object-fit: cover
  });
  set.on('stop', ({ id, label, index, count }) => {});
  set.on('move', ({ id }) => {});         // a move has begun towards this stop
  set.on('fallback', ({ reason }) => {}); // 'software' or 'slow': the canvas is hidden, the still stays
  set.on('error', (err) => {});           // the same, for a failed download or a lost context
  set.goTo('door-west');
  set.dispose();
}
```

The element must already show the still. `mount()` adds a canvas over it at opacity 0, loads the set, draws one
frame, then fades the canvas in. `element.dataset.setState` is `loading`, `live`, `still` or `error`.

Keys, while `keyTarget` (default: the element, which gets `tabindex="0"`) has focus: right and down arrows go to
the next stop, left and up to the previous, Home and End to the first and last, 1 to 9 to a stop by number.
With "reduce motion" set, a move is a cut and the fade is instant.

Other options: `start` (first stop), `reducedMotion`, `maxPixelRatio` (default 2), `anisotropy` (default 1),
`fov` (default 60), `label: false` (no live-region label element), `fallback: false` (never give way).

## Routes

A route is an ordered list. An entry with an `id` is a stop; one without is a waypoint the camera passes
through. Positions use the sidecar's axes (Blender, Z up), in metres.

```js
{ id: 'door-west', label: 'West door', position: [-2.2, 10, 1.65], lookAt: [-6.1, 10, 1.75] }
{ id: 'entrance', label: 'Entrance', position: [4.6, 10, 1.65], yaw: -1.5708, fov: 70 }
{ position: [-1.9, 11.9, 1.65] }
```

To place one, open the lab page: `?mode=map` draws a plan with a metre grid and the current route, and
Alt and click in the normal view prints the point under the pointer. With `loop: true` the last stop is next to
the first and travel takes the shorter way round.

## Packing and checking

From `web/scripts`, with `HUB_MEDIA_LOCAL` naming the media folder (outside the repo):

```
node pack-set.mjs --in <set.glb> --name galleries --size 2048,1024 --position-bits 16 --label q16 --keep-original
node shoot-set.mjs --out <folder>            screenshots and frame times of every packed set
node shoot-set.mjs --out <folder> --compare  packed beside unpacked
node shoot-set.mjs --out <folder> --rail     keys, loop, reduced motion, frames caught mid-move
node shoot-set.mjs --out <folder> --embed    first-view weight; still against first live frame
node serve-media.mjs --site ../site/dist     the built site at / and the media folder at /media
```

Pack with `--position-bits 16`. At the packer's default of 14 a poster 1 mm off a wall sinks into it.
