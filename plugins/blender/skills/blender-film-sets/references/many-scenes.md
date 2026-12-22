# Improving many scenes at once

Read this before a pass over more than about ten sets. Written after a December 2026 run over about 400 scenes in three
projects. For the rented boxes themselves, see the vast plugin's `references/incidents.md`.

## Order of work

1. **Count what exists** from the saved files, not from notes: scene file, stills, date of the last run.
2. **Look at stills before writing code.** Sort scenes by how many of their stills are faulty.
3. **Fix the family, not the scene.** Scenes that share a build script share its faults, so one fix can clear a dozen.
4. **Render cheap, look, then render final.** First stills at 128 samples. Full-quality stills only for scenes that pass.
5. **Leave fly-throughs and walkable bakes until the set is accepted.** Every later change makes them stale.

**More samples do not fix a scene.** A placeholder box stays a placeholder box at 384 samples.

## Faults seen most (2,138 final stills, 1,007 rejected by a vision model)

| Fault | Stills | Usual fix |
|---|---|---|
| Plain untextured shapes standing in for objects | 694 | Use a library model or model the object; check the material was assigned |
| Dark or black frame | 353 | Check the camera is not inside a wall and the lights reach it. All 93 top-down plan stills were rejected as black, which points to the plan render itself |
| One blank surface fills the view | 277 | Move the camera; close-up cameras are the usual cause |
| Brick, tile or plank pattern wrong | 73 | Set the real-world scale; check for a diamond pattern on angled faces |
| Floating or passing through | 66 | Run the support check, then look |
| Pink | 36 | A texture path is missing |

A still can carry more than one fault.

## A vision model as first filter

- Qwen 3.8 27B on one 24 GB card took about 5 seconds a still.
- In a sample, about 70 to 78% of its rejections were real faults, and about 1 in 6 stills it accepted hid one.
- So it sorts the work; it does not accept a scene. A person, or a reviewer that sees only the stills and the brief, does.
- Open coding models were not good enough to write scene geometry.

## Traps

- **The improve step was skipped** because its output already existed. After a code change, remove or version the old
  output, and check the date of one result before queuing the rest.
- **A reviewer needs a new still.** Fixes were reported as done from the code alone and were still wrong in the render.
- **"Much better" is not "ready".** Keep both words in reports, and list what is left.
- Rebuild from code whenever possible, and keep the code, inputs and models off the render box as well as on it.

## Measured times, one RTX 3090

| Job | Time |
|---|---|
| Fly-through, 480 to 657 frames, 1280x720, 48 samples | 29 to 71 minutes; large exteriors took far longer |
| Walkable model (prepare, bake, pack), 13 scenes | 13 to 41 minutes, average 23; 8 to 82 MB each |
| Vision check | about 5 seconds a still |
