# CLAUDE.md — ROSW

## What this repo is

A single repo holding multiple tools, each in its own folder. A tool folder is
self-contained: its code, its data, and its docs live together, so a tool can be
read, run, or removed without untangling it from the others.

Where a tool's skills and agents live depends on how the tool is used:

- **creative-writing** is used from this repo, so its skills and agents live once,
  at the repo root under `.claude/`. They load whenever this repo is your working
  directory.
- **studio** is used from this repo too, for the same reason: it writes into a
  vault that lives here. Its skill is under `.claude/`.
- **ui-design** is a Claude Code plugin, published on its own. A plugin is copied
  into a cache when it is installed and cannot reach outside its own folder, so its
  skills and agents live inside it, in `plugins/ui-design/`, not under `.claude/`.
  The other plugins under `plugins/` (blender, reach, udgt, video-editor, audio,
  graphic-design, vast) are built the same way.
- **The repo root is also a plugin**, `rosw` (`.claude-plugin/plugin.json`): it
  points at the `.claude/` skills and agents and registers the brushes MCP server.
  Those skills read and write this checkout's folders, so they work only from a
  clone of this repo.

## Layout

```
INDEX.md             generated index of the tools, skills and agents
ROADMAP.md           the 2026-10-30 audit and expansion roadmap, each item marked with its status
.claude/skills/      creative-writing-pipeline, chunk-tag-backfill, studio-pipeline,
                     higgsfield-library-sync, render-pipeline, sound-library,
                     reach-research, reach-references, blender-gemini, brush-library,
                     brush-tag-backfill, brush-designer, session-review (with its
                     session_scan.py and tests/; state in the git-ignored .claude/session-review/),
                     notebooklm-brief (with its brief.py and tests/)
.claude/agents/      creative-writing-{chunk-tagger,drafter,librarian-native},
                     brush-{tagger,librarian-native}
.claude/commands/    studio-status
.claude/hooks/       vault_guard.py (PreToolUse: asks before a Write or Edit of an original work,
                     refuses one into a studio vault note or gate) and its tests/;
                     settings.json registers it
.mcp.json            the gemini MCP server Claude calls to reach Blender (blender-gemini), the
                     brushes MCP server (brushes/pipeline/mcp_server.py), and the vast server
                     (plugins/vast/server/server.py, keys from ~/.rosw/keys.env, files in studio/pipeline/runs)
blender-addons/      manifests/ (tools for the author's own Blender add-ons, read by the blender
                     plugin's addon-tools server), sources.json, build_manifests.py, tests/
blender-gemini/      install.py (registers the Blender MCP server with the Gemini CLI,
                     and checks the chain), tests/, README.md
creative-writing/    the creative-writing tool
  vault/             the Obsidian vault — the 64 works of 00_INDEX.md (59 of them
                     `origin: original`, the author's verbatim text), the works the
                     pipeline has made since, annotations, chunk tags, craft notes,
                     idea library, and the vault's own search tooling
  pipeline/          the checkpointed pipeline that writes into that vault
studio/              the studio tool
  vault/             a second Obsidian vault — one note per made thing, the brand
                     gates, and the vault's own CLAUDE.md and SCHEMA.md
  pipeline/          spec.yaml, the bookkeeper, the note and gate writers, the compute
                     gate, the Meshy and ComfyUI clients, bpy/ (the assemble-3d steps),
                     glb_inspect.py, and their tests
  hub/               the desk: a loopback server and page over the vault and the runs,
                     and the Windows launcher
  assets/            what runs keep, by project, kind and slug. Not versioned
  library/           the generations library: every Higgsfield generation in catalog.json,
                     thumbnails, a page over them, and library.py; originals under files/
                     are downloaded on request and not versioned
  docs/              what was carried from Creative-Headquarters, and how
writing-museum/      the Writing Museum: a walkable 3D museum of the creative-writing vault,
  build/             works.py (a work as passage panels), mapping.json, layout.py, library.py,
                     build_museum.py, and their tests
  data/              scenes/<id>.json (one per scene-3d run), the built manifest + layout,
                     and library.json (every work and scene, for the explore page)
  web/, assets/      the viewer (copied from Earth_Worldbuild/_Museum), the library page
                     (explore.html, this museum's own) and the CC0 textures
  tools/             walk_test.mjs: the browser walk-through
films/              finished films made with the video editor, one folder per film: cut list, finishing
                     pass (finish.py), narration script and subtitles; media goes to a GitHub release
sound-library/       the author's sound effects: catalog.json (versioned), library.py (ingest,
                     search, fetch, verify), listen.py (a sound as a report and pictures Claude can
                     read), resound.py (break sounds apart and rebuild them by catalog id, through the
                     audio plugin's `au resound`), tests/; files/ holds the WAVs, .listen/ the
                     reports and rebuilt/ the derived sounds and cut lists, none versioned
brushes/             the brush tool: the Procreate brush library (library/, originals through Git LFS),
                     the catalog built from it (catalog/), a search engine and Obsidian vault
                     (vault/), the pipeline scripts (pipeline/: codec, ingest, previews, notes, MCP
                     and app servers), and the designer app (app/); its own README.md and
                     docs/CONTRACTS.md, the frozen contract the tests check the code against
agent-reach/         the reach base: Agent Reach imported whole (git subtree): a Python package and
                     CLI (agent-reach) that installs, checks (doctor) and configures read access to
                     15 internet platforms; its own CLAUDE.md, tests/ and TOOLSETS.md
docs/                HTML pages describing each tool, and setup_keys.py (a localhost-only
                     helper that saves API keys to ~/.rosw/keys.env)
.claude-plugin/      plugin.json (the repo root as the `rosw` plugin) and marketplace.json
                     (lists rosw and every plugin under plugins/)
plugins/ui-design/   the ui-design plugin: the plugin root, and the whole of what is published
  .claude-plugin/    plugin.json and marketplace.json
  skills/            ui-design-catalog, ui-design-catalog-refresh, ui-design-multipart
  agents/            ui-design-{catalog-reviewer,search-part,page-reviewer}
  commands/          ui-design-verify
  spec.yaml          the declared contract; validate-contract.py enforces it
  INDEX.md           generated: the catalog's own vocabulary, data files, references
  ROUTER.md          which mode, domain and query; what to do when a match looks wrong
  catalog/           data/ and scripts/ — the search catalog, stdlib only
  maintenance/       validators, relevance gate, refresh scripts, verify.py
  references/        prose the ui-design-catalog skill reads on demand
  README.md, LICENSE, NOTICE, CHANGELOG.md, SOURCE-RESEARCH.md, .gitignore, .gitattributes
plugins/udgt/        the udgt plugin (UI, Dataset & Gameplay Teardown): engine/udgt.py (stdlib),
                     explorer/ (the page template), profiles/schema.json, skills
                     udgt-{teardown,consult,field-research}, agents udgt-{chapter-analyst,citation-checker},
                     tests/
teardowns/           one folder per torn-down game: profile.json, teardown.json (generated), answers.json
                     (the owner's words), chapters/; explorer/ is built and not versioned
plugins/blender/     the blender plugin: .mcp.json (uvx mcp-for-blender, telemetry off, and the
                     blender-addons server in addon-tools/), skills
                     blender-{mcp,assets,polyhaven-library,addon-tools,film-sets} and meshy-props, agent blender-scene-reviewer, tests/
plugins/reach/       the reach plugin: reach-setup, reach-connect and a verbatim copy of the engine's agent-reach
                     skill; command reach-doctor
plugins/graphic-design/ the graphic-design plugin: catalog/ (CSV tables, search.py, preflight.py, svg_lint.py, render.py,
                     _build_data.py, tests/), skills graphic-design-catalog, vector-mark, print-preflight, tool-router,
                     agents print-preflight-reviewer and brand-consistency-reviewer
plugins/video-editor/ the video-editor plugin: bin/ve.py (launcher), src/videoeditor/ (the `ve` CLI),
                     skills video-editor and manim-video, agent video-editor-render-qa, command
                     ve-doctor, hooks/publish_guard.py (a real send needs a dry run first), tests/,
                     UNVERIFIED.md
plugins/audio/       the audio plugin: bin/au.py (launcher), src/audiotools/ (the `au` CLI: separate, tune,
                     compose, resound, vocal, repair, follow, mix, doctor), skill audio with references/music.md (field notes),
                     command au-doctor, tests/, UNVERIFIED.md
plugins/vast/        the vast plugin: server/ (the `vast` MCP server, stdlib: Vast.ai API, ssh/scp, ledger),
                     limits.json (biweekly price-band hour budgets), recipes.json, scripts/boxq.py (job queue and
                     resource guard to run on the box), skill vast-gpu,
                     command vast-status, tests/, UNVERIFIED.md
.github/workflows/   verify.yml: CI for the whole repo (see "Working on the ui-design plugin");
                     pages.yml: publishes docs/ and the Writing Museum to GitHub Pages from main
```

