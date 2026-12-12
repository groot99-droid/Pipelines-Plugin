# blender

Claude Code plugin for working with a live Blender.

| Piece | What it is |
|---|---|
| `.mcp.json` | Launches the [MCP for Blender](https://github.com/ahujasid/blender-mcp) server (`uvx mcp-for-blender==2.2.6`, the version the skills and tests are checked against) with telemetry disabled, and `blender-addons` (`addon-tools/server.py`) |
| `blender-mcp` | Connect, inspect, script with bpy, verify with screenshots, export |
| `blender-assets` | Choose and import models, textures, HDRIs and generated assets; scale and credit them |
| `blender-film-sets` | Build a set in code to film quality with real geometry: parts, a shared spec, builder sub-agents, a render harness and an assembler |
| `meshy-props` | Generate props and characters with the Meshy MCP server and bring them into a set: cost, prompts, the rig chain, a ledger |
| `blender-polyhaven-library` | The Poly Haven Assets add-on: setup, catalogs, resolution/LOD, troubleshooting |
| `blender-addon-tools` | Named, typed tools for your own Blender add-ons (the `blender-addons` server in `addon-tools/`) |
| `blender-scene-reviewer` | Read-only agent that reviews the open scene |

## Install

```
/plugin marketplace add groot99-droid/Pipelines-Plugin
/plugin install blender@rosw
```

## Setup

1. Install `uv` (official installer).
2. `uvx mcp-for-blender install-addon`, enable **Interface: MCP for Blender** in Blender, then
   **N panel > MCP for Blender > Connect to MCP server**.
3. Install this plugin; its `.mcp.json` registers both servers. API keys for Sketchfab,
   Poly Pizza, Hyper3D, Hunyuan3D, Meshy and Tripo go in the add-on panel or Preferences, never
   in files here.
4. Optional: tools for your own add-ons. With Blender connected, `python addon-tools/server.py list`
   names the add-ons and `python addon-tools/server.py discover <module>` drafts a manifest with every
   tool off; then see the `blender-addon-tools` skill.

The server runs arbitrary Python in Blender. Consider `BLENDER_MCP_SAFE_MODE=1` for untrusted
prompts. The Poly Haven add-on is GPL-3.0 and is not bundled; see NOTICE.
