---
name: blender-film-sets
description: Build a Blender interior or exterior set in code to film quality with real geometry -- bevelled individual stones and timbers, recessed windows with real leads, cloth simulation, forged metalwork, volumetric fire -- by splitting the set into parts, giving each part to its own builder sub-agent with a shared spec and a render harness, then assembling and judging the whole from fixed cameras. Use when the user asks for a movie-quality, realistic or more detailed set, complains that a scene looks flat, blocky, game-like or made of boxes, or asks for more complex geometry, trim, carving or ornament. Works headless (blender -b) and needs no live Blender connection.
---

# Building a film-quality set in code

Paths start from `${CLAUDE_PLUGIN_ROOT}`. The reference files in
`${CLAUDE_PLUGIN_ROOT}/skills/blender-film-sets/references/` are the working files from a real set (a
gothic great hall, 28 x 14 m, about 14 million triangles in eight parts): `spec_example.py`,
`test_part.py`, `render_views.py` and `assembler_example.py`. Copy and adapt them.

## The failure this skill exists to prevent

A set built fast in code tends to come out as boxes, tubes and flat planes with pictures on them: a
cornice swept along a wall, a house front that is one box with window frames stuck on, a banner that is a
rectangle with an image, a fire that is a card. It looks acceptable in a wide view and fails the moment a
camera comes within a metre. When the user then asks for "more detail", adding more boxes, more
generated props or a better texture does not fix it.

**Tell the user which method you are using before you build**, and what it leaves out. If you take a
shortcut (a texture standing in for shape, a generated prop standing in for modelling), say so when you
take it, not when asked.

## The rule

Everything a camera inside the set can see within 1 m must be real geometry:

| Thing | Not this | This |
|---|---|---|
| Stone wall | A plane with a brick or ashlar texture | Individual coursed stones of varying length and height, each with rounded arrises, its own face plane and tilt, chips, recessed mortar; a few cracked or replaced |
| Timber | A box | A lofted member with stopped chamfers, hewn undulation, shakes cut as real grooves, pegs at the joints, a little sag |
| Window | A hole with a glass plane | A splayed reveal of separate stones through the wall thickness, moulded jambs, tracery, raised lead cames around separately tilted panes, iron bars, a sloping sill |
| Floor | A plane with a tile texture | Separate slabs with worn edges, dished tops, real joints with dirt set below, a worn path, strewn material as instances |
| Cloth | A rectangle with an image | A cloth simulation pinned at its real fixings, solidified, with cut damage, fringe as strands, on a real pole or rod with rings |
| Metal | Thin rods and discs | Forged sections with scrolls, rivets, interlocked chain links, dented rims; candles burnt to different heights with wax runs |
| Fire | Cards with a flame image | A baked gas simulation (or a shaped volume) with blackbody emission, embers, and a light for what it throws into the room |
| Mouldings | A swept 2D outline with square ends | Separate lengths with mitres and returns, stopping correctly at openings |

Use what Blender has: bmesh, the bevel, subdivision, solidify, array, boolean, displace, screw and weld
modifiers, curves with bevel profiles, geometry nodes for scatter, cloth and gas simulation, instancing.
Fine relief below about a centimetre (tooling, pitting, weave, grain) can stay in the material as bump.

Repeated elements must differ: seed each one (size, wear, rotation, damage). Check a contact sheet for
the same prop or the same texture state repeated side by side before showing the user anything.

## Split the set into parts

1. Write a shared `spec.py` first (`spec_example.py`): every measurement, the coordinate convention, the
   cameras, the look brief in words, and an `OWNS` table saying exactly which part owns what. Give each
   part an envelope and say where interfaces are (for example: masonry cuts a rough opening 0.25 m larger
   than the clear window, and the windows part owns everything inside it).
2. One file per part with `build(col, spec)`, `TEST_VIEWS` (a wide, a medium and a close-up within 1 m)
   and optionally `LIGHTS` for the light its flames cast. Object names carry the part's prefix. `build()`
   must be deterministic and must not reset or save the scene.
3. One builder sub-agent per part, all at once, each told: its scope, the files to read, the rules above,
   the test command, and to judge its own renders hard and iterate (four rounds is normal). Ask each to
   report what is still weak and what the other parts need to know (sizes, positions, clearances).
4. An assembler (`assembler_example.py`) imports every part into one scene and adds only what no part
   owns: props, the lights for each part's `LIGHTS`, moonlight, haze, cameras, render defaults.

A part of a hall built this way is 1 to 2.6 million triangles and builds in 5 to 90 seconds.

## Test and judge by looking

- `test_part.py` builds one part alone under a neutral rig and renders its `TEST_VIEWS`. Keep these small
  (640 x 360, 24 samples) and cap the render threads: eight builders on a 14-core PC starved each other
  until single views took 40 minutes. Three or four builders at a time is the practical limit on a
  laptop, or cap each at 3 to 4 threads.
- Assemble early, with whichever parts exist. The clashes only show in the assembly. Seen on the hall:
  banners hung on the piers passed through the roof trusses; pier capitals and roof corbels were in the
  same place; a door arch ran into the gallery joists; a stair crossed a pier.
- `render_views.py` renders named cameras to stills and skips ones already done. Have close-up cameras for
  every part, and re-aim them when parts move: a camera left pointing at where something used to be
  proves nothing.
- Use an independent critic: a sub-agent given only the renders and the look brief, not your reasoning.
  The builder marking its own work is how untextured beams and stacked chairs reach the user.
- A part tested alone looks different in the set. Colour and value especially: stone that looked right
  alone read as a pale game wall once assembled. Judge look in the assembly.

## Faults that cost time, and their cause

- **Cloth vanished into a wall.** The temporary collider's front face normal pointed into the wall; the
  solver treats the normal side as outside. Check evaluated world bounds of every cloth after baking.
- **Renders written to the drive root.** A relative `render.filepath` without `//` is not relative to the
  working directory. Resolve to an absolute path first.
- **Props floating.** Real flagstone tops sit a few millimetres below the nominal floor. Sink furniture
  about a centimetre.
- **A washed-out fire.** The key light for the fire was placed inside the firebox. Put it in front of the
  hearth; keep only small lamps inside.
- **Dead black glass at night.** Leaded glass that passes shadow rays needs some light outside on every
  side that has windows, not only the moon side.
- **Milky orange fog.** A haze volume density of 0.012 over a 28 m hall was three times too much; 0.004
  gives depth without hiding the far wall.
- **Instanced scatter.** Straw and rushes as face instances add millions of render-time faces. Do not
  join, apply or unparent the carrier and its child.
- **Generated props beside real geometry.** A generated prop that looked fine among boxes looks plastic
  beside modelled pewter and oak. Regenerate it with a photoreal prompt and 4K textures, or model it.

## Running Blender headless

- On the user's own PC never use `--factory-startup` against their real profile (it has wiped installed
  wheels). Isolate with the `BLENDER_USER_RESOURCES` environment variable pointing at an empty folder.
- Never stop Blender by a process-name pattern: it also ends the MCP bridge. Stop your own process by PID.
- For a rented GPU box, see the vast plugin's `vast-gpu` skill and its `references/long-jobs.md` and
  `references/incidents.md`.
- For a pass over more than about ten sets, read `references/many-scenes.md` first: the order of work, the common
  faults and measured times.