**Paths in the creative-writing and studio skills and agents are relative to this
repo root**, which is the working directory. Vault-relative paths (as
`vault_search.py` reports and accepts them, e.g. `03_Stories/06_Melting_Away.md`)
need a `creative-writing/vault/` prefix before you Read or Write them. A studio
note's path (e.g. `aurora/ui/console.md`) is relative to `studio/vault/`.

**Paths in the ui-design skills and agents start from `${CLAUDE_PLUGIN_ROOT}`**, the
plugin's install directory, never from the working directory: once installed, the
working directory is someone else's project. Claude Code substitutes the variable in
the Markdown body of a skill or agent, but not in frontmatter, so no `description`
may contain it. `validate-contract.py` enforces both, and fails on any hard-coded
`ui-design/` path, `.claude/` path or mention of this repo in a skill, agent or doc.

## Creative writing is governed by the vault's own CLAUDE.md

**`creative-writing/vault/CLAUDE.md` is authoritative** for anything that writes
creative prose: the four style modes and their sentence- and structure-level
rules, the anti-style do-not list, the frontmatter schema, the ethical-restraint
precedent, and the rule that the works marked `origin: original` (59 of the 64 in
`00_INDEX.md`) are the author's verbatim text and are **not** to be edited. Read it in full before writing or
revising any creative material — this file does not summarize or replace it, and
`creative-writing/pipeline/spec.yaml` points back to it too.

Do not duplicate its rules here. If the writing rules change, they change there.

## Working on the creative-writing tool

- Search the vault: `python creative-writing/vault/tools/vault_search.py search "<query>"`.
  It resolves the vault and its index from its own location, so it runs from
  anywhere. Re-index after any content or frontmatter change:
  `python creative-writing/vault/tools/vault_search.py index`.
- Develop a new work: use the `creative-writing-pipeline` skill, or the
  standalone `python creative-writing/pipeline/run_pipeline.py`. Both read
  `creative-writing/pipeline/spec.yaml` as their single source of truth.
- The pipeline's `vault_integration` stage only writes to the vault with an
  explicit `--confirm`; without it, it prints a dry-run preview. Keep it that way.
- **Plot logic.** Story outlines carry a causal ledger (but / therefore, never
  and-then) that `creative-writing/pipeline/plot_logic.py` checks; a **register**
  (`liminal`, `psychedelic`, `cosmic`) overlays a mode. The rules live in
  `creative-writing/vault/CLAUDE.md` ("Plot logic"), their machine-readable form in
  `spec.yaml` (`plot_logic:`, `registers:`), and the reasoning and worked examples in
  `creative-writing/vault/_Craft/`. Run the tests after touching any of them:
  `python -m unittest discover -s creative-writing/pipeline/tests`. They check every
  ledger in `_Craft/` against its declared verdict and every quotation in it against
  the vault, so editing a craft note can fail them; that is the point.
