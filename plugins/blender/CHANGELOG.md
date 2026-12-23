# Changelog

## 0.3.1 (2026-12-22)

- blender-film-sets: `references/many-scenes.md`, on improving hundreds of sets: order of work, the faults seen most,
  how far to trust a vision model, and measured times.

## 0.3.0 (2026-12-12)

- Skill: blender-film-sets. Building a set in code to film quality with real geometry: what to model and with
  which Blender tools, splitting a set into parts with a shared spec, one builder sub-agent per part, a
  render harness, an assembler, an independent critic, and the faults met on a real set. Its `references/`
  hold the working harness, render script, spec and assembler from that set.
- Skill: meshy-props. Generating props and characters with the Meshy MCP server: cost and asking first,
  checking the shape before paying for textures, prompts that give film-prop results, the rig chain, the
  fused-hands trap, a credit ledger, and keeping large models out of git.

- `.mcp.json` pins `mcp-for-blender==2.2.6`; a test ties the pin to the documented version (`efbb3e0`).
- The `blender-addons` server treats a manifest tool with no `enabled` field as off (`0918187`).

## 0.2.0

- Tool names and parameters checked against mcp-for-blender 2.2.6: `look`, `get_scene_info`
  fields, `search_assets` / `import_asset` and `generate_3d` replace the per-source and
  screenshot tools of older releases. `tests/test_tool_names.py` keeps the documents in step.
- `blender-addons` server (`addon-tools/server.py`): named, typed tools for the user's own
  add-ons from a manifest per add-on, `discover` to draft one, and built-in asset-library tools
  (`library_list`, `library_import`) that read the Poly Haven add-on's local library.
  A tool for an extension accepts it from any extension repository (`bl_ext.<repo>.<id>`).
- Skill: blender-addon-tools.

## 0.1.0

- Skills: blender-mcp, blender-assets, blender-polyhaven-library.
- Agent: blender-scene-reviewer (read-only).
- .mcp.json launching `uvx mcp-for-blender` with telemetry disabled.
