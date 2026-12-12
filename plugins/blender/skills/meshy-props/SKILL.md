---
name: meshy-props
description: Generate prop and character models for a Blender scene with the Meshy MCP server (text-to-3D preview, texture refine, rig) and bring them into a code-built set -- prompts that give film-prop results, checking the untextured shape before paying for textures, 4K PBR textures, saving straight into the project, a credit ledger, placing and scaling, and the rig chain for characters. Use when a set needs a hero prop, organic shape or character that is not worth modelling by hand, or when existing generated props look plastic, cartoonish or low quality. Every Meshy call that costs credits needs the user's yes first.
---

# Meshy props for a Blender set

This skill uses the Meshy MCP server's own tools (`meshy_text_to_3d`, `meshy_text_to_3d_refine`,
`meshy_get_task_status`, `meshy_download_model`, `meshy_rig`, `meshy_check_balance`). It does not need a
live Blender. Never read, print or ask for the Meshy key.

## Cost, and asking first

| Step | Credits |
|---|---|
| Preview (shape only), meshy-7.1 | 20 |
| Refine (textures, 2K or 4K, PBR) | 10 |
| Refine at 8K | 15 |
| Rig (includes walking and running clips) | 5 |

A prop is 30 credits, a rigged character 35. State the count and the total and get a yes before the first
call. `meshy_check_balance` is free. If a create call errors or times out, check the task list before
calling it again: the task may exist and have been charged.

## The order that wastes least

1. **Preview** each prop (run several in the same turn). Ask for `target_formats: ["glb"]` only.
2. **Look at the preview thumbnail** before refining. The shape is what you are paying 20 for; a wrong
   shape with good textures is 10 more wasted.
3. **Refine** with `enable_pbr: true`, `texture_resolution: "4k"` and a `texture_prompt`.
4. **Download** with `save_to` set to the file's place in the project, `include_textures: false` (the GLB
   carries them). A 4K-textured GLB is 50 to 130 MB.
5. **Record** the preview and refine task ids, the file name and the credits in a ledger file beside the
   models, so a model can be re-downloaded or re-textured later without paying for a new shape.

## Prompts

The shape prompt decides most of the result. What worked for film props:

- Say what it is, its period, and its parts in order: "A tall medieval wrought-iron floor candelabrum,
  about 1.8 m high. Three scrolled tripod feet, a twisted square-section iron stem with forged collars,
  seven curling arms in two tiers, each ending in a dished drip pan with a spike holding a thick
  half-burnt tallow candle of a different height".
- End with "Realistic ..., photorealistic film prop". Without it the result drifts toward a game asset.
- Say what must be absent: "No flames", "no plates or cutlery". Flames and glows come out as solid lumps.
- For a figure that will not be rigged (a suit of armour on a stand), describe the pose in full and do not
  ask for a T-pose.

The texture prompt should name materials and their condition, and forbid the usual faults: "dull grey
tarnished steel with fine scratches, dark patina and rust in the recesses ... Not polished chrome, not
shiny"; for food "natural muted colours, matte, no plastic shine, no cartoon saturation".

## Characters

- Preview with `pose_mode: "t-pose"`, refine, then `meshy_rig` with the character's height.
- The rig returns the rigged model plus walking and running clips as URLs; save all three.
- **Hands**: unless the prompt asks for open hands with the fingers spread apart, the fingers come out
  fused into mittens and no finger rig can separate them. Decide before generating whether the character
  must hold or point at anything.
- Lettering, patches and visors on clothing often come out garbled; fix them in the texture, not the mesh.

## Bringing a model into the set

- A GLB imports facing -Y in Blender (glTF +Z forward). Scale by the longest dimension you care about
  (height for a figure, length for a table spread), not by a blanket factor.
- Copies of a prop should share one mesh. Turn and scale the copies, and vary which copy goes where:
  the same prop repeated down a street is the first thing a viewer notices.
- A generated prop reads as plastic next to modelled metal and wood if its textures are 2K or its prompt
  did not ask for realism. Regenerate with the settings above before blaming the lighting.
- Keep generated models out of git: one file can exceed GitHub's 100 MB limit. Keep them in an asset
  folder or a release, with the ledger in the repository.