- `_Craft/` notes are analysis written with Claude, not the author's prose. Do not
  present them as the author's voice, and do not edit the originals to fit them.
- **Keys live outside the repo**, in `~/.rosw/keys.env` (or `ROSW_KEYS_FILE`).
  `python docs/setup_keys.py` writes it from a local page; `llm.py` reads it, and still
  reads a legacy `creative-writing/pipeline/.env` if one exists (`--migrate` moves it).
  Never commit a key, never echo its value, and never let a test print os.environ: the
  tests in `creative-writing/pipeline/tests/test_llm_keys.py` and `docs/tests/` point both
  locations at temp files and compare names, not values.

## The studio is governed by its vault's own CLAUDE.md

**`studio/vault/CLAUDE.md` is authoritative** for anything that makes a thing
through the studio or writes a note into that vault: the six stages, the ladder
that resolves a constraint, the attestation, parking, the refusals, and the rule
that a brand gate is the author's and is never generated. Read it in full before
running or changing a pipeline. `studio/pipeline/spec.yaml` is its
machine-readable form and points back to it.

Do not duplicate its rules here. The two vaults are separate: nothing in the
studio writes `creative-writing/vault/`, and nothing reads it except the one work
the author names at a `scene-3d` intake, through `writing-museum/build/`.

## Working on the studio tool

- Make something: use the `studio-pipeline` skill. There is no standalone script;
  the tools a stage calls exist only inside a live session.
- `studio/pipeline/spec.yaml` is the single source of truth for the pipelines, the
  stages, the gates and the refusals. `studio_run.py` reads stage order, outputs,
  checks and confirmation rules from it; nothing about a particular stage or
  pipeline is written into the code. Read it before changing either.
- `studio_run.py` is a bookkeeper. It never calls a model or a tool. When it
  refuses, fix what it names. Never edit a run's `state.json` by hand.
- **Every write into `studio/vault/` goes through `content_md.py`**: `plan`
  previews and writes nothing to the vault, `apply` without `--confirm` is a dry
  run, and `apply --confirm` still refuses unless the author's go-ahead was
  recorded after the plan was made. Keep it that way. Never write a note there
  with Write or Edit.
- `studio/vault/_Context/brand/` holds the brand gates and `tokens.json`. They
  are the author's. A gate is written only by a `brand-gate` run, through
  `studio/pipeline/gate_md.py`, after the author has seen the whole file.
  Anything else there is proposed as a diff, never written.
- `plugins/ui-design/` is read-only from the studio. The `ui-direction` pipeline
  runs its scripts and changes nothing in it.
- **A run keeps a file only through `studio_run.py keep`**, after the execute
  go-ahead, into `studio/assets/<project>/<kind>/<slug>/` (not versioned). A note
  lists what was kept under `artifacts`, by that path, and never a link. A
  connector's result is downloaded into the run folder during execute.
- A pipeline that runs through a connector lists every tool it may call under
  `connector: tools` in the spec, and calls no other; `connectors: never` still
  holds. A `local-compute` pipeline names a `workload:` class from
  `studio/pipeline/machine.yaml`, and execute is not marked done without a live
  token from `compute_gate.py` consumed by the run. `mint` writes nothing on a
  DENY; the token lives under `runs/`.
- **The hub** (`studio/hub/serve.py`) binds 127.0.0.1, serves only its own folder
  and a few JSON routes over the vault and the runs, and writes nothing but a new
  run through the bookkeeper. It links to the Writing Museum's library and viewer
  on the museum's own server (`/api/museum`, `--museum-port`) and never serves or
  reads the museum's files beyond whether `library.json` exists. Its stylesheet holds no literal value: every colour,
  size and font is a custom property set from `tokens.json` at load, and
  `studio/pipeline/tests/test_hub.py` refuses a literal. `studio/vault/tools/vault_index.py` is
  the index it searches; it carries no note bodies and is not versioned.
- **The generations library** (`studio/library/`) catalogues the author's Higgsfield
  history. It is not a run: the `higgsfield-library-sync` skill only browses the
  history (no generate tool), and `library.py` writes `catalog.json`, `thumbs/` and the
  git-ignored `files/`, nothing else. Never commit an original, and never keep a link
  to an uploaded input. Tests: `python -m unittest discover -s studio/library/tests`.
- **3D assets** are two pipelines run in order: `asset-3d` (Meshy, `class: spend`) and
  `assemble-3d` (Blender, `local-compute`, `render_3d_cpu`). `studio/pipeline/meshy_client.py`
  is a dry run unless given `--confirm`, posts only at a run's execute stage after its go-ahead,
  records every task in the run's `meshy_tasks.json` (and never a signed link), and reuses a
  recorded task rather than paying twice. Its key is `MESHY_API_KEY` in `~/.rosw/keys.env`;
  the same key rules as above apply. `studio/pipeline/bpy/assemble_plan.py` turns a layout
  into one bpy snippet per step; `bpy/assemble.py` runs them headless, and the live branch
  sends the same snippets through the Blender MCP server (they pass its safe mode).
  `glb_inspect.py` checks a model against a budget. `assemble-3d` accepts only `.glb`/`.gltf`, and its
  live-branch tool names in `spec.yaml` are those of `mcp-for-blender` 2.2.6; they have not been reconciled
  with the official `mcp__Blender__*` server (not checked in a live session), so treat them as unverified. Tests use a fake Meshy and skip the
  Blender run unless `blender` is on PATH or `ROSW_BPY_PYTHON` names a Python with `bpy`.
