# three: the live set

A viewer for walkable sets whose light is baked into their textures. It draws them unlit, in sRGB, with no
tone mapping, as the first walk viewer did.

| File | What it does |
|---|---|
| `index.js` | `mount()`: the whole thing for the shell. Canvas over a still, rail camera, keys, fall back |
| `probe.js` | `graphicsCard()`: can this browser draw the set? No three.js inside, safe for the first view |
| `loadSet.js` | Loads a GLB and its sidecar JSON; material rules by name prefix; gain, sky, fog |
| `rail.js` | The rail camera: eased moves along a fixed route of stops and waypoints |
| `stops/` | Hand-placed routes, one file per set: a line of stops (galleries) or a map with links (ten_bells) |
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

From `mount()` until the set has passed its speed test, gives way, fails or is disposed of, the page carries
`<html data-quiet="set">`. The logo in the header reads it: it holds still and gives its WebGL context back
(`components/brand/morph/README.md`). While the page has its loading screen up (`<html data-cover>`), the set draws
nothing after its first frame, and the speed test waits.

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

A room is not a corridor. A route may be a small map instead of a line: name the waypoints and add `links`,
a list of pairs that have clear floor between them. A move then takes the shortest way along the links. A
new choice in the middle of a move never leaves the curve the camera is on: it runs on to the next node,
slows to a halt there, and a fresh move starts from that node. So every curve the camera can be on starts at
a node at rest, and all of them can be checked beforehand. `seconds` bounds
how long a move takes, `ease: 'gentle'` lowers its top speed, and `level: true` turns the camera by heading
and tilt only, so the horizon never rolls. `stops/ten_bells.js` is one:

```js
stops: [{ id: 'open', ... }, { id: 'scenes', ..., anchor: [5.2, -1.9, 2.72] }, { name: 'aisle', position: [...] }],
links: [['open', 'aisle'], ['aisle', 'scenes']],
seconds: [2, 4],
```

Pass `links`, `seconds`, `ease` and `level` to `mount()` with the stops. `set.plan(from, to)` gives a move as points
without making it. A stop's `anchor` is the thing in the room its mark sits on; the home page projects it to
the screen every frame (`components/home/HomeSetLive.astro`).

Check a route before trusting it. From `web/scripts`:

```
node shoot-home.mjs --explore views.json --plan --out <folder>    an obstacle plan of the floor, 10 cm cells
node shoot-home.mjs --explore views.json --sweep --out <folder>   every move between two stops against the set
```

The sweep walks each move 2 cm at a time, from every stop and every waypoint to every stop, and fails it if
anything is within 0.3 m of the eye, or anything taller than 0.3 m stands on the floor under the camera or
0.2 m to either side. It also runs three lines that do go through a table, a post and the bar, which must
fail. `--monkey 150` then makes moves and cuts them short for 150 s and tests every place the camera went.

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
node shoot-home.mjs --home --out <folder>    the home page: still, stops, moves, keys, frame times (see its header)
```

The pages read the set from `PUBLIC_MEDIA_BASE` at build time and fall back to `/media` on the site's own
address. A build made without it, put on a host that serves no `/media`, asks that host for the model, gets a
404 and keeps the still: no request reaches the media host and no canvas is shown.

The Ten Bells is mended as it is packed. Its bake left black shards on the tables and black prints on the floor;
`scripts/sets/ten_bells.clean.json` names each place and what is done there:

```
node pack-set.mjs --in <ten_bells.glb> --name ten_bells --size 2048,1024 --position-bits 16 --label q16c --clean sets/ten_bells.clean.json
```

A step that finds nothing, or that would change anything outside the named boxes, stops the run. A new source file needs its
places measured again. After packing, put the new byte counts in `components/sets.ts` and re-shoot the still (`shoot-home.mjs --stills`).

Pack with `--position-bits 16`. At the packer's default of 14 a poster 1 mm off a wall sinks into it.