- **ComfyUI 3D** (`studio/pipeline/comfy_client.py`, workflow in `studio/pipeline/comfy/workflows/`): one image to a
  textured 3D model with Trellis 2 or Pixal3D through a ComfyUI server (`COMFY_URL`, default `http://127.0.0.1:8188`).
  `check` audits the server's node classes and model files against the workflow; `plan` prints the changes and sends
  nothing; `run` is a dry run unless `--confirm`, and writes only to `--out` with a `comfy_tasks.json` ledger (image
  sha256, never a path or a link). A server on another machine needs `--allow-remote` and https, because the image is
  sent to it. These models need a CUDA GPU and `machine.yaml` describes a laptop without one, so `COMFY_URL` has to name
  a GPU machine; the compute gate describes this machine and is not consulted. In the studio it is the `remote` branch
  of `asset-3d` (image to 3D only): the GPU is rented through the vast plugin after the execute go-ahead, ComfyUI is
  reached through the plugin's ssh tunnel on 127.0.0.1 (so no `--allow-remote`), and the run claims the rental with
  `studio_run.py lease`. The `BINDINGS` in the client name the workflow's node ids and are checked on load; re-export the
  workflow and update them together. The client's own tests use a fake server; `run` has since built 459 props
  against a real ComfyUI v0.46.2 on a rented RTX 5090 (2026-11-21 to 23).
  Tests: `python -m unittest discover -s studio/pipeline/tests -p "test_comfy_client.py"`.
- **Many props at once** (`studio/pipeline/comfy_batch.py`, post-process `studio/pipeline/bpy/prop_postfix.py`): a
  resumable batch over a requests file, one worker per ComfyUI server, writing a per-game ledger
  (`games/<game>/assets/models.json` by default) and one GLB per prop decimated to a triangle budget and scaled to
  `size_m`. `run` is a dry run unless `--confirm`; `finalize` records the rest as `not_built` and never touches an
  image. It is outside the studio's stages, like the client. Before a long batch read
  `plugins/vast/skills/vast-gpu/references/comfy-batch.md` (servers per GPU, disk, tunnels, false failures, the
  deadline). Tests: `python -m unittest discover -s studio/pipeline/tests -p "test_comfy_batch.py"`.
- The studio makes no brush file itself. Its `brush` pipeline (not yet
  implemented) will run through `brushes/`, the brush tool at the repo root.
- Run the tests after touching the spec, a gate, `tokens.json`, `SCHEMA.md`, the
  vault's `CLAUDE.md`, the skill or either script:
  `python -m unittest discover -s studio/pipeline/tests`. They run against
  temporary folders, and they check that the spec, the gate folder, the documents
  and the skill agree with one another, so editing a document can fail them; that
  is the point.
- A pipeline is entered by choice. Nothing here can stop a tool being called
  outside one, and the documents say so. Do not describe the studio as enforcing
  more than it does.

## Working on the Writing Museum

`writing-museum/` is the engine and the data of a walkable 3D museum of the
creative-writing vault, fashioned after the Chronicle Museum in the author's
`Earth_Worldbuild` repo (its viewer and layout builder were copied; `writing-museum/README.md`
lists what changed). One room per work; the work's passages hang as verbatim text
panels cited by vault path and lines.

- A scene is made only through the studio's `scene-3d` pipeline
  (`studio/pipeline/spec.yaml`), which writes `writing-museum/data/scenes/<id>.json`
  at execute and leaves a note at `studio/vault/<project>/3d/<id>.md`. Do not write
  a scene spec by hand.
- `build/mapping.json` is a reference table, never binding: a run records which of
  its rows it took and why. `build_museum.py propose <vault-path>` prints that.
- Build: `python writing-museum/build/build_museum.py build` (`--lint` writes
  nothing). Walk it: `node writing-museum/tools/walk_test.mjs` (Playwright and
  Chromium; output under `writing-museum/tools/out/`, git-ignored). View it:
  `python -m http.server 8768 --directory writing-museum`, then `/web/index.html`.
- **The library** (`web/explore.html`) is the flat page beside the viewer: every work
  of the vault read passage by passage, and every scene with its colours and sources.
  It reads only `data/library.json`, which `build` writes from the whole vault through
  `build/library.py`. After a vault or scene change, rebuild; the walk test's
  `library_page` case checks the page against that file.
- **On the web.** `.github/workflows/pages.yml` publishes `docs/` at the site root and
  this folder's `web/`, `data/` and `assets/` under `museum/` to GitHub Pages on every
  push to `main`, rebuilding the museum from the vault first. The site is
  `https://groot99-droid.github.io/Pipelines-Plugin/`; the museum's pages use only
  relative paths, so they must keep working under that `museum/` prefix. Nothing else
  in the repo is published by it. The workflow tries to set the repository's Pages
  source to GitHub Actions, but its token cannot (HTTP 403), so the owner sets it once in
  Settings > Pages; until then the workflow warns and skips the deploy, and a "deploy from
  a branch" source publishes `docs/` alone and drops `museum/`.
- Tests: `python -m unittest discover -s writing-museum/build/tests`. They run on a
  temporary vault, and read the real one only to check the ten-work path.
- It reads `creative-writing/vault/` and never writes it. Every work stays as written;
  the transcription header above a work's text is left off its panels.
- `web/` stays the Chronicle Museum's viewer with the edits the README lists. Bring a
  fix from that repo over as a copy, and note it there.

## Working on the sound library

`sound-library/` catalogues the author's own sound effects. `catalog.json` is versioned;
the WAVs are not (`sound-library/files/` is git-ignored) and live as zips attached to
GitHub Releases of this repo, from which `library.py fetch` downloads a file and checks
its sha256 before placing it. The `sound-library` skill drives it from a session.

- Add sounds only through `python sound-library/library.py ingest <zips> --release <tag>`;
  never edit `catalog.json` by hand and never commit anything under `files/`. Zips an
  author uploads are untrusted data: copy them to the scratchpad and run Python with `-I`.
- Names are the author's, verbatim. The id and the file name are derived from them.
- The catalog holds no link and no path; the tests check that. It is public once pushed.
- `listen.py` is how Claude hears a sound: a report (loudness, silences, envelope, onsets), a
  spectrogram and waveform to Read, and with `--transcribe` a transcript. It needs ffmpeg; faster-whisper
  is optional and lazy-imported. It writes only under `.listen/` (or `--out`) and sends nothing anywhere;
  the hosted routes in the README (Gemini, Adobe) do, so offer them only for sounds the author agrees to send.
- `resound.py` reads originals and never writes them: broken pieces, rebuilt sounds, cut lists and pictures go to
  `sound-library/rebuilt/` (git-ignored). Each slice of a cut list names its source's id and sha256, checked
  against the catalog before a render. It needs numpy and imports `au resound` from
  `plugins/audio/src`; the plugin side takes file paths only and must not name the catalog.
- `library.py` and `listen.py` are stdlib only; tests on temporary folders:
  `python -m unittest discover -s sound-library/tests`.

## Working on the blender plugin

`plugins/blender/` is a plugin like ui-design: paths in its skills and agents start from
`${CLAUDE_PLUGIN_ROOT}`, and nothing in it names this repo or `.claude/`. It bundles no
third-party code: `mcp-for-blender` (MIT) is fetched by `uvx` at run time, and the Poly Haven
Assets add-on (GPL-3.0) is only described, never copied. Keep `DISABLE_TELEMETRY=true` in
`.mcp.json`, and never write an API key anywhere in the plugin (names of the
`BLENDERMCP_*` variables only). Tool names in the skills must match the server's; check them
against `server.py` of the version you document, and update `SERVER_TOOLS` in
`plugins/blender/tests/test_tool_names.py` with them.

- `addon-tools/server.py` (stdlib) is the `blender-addons` MCP server: named tools for the author's
  own add-ons, from one manifest per add-on in `BLENDER_ADDON_TOOLS_DIR` (default
  `~/.blender-addon-tools/`, outside this repo). Arguments are type-checked and reach Blender as a
  JSON literal, never as code. `discover` drafts a manifest with every tool off and never
  overwrites; only the author enables a tool, after seeing it. Do not write a manifest unasked.
- Discovery needs the author's Blender, which this repo's cloud sessions cannot see unless the
  author connects their clone through Remote Control.
- Tests: `python -m unittest discover -s plugins/blender/tests` (a fake add-on socket, no Blender).
- `blender-addons/` (repo root, not in the plugin) holds the manifests for the add-ons the author
  listed on 2026-10-29. Every tool ships disabled; the author enables each one after calling it in their
  own Blender, by adding its name to `ENABLED` in `build_manifests.py` (empty until then), so a rebuild never
  changes a choice. Keep tools off unless the author enables them. They were drafted with
  `build_manifests.py` from each add-on's zip on extensions.blender.org, which is read with `ast` and
  never run. They are unverified against the author's install until a tool has been called there.
  Change a tool through `CURATED`, `NAMES` or `OVERRIDES` in that script and rebuild, not by editing
  the JSON. Nothing in the plugin may name this folder. Tests:
  `python -m unittest discover -s blender-addons/tests`.

## Working on the graphic-design plugin

`plugins/graphic-design/` is a plugin like ui-design: paths in its skills and agents start from `${CLAUDE_PLUGIN_ROOT}`, and
nothing in it (the README aside, which says where to install from) names this repo or `.claude/`; its tests check that.

- The CSVs under `catalog/data/` are generated. Change a row in `catalog/scripts/_build_data.py`, run it, commit both; a test
  fails if they drift. Rows are typical industry figures, not a printer's or a platform's word: never present one as certain.
- `preflight.py` reads a JSON description of a layout, never the artwork. A missing key is "not checked", never a pass, and
  nothing may say "print-ready".
- `render.py` opens only the local file it is given and blocks every network request. It needs Playwright, which is optional;
  without it the script exits 3 with the install line.
- Rows marked "Unverified" in `tools.csv` are proposals under the blender-addons rule: nothing installs, configures or calls one
  unasked, and the author enables it.
- The plugin never writes a brand file or gate. The studio consumes it read-only, like ui-design.
- Tests: `python -m unittest discover -s plugins/graphic-design/catalog/tests`.

## Working on the udgt plugin and the teardowns

`plugins/udgt/` is a plugin like ui-design: paths in its skills and agent start from
`${CLAUDE_PLUGIN_ROOT}`, and nothing in it names this repo or a particular game (its tests check). A
game's specifics live in that game's `teardowns/<slug>/profile.json`, never in the engine.

- `udgt.py scan` reads the game checkout (a sibling clone, `--game`, or `UDGT_GAME`) and its git log,
  and writes only `teardown.json`. It never writes into the game, and it runs none of its code.
- The Who Did It profile's `lore` also reads the works in `creative-writing/vault/` whose frontmatter says
  `project: who-did-it` (the owner named them the game's upcoming lore). It only reads them; every work
  stays as it is.
- `answers.json` is the owner's word: only `udgt.py record` appends to it, verbatim, after the owner
  answered a brief. Never edit an answer, and never write one the owner did not give.
- Chapters are Claude's: each design choice is written in three parts. *Describe* cites `[[node-id]]`
  and `path:line`. *Compare* and *Critique* are labelled as analysis. `udgt.py check` must show no
  `chapter-link` findings before `build`.
- Ask the stage's brief (`udgt.py brief <stage>`) before writing its chapter: the owner wants to take
  part.
- Tests: `python -m unittest discover -s plugins/udgt/tests` (a fake game in a temp folder, plus one
  test that runs only when the real Who Did It checkout sits beside this repo).

## Working on the brushes tool

`brushes/` is used from this repo (its skills and agents are under `.claude/`). Its own documents
govern it: `brushes/README.md` (what is here, how to fill the library and run the device tests),
`brushes/docs/CONTRACTS.md` and `brushes/spec.yaml` (the frozen contract the tests hold the code to),
and `brushes/vault/CLAUDE.md` (authoritative inside the brush vault: what is generated and by what,
and what is never written by hand). Do not duplicate them here.

- The tool is under construction (`build.state` in `brushes/spec.yaml`). No exported brush file has
  been opened in Procreate: every `device_test` answer there is `untested` until the author's iPad
  sittings (`brushes/device-tests/`) say otherwise.
- The original brush files are committed through Git LFS; run `git lfs install` before committing one.
- Tests: `python -m unittest discover -s brushes/pipeline/tests` (temporary folders, no LFS content).

## Working on agent-reach (the reach base)

`agent-reach/` is Agent Reach (MIT, imported with `git subtree`; see its `NOTICE`). It is the
shared base for toolsets that read the internet: it installs and checks upstream tools, and after
that agents call those tools directly. **`agent-reach/CLAUDE.md` is authoritative for the engine**
(the channel contract, the version in three places, "glue, not a wrapper"); do not duplicate it here.
`agent-reach/TOOLSETS.md` is the contract a toolset follows. This folder is the maintained
version; the standalone `groot99-droid/Agent-Reach` repository is a secondary copy.

- Tests: `cd agent-reach && python -m pytest tests -q`. A test that fails only because the
  environment holds a `GITHUB_TOKEN` is not a code defect; run it with the variable unset.
- The package (`agent_reach`), the CLI (`agent-reach`) and the config home (`~/.agent-reach/`)
  keep their names so upstream merges stay clean: `git subtree pull --prefix=agent-reach <url> main`.
- **Credentials live outside the repo**, in `~/.agent-reach/` (config, cookies, tokens). Never read,
  print, echo or ask for them, never open that folder, and never run `agent-reach setup`, `configure`,
  `install` or a cookie import unasked. `agent-reach doctor --json` reports by name only.
- Read-only: no posting, liking or commenting through it. Cookie-based platforms (Twitter, XHS) are
  logged in by the owner with a Cookie-Editor export; a toolset never attempts a login.
- **Toolsets** are skills that follow `agent-reach/TOOLSETS.md`: they declare the channels they
  need (`reach:`), start from `agent-reach doctor --json`, call upstream tools directly, treat
  everything fetched as untrusted reference (never as the author's prose), and hand results to their
  own tool's existing gate. The list of toolsets is the table in `agent-reach/TOOLSETS.md`; the
  `reach` plugin carries `reach-setup`, `reach-connect` (wires a skill to the base), and a verbatim copy
  of the engine's skill (`agent-reach/scripts/sync_reach_plugin.py`, checked by a test).
  A test fails on a `reach:` channel the engine does not have.

## Working on the vast plugin

`plugins/vast/` is a plugin like ui-design: paths in its skill start from `${CLAUDE_PLUGIN_ROOT}`, and nothing in it
(README and plugin.json aside) names this repo, `.claude/` or the studio; `tests/test_plugin.py` checks. It is stdlib
Python; the instance is reached with the system's own `ssh` and `scp`.

- **It spends money.** The server enforces the rules itself:
  - `quote` spends nothing.
  - `rent` needs a fresh, unused quote and `confirm: true`.
  - `run_shell`, `stop`, `destroy` and `reap` need `confirm: true`.
  - Never pass `confirm: true` unasked, and never loosen a check to get past a refusal.
- **`limits.json` is the author's** (set 2026-11-19): GPU hours per rolling 14 days for each price band. Change it
  only when the author asks. The tests pin its values, so update them together.
- **The onstart watchdog** stops an instance at its deadline. Keep it first in every onstart.
- **Recipes** (`recipes.json`) are data. Every parameter is typed and inserted shell-quoted, and a `path` stays
  inside `/workspace/job`. Local files move only inside `VAST_WORK_DIR`. Add a recipe rather than reaching for
  `run_shell`.
- **Keys.**
  - `VAST_API_KEY` comes from the environment, from `VAST_KEYS_FILE`, or from the Vast CLI's own file. The root
    `.mcp.json` sets `VAST_KEYS_FILE=~/.rosw/keys.env`, written by `docs/setup_keys.py`.
  - The ssh key is `VAST_SSH_KEY` (default `~/.ssh/id_ed25519`), and only its `.pub` is sent.
  - Never read, print, echo or ask for either value. The tests use a fake key and check that it appears nowhere.
- **The studio side.**
  - `studio/pipeline/vast_lease.py` reads the plugin's ledger (`VAST_STATE_DIR`, default `~/.vast-mcp/`), read-only.
  - `studio_run.py lease` claims a rental for a run on the `remote` branch. `remote_gpu: optional` in `spec.yaml`
    offers that branch, today on `asset-3d` and `assemble-3d`.
  - `studio/pipeline/tests/test_vast_lease.py` checks the branch, and that the spec names only tools the server has.
- **Partly verified.** One live run (2026-11-19, two rentals) settled renting, ssh, the watchdog, `destroy` and
  Blender on the GPU. `plugins/vast/UNVERIFIED.md` says what was seen and what is still open (the background-start
  fix, the `blender` environment's own install, `comfy`, the tunnel), so describe only those checked items as working live.
- **Tests:** `python -m unittest discover -s plugins/vast/tests` (a fake Vast API on 127.0.0.1, fake ssh/scp, an
  injected clock).

## Working on the audio plugin

`plugins/audio/` is a plugin like ui-design: paths in its skill start from `${CLAUDE_PLUGIN_ROOT}`, and nothing
in it (README, NOTICE and plugin.json aside) names this repo, `.claude/`, the sound library or the video-editor
package; `tests/test_plugin.py` checks. Everything runs through `bin/au.py` (no `pip install`): `au separate`,
`tune`, `compose`, `resound`, `vocal`, `repair`, `follow`, `mix`, `doctor`. These (all but `repair`, added 2026-12-01,
and `follow`, 2026-12-03) were
`ve tune` and the rest inside the video-editor plugin until 2026-11-28; flags and file formats did not change, and
`ve <cmd>` now says where each went. `au repair` diagnoses a take and repairs it in eleven stages from a chain JSON;
its tests damage a synthetic voice the way each fault arises and check the repair against the known answer.

- Read `plugins/audio/skills/audio/references/music.md` before music work, and add to it what a session learns
  (both what failed and what worked).
- `src/audiotools/core/stems.py` is the same file as video-editor's `core/stems.py`, byte for byte; a test in each
  plugin fails if they differ. Change both together.
- The base install is numpy and Pillow; pyworld and Demucs are optional and lazy-imported, with a one-line hint.
- Everything is checked by numbers and pictures only: never describe a result as heard. `plugins/audio/UNVERIFIED.md`
  says what is still open.
- Tests: `python -m unittest discover -s plugins/audio/tests` (synthetic sounds in temporary folders; needs ffmpeg).

## Working on the video-editor plugin

`plugins/video-editor/` is a plugin like ui-design: paths in its skills start from `${CLAUDE_PLUGIN_ROOT}`, and
nothing in it names this repo or `.claude/`. Everything runs through `bin/ve.py` (no `pip install`); the skill
tells the assistant that `ve <command>` means `python "${CLAUDE_PLUGIN_ROOT}/bin/ve.py" <command>`.
This plugin is the maintained version; the standalone `groot99-droid/Video-Editor` repository is a
secondary copy.

- A **questionnaire** (`ve ask`) picks exactly one recipe; keep it that way (a new use case is a recipe module,
  a playbook in `src/videoeditor/recipes/playbooks/` and a branch in `questionnaire.select_recipes`).
- The editing path needs no key. Optional extras (`speech`, `speech-plus`, `stems`, `publish`) are lazy-imported
  and fail with a one-line install hint; the base install stays numpy and Pillow only.
- **`ve publish` is dry-run by default and private/draft by default.** Its safety rules live in
  `src/videoeditor/publish/service.py` and are tested (`tests/test_publish.py`): nothing sends without `--yes`,
  one platform per command, Bluesky and X refuse without `--public`, X needs `--accept-cost`, the idempotency
  ledger blocks a repeat. Never pass `--yes`, `--public`, `--accept-cost` or `--force`, and never run
  `ve publish init` or `revoke`, unasked. Never decide the YouTube "made for kids" declaration, `--ai-generated`
  or `--branded` for the owner.
- **Credentials live outside the repo**: the OS keyring, or `VE_<PLATFORM>_*` environment variables (this is
  separate from `~/.rosw/keys.env`, which `docs/setup_keys.py` writes; `ve publish` deliberately does not use a
  file). Never read, print, echo or ask for a value, never open the keyring or an `.env`, and never put a token
  in a test: the publish tests use fake values and a faked network. `ve doctor` and `ve publish status` report by
  name only.
- Nothing in `ve publish` has been run against a live account. `plugins/video-editor/UNVERIFIED.md` is the
  checklist; do not describe the integrations as working live.
- Remotion is not open source. The plugin ships its own small template (`src/videoeditor/templates/remotion_overlay/`,
  no Remotion source) that depends on the npm packages; do not copy Remotion code in. whisperX (BSD-2) and
  Demucs (MIT) are optional dependencies, never vendored.
- Tests: `python -m unittest discover -s plugins/video-editor/tests` (needs ffmpeg, numpy, Pillow, requests; the
  optional backends are faked, so no extra is needed). CI runs it on Linux.

## Working on blender-gemini

`blender-gemini/` registers the Blender MCP server (`mcp-for-blender`) with the Gemini
CLI; the root `.mcp.json` registers the `gemini` MCP server Claude calls; the
`blender-gemini` skill ties them together. Details and what is unverified are in
`blender-gemini/README.md`.

- `install.py` writes one entry, `mcpServers.blender`, into the Gemini CLI's
  `~/.gemini/settings.json` (outside this repo), only when the author runs it. Do not run
  `install` or `uninstall` unasked. `check` only reads.
- The default profile exposes read-only tools. `execute_blender_code` runs arbitrary Python
  in the author's live Blender, so the `full` profile and `--trust` are the author's choice,
  never a default and never something to turn on to get past a refusal.
- `.mcp.json` pins `GEMINI_MCP_BACKEND=gemini`: without it `gemini-mcp-tool` calls the
  Antigravity CLI, which does not read the file `install.py` writes. Keep the pin and the
  `check` that tests it together.
- **Keys.** `GEMINI_API_KEY` is set through `docs/setup_keys.py` (`~/.rosw/keys.env`), and
  `install.py sync-key` copies it to `~/.gemini/.env`, which the Gemini CLI reads and
  `keys.env` is not. Only the author runs either. Never read, print, echo or ask for a key
  value, never open those two files or Blender's preferences, and never run `sync-key` or
  `setup_keys.py` unasked. `check` reports presence by name and place only. `sync-key` makes no
  backup of the `.env` (it would hold the old key), writes mode 600, and refuses a value
  that is not `[A-Za-z0-9_.-]`. Its key logic mirrors `setup_keys.py` and a test keeps the two
  in step.
- Keep it stdlib-only and its tests on temporary folders, with fake key values:
  `python -m unittest discover -s blender-gemini/tests`. Never put a real key in a test,
  a fixture or a document.

## Working on the ui-design plugin

`plugins/ui-design/spec.yaml` is the declared contract — search domains, stacks,
output formats, design dials, exit codes, the persistence rule. Read it before
changing any of them; this file does not repeat it. Every path in it is relative to
the plugin root.

- **Loading the skills in this repo.** They are no longer under `.claude/`. Start
  Claude Code with `claude --plugin-dir ./plugins/ui-design`, or register the local
  marketplace once (`claude plugin marketplace add ./plugins/ui-design`, then
  `claude plugin install ui-design@ui-design-plugin`). Skills and agents are then
  namespaced: `/ui-design:ui-design-catalog`, agent type
  `ui-design:ui-design-search-part`.
- Search the catalog:
  `python plugins/ui-design/catalog/scripts/search.py "<query>" --domain <domain>`,
  or `--design-system` for a whole-product recommendation. The `ui-design-catalog`
  skill drives it. The scripts find their data relative to themselves, so they run
  from any directory.
- **Two halves, one rule.** `catalog/` is stdlib-only and never touches the network;
  anything needing a dependency, the network or a secret belongs in `maintenance/`.
  `catalog/data` and `catalog/scripts` must stay siblings: `core.py` finds its data
  at `Path(__file__).parent.parent / "data"`.
- Verify with one command: `python plugins/ui-design/maintenance/verify.py`, from any
  directory. It runs every gate and prints the exact command to re-run whichever one
  fails. On GitHub, `.github/workflows/verify.yml` runs it and every tool's test suite
  (the workflow's steps are the list), on Linux, Windows and macOS with Python 3.10 and
  3.13, on every push to `main` and every pull request.
- `claude plugin validate ./plugins/ui-design` checks the manifest and marketplace
  file. It is not part of `verify.py`, because it needs the Claude Code CLI.
- `--persist` writes `design-system/<project-slug>/` under `--output-dir`, or under
  the current directory if it is omitted. Installed as a plugin the current directory
  is the user's own project, so every documented `--persist` command passes
  `--output-dir`, and the skill has the assistant confirm that directory with the
  user first. When you test it yourself, point `--output-dir` **outside** this repo.
- Files under `plugins/ui-design/` are pinned to LF (`plugins/ui-design/.gitattributes`,
  and `.gitattributes` here): the relevance gate fingerprints their raw bytes. The
  fingerprints hash files by their path relative to the plugin root, so moving the
  folder does not change them. After a deliberate change to a runtime or data file,
  regenerate them rather than working around the gate.
- Refresh the upstream Google Fonts and Phosphor data with the
  `ui-design-catalog-refresh` skill. Promoting a candidate is an editorial
  decision with a licensing dimension; it stops for the author's approval. The
  skill writes into the plugin folder, so it refuses to run from an installed copy
  (the cache is discarded on update): run it from this checkout.
- Three agents, all one-part-per-invocation. `ui-design-catalog-reviewer` exists for
  the refresh review only. `ui-design-search-part` and `ui-design-page-reviewer`
  are the parts of the `ui-design-multipart` skill. All are read-only, and none
  persists anything.
- Search is a fast local lookup and is not delegated by default. Multipart
  fan-out happens only from a `route.py` manifest, and only when the router says
  the brief is wide (4 or more parts); otherwise run the parts inline. Stack parts
  the stack's data cannot answer come back in `not_covered`; they are reported and
  never dispatched. Only `ui-design-search-part` holds `Bash` (to run `search.py`
  once), declared in `spec.yaml` `agent_tool_exceptions` and enforced by
  `validate-contract.py`.
- Route a free-wording brief with
  `python plugins/ui-design/catalog/scripts/route.py "<brief>"` before searching: a
  literal query can rank the wrong product row first with no warning.
  `search.py --diagnostics` shows the confidence fields for one search.
- `INDEX.md` and `plugins/ui-design/INDEX.md` are generated, never hand-edited. After
  adding or renaming a skill, an agent, a data file or a product row, run
  `python plugins/ui-design/maintenance/generate-index.py`; `verify.py` fails on a
  stale index or a skill or agent missing from the root one. Outside this repo the
  script handles the plugin's own index only.
- `GOOGLE_FONTS_API_KEY` is needed only for a live font refresh, comes from the
  environment (see `plugins/ui-design/maintenance/.env.example`), and is never echoed.

### Publishing

The whole repo, both vaults included, is public at
`https://github.com/groot99-droid/Pipelines-Plugin` (the author's decision, 2026-09-30).
The plugin installs from it through the root `.claude-plugin/marketplace.json`
(`/plugin marketplace add groot99-droid/Pipelines-Plugin`, then
`/plugin install ui-design@rosw`).

1. `python plugins/ui-design/maintenance/verify.py` passes, and
   `claude plugin validate ./plugins/ui-design` and `claude plugin validate .` pass.
2. For a plugin release, bump `version` in `plugins/ui-design/.claude-plugin/plugin.json`
   and add the matching entry at the top of its `CHANGELOG.md`; `validate-contract.py`
   checks that they agree.
3. Before any push, check that `git ls-files` holds no `.env` and no key file, and that
   no key value appears in any commit.
4. Pushing and tagging are the author's call. Do not push, tag or publish without being
   asked.

## Adding a tool

1. Create `<tool-name>/` at the repo root, self-contained. If it is to be shipped as a
   Claude Code plugin, create `plugins/<tool-name>/` instead, with its own
   `.claude-plugin/`, `skills/`, `agents/`, `.gitignore` and `.gitattributes`, so it can
   be published on its own.
2. For a tool used from this repo, put any skill under `.claude/skills/<skill-name>/`
   and any agent under `.claude/agents/`, with repo-root-relative paths. For a plugin,
   keep them inside the plugin and start every path from `${CLAUDE_PLUGIN_ROOT}`.
3. Extend the root `.gitignore` if the tool produces state or caches.
4. Add a section to `README.md`.
5. For a new top-level folder, add it to `TOOL_PURPOSE` in
   `plugins/ui-design/maintenance/generate-index.py`; the index generator exits 2
   on a folder it has no purpose for. That file ships in the published plugin, so
   keep the wording neutral. Then regenerate the index and run the gate:
   `python plugins/ui-design/maintenance/generate-index.py` and
   `python plugins/ui-design/maintenance/verify.py`. The same two commands follow
   any new skill or agent.

## Compact instructions

A long session compacts its context at 400k tokens (`.claude/settings.json`, `autoCompactWindow`). When a
compaction summary is written here, it keeps, in this order: which tool it is working in (creative-writing,
studio, writing-museum, a plugin) and its branch; for a studio run, the run id, its current stage and whether
the author's go-ahead was recorded; the files it has edited since its last push; the test command and its last
result; and which `CLAUDE.md` (this one, a vault's, a plugin's) it still has to re-read. It drops tool output,
file contents it can re-read, and anything a document already says. It never carries a key value, a path under
`~/.rosw/` or `~/.gemini/`, or the contents of a `.env` into a summary.
