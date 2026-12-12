# ROSW

**New here?** Open [`docs/index.html`](docs/index.html) for a page per tool, and run
`python docs/setup_keys.py` to add any API keys (most of ROSW needs none).

One repo, multiple tools. Each tool gets a self-contained folder. The
creative-writing tool is used from this repo, so its skills and agents live once
at the repo root under `.claude/` and load whenever this repo is the working
directory. The studio tool is used from this repo too, and keeps its skill
there. The ui-design tool is a Claude Code plugin published on its own, so
its skills and agents live inside it, under `plugins/ui-design/`; the other
plugins under `plugins/` are built the same way. The repo root is a plugin too
(`rosw`), which carries the `.claude/` skills and agents; they work only from a
clone of this repo.

```
INDEX.md               generated index of the tools, skills and agents
ROADMAP.md             the 2026-10-30 audit and expansion roadmap, each item marked with its status
.claude/skills/        creative-writing-pipeline, chunk-tag-backfill, studio-pipeline,
                       higgsfield-library-sync, render-pipeline, sound-library,
                       reach-research, reach-references, blender-gemini,
                       brush-library, brush-tag-backfill, brush-designer, session-review,
                       notebooklm-brief
.claude/agents/        creative-writing-{chunk-tagger,drafter,librarian-native},
                       brush-{tagger,librarian-native}
.claude/commands/      studio-status
.claude/hooks/         vault_guard.py: asks before an original work is edited, refuses a
                       Write or Edit into a studio vault note or gate
.mcp.json              the gemini MCP server Claude calls (see blender-gemini), and the brushes server
CLAUDE.md              repo conventions; points at each vault's own CLAUDE.md
blender-addons/        tool manifests for the author's own Blender add-ons (see Blender plugin)
blender-gemini/        installer and tests that register the Blender MCP server
                       with the Gemini CLI; its skill is blender-gemini
creative-writing/
  vault/               the Obsidian vault: the 64 works of 00_INDEX.md (59 of them
                       the author's verbatim originals), the works the pipeline
                       has made since, _Annotations/, _ChunkTags/, _Craft/,
                       _Idea_Library/, tools/, CLAUDE.md
  pipeline/            the checkpointed pipeline that writes into that vault
studio/
  vault/               a second Obsidian vault: one note per made thing, the
                       brand gates, SCHEMA.md, CLAUDE.md
  pipeline/            spec.yaml, the bookkeeper, the note and gate writers, compute gate,
                       the Meshy and ComfyUI clients, the Blender assembly steps (bpy/)
  hub/                 the desk: a loopback server and page over the vault and the runs
  library/             the generations library: every Higgsfield generation catalogued
  assets/              what runs keep (not versioned)
  docs/                what was carried from Creative-Headquarters, and how
writing-museum/        a walkable 3D museum of the creative-writing vault, and its library page
sound-library/         the author's sound effects: catalog, library.py; WAVs live in GitHub Releases
brushes/               the Procreate brush library, catalog, search, vault and designer app
docs/                  HTML pages for new users, and setup_keys.py for API keys
.github/workflows/     verify.yml (CI for the whole repo), pages.yml (publishes docs/ and the museum)
.claude-plugin/        plugin.json (the repo root as the rosw plugin) and marketplace.json
                       (rosw and every plugin under plugins/)
plugins/ui-design/     the ui-design plugin: self-contained
  .claude-plugin/      plugin.json and marketplace.json
  skills/, agents/     ui-design-{catalog,catalog-refresh,multipart},
                       ui-design-{catalog-reviewer,search-part,page-reviewer}
  commands/            /ui-design-verify
  spec.yaml            the declared contract; validate-contract.py enforces it
  INDEX.md, ROUTER.md  the catalog's vocabulary (generated) and how to route a brief
  catalog/             data/ and scripts/: the search catalog, stdlib only
  maintenance/         validators, relevance gate, refresh scripts, verify.py
  references/          prose the ui-design-catalog skill reads on demand
  README.md, LICENSE, NOTICE, CHANGELOG.md
plugins/udgt/          the udgt plugin: UI, Dataset & Gameplay Teardown of a game repo;
                       skills udgt-{teardown,consult,field-research},
                       agents udgt-{chapter-analyst,citation-checker}
plugins/graphic-design/ the graphic-design plugin: print and social catalog, SVG mark linter, print preflight, tool router
teardowns/             one folder per torn-down game: who-did-it, ninety-nine, right-door-wrong-exit
agent-reach/          the reach base: Agent Reach (imported with git subtree). CLI `agent-reach`
                       installs, checks and configures read access to 15 internet platforms;
                       toolsets follow agent-reach/TOOLSETS.md
plugins/reach/         the reach plugin: reach-setup, reach-connect, and the engine's agent-reach skill (a copy);
                       /reach-doctor
plugins/blender/       the blender plugin: self-contained
  .mcp.json            launches `uvx mcp-for-blender` with telemetry off, and blender-addons
  addon-tools/         server.py: named tools for the user's own add-ons, from manifests
  skills/, agents/     blender-{mcp,assets,polyhaven-library,addon-tools}, blender-scene-reviewer
plugins/video-editor/  the video-editor plugin: self-contained
  bin/ve.py            launcher: runs the CLI from the plugin folder or install cache, no pip install
  src/videoeditor/     the `ve` CLI: questionnaire, recipes and playbooks, ffmpeg render, captions, publish
  skills/, agents/     video-editor, manim-video; video-editor-render-qa
  commands/, hooks/    /ve-doctor; publish_guard.py (a real send needs a dry run first)
  tests/, UNVERIFIED.md  unittest suite; what is not verified and what is deferred
plugins/audio/         the audio plugin: self-contained
  bin/au.py            launcher: runs the CLI from the plugin folder or install cache, no pip install
  src/audiotools/      the `au` CLI: separate, tune, compose, resound, vocal, repair, mix, doctor
  skills/, commands/   audio (with references/music.md); /au-doctor
  tests/, UNVERIFIED.md  unittest suite; what is checked only by numbers and pictures
plugins/vast/          the vast plugin: self-contained, stdlib
  server/              server.py (the `vast` MCP server), vast_api.py, remote.py (ssh/scp), ledger.py
  limits.json          the biweekly per-price-band GPU-hour budgets the server enforces
  recipes.json         environments (base, blender, comfy) and typed recipes
  skills/, commands/   vast-gpu; /vast-status
  tests/, UNVERIFIED.md  a fake Vast API and fake ssh; what the first live run settled and what is open
```

Paths in the creative-writing and studio skills and agents are relative to this
repo root. Vault-relative paths (as `vault_search.py` reports them, e.g.
`03_Stories/06_Melting_Away.md`) take a `creative-writing/vault/` prefix; a
studio note's path takes `studio/vault/`. Paths in
the ui-design skills and agents start from `${CLAUDE_PLUGIN_ROOT}`, the plugin's
install directory.

## Creative-writing pipeline

Turns an idea into a vault-integrated piece in the Obsidian vault at
[`creative-writing/vault`](creative-writing/vault), following that vault's own
rules in [`creative-writing/vault/CLAUDE.md`](creative-writing/vault/CLAUDE.md)
instead of re-deriving them each time. Open that folder directly in Obsidian —
its `.obsidian/` config travels with it.

Stages: **intake → reference pull → outline → draft → self-revision →
vault integration**. Every stage is a checkpoint — nothing moves to the
next stage until the author reviews the previous one's output. The final
stage (vault integration) additionally requires an explicit `--confirm`
before it writes anything to the real vault; without it, it only prints a
dry-run preview.

All four vault modes — `essay-self-help`, `horror-prose`, `epic-fantasy`,
and `confessional-poetry` — are implemented in `spec.yaml`. `unclassified`
is deliberately left a stub: per `CLAUDE.md`, a piece in that bucket
means asking the author which register they want rather than defaulting
to a fixed mode's rules.

### Plot logic and registers

A story is a chain of *but* and *therefore*, never *and then*. The outline stage
now requires a **causal ledger**: one table, a row per beat, each row naming the
earlier beat it depends on and a phrase copied from that beat's `Changes`. A
checker (`creative-writing/pipeline/plot_logic.py`) verifies the phrase is really
there, the chain's shape, and that the ending is legal for the mode; a failing
ledger gets one automatic repair pass, and the report is written beside the
outline (`plot_logic_report.md`). It cannot judge whether a link is true; that
stays with the author at the checkpoint.

A **register** (`liminal`, `psychedelic`, `cosmic`) is an overlay on a mode: the
mode says how the piece sounds, the register says what kind of world it runs in.
It adds one state column to the ledger and a few shape rules.

```
python creative-writing/pipeline/run_pipeline.py new --mode horror-prose --register cosmic --idea "..."
python creative-writing/pipeline/plot_logic.py check outline.md --mode horror-prose --register cosmic
python -m unittest discover -s creative-writing/pipeline/tests
```

The rules are in `creative-writing/vault/CLAUDE.md` ("Plot logic"); the reasoning
and worked examples, including ledgers of the vault's own pieces, are in
`creative-writing/vault/_Craft/`.

### Three execution backends: local / native / mcp

The pipeline's generation work runs through one of three named backends:

- **local** (`ollama`) — the standalone script's default. **Done.** Runs
  fully offline via `llm.py`'s Ollama backend; see "The script's drafting
  backend" below.
- **native** (`claude`) — the live Claude Code skill session. **Done, via
  the skill, not `llm.py`.** The skill delegates its three heavy
  generation stages (outline, draft, self-revision) to a dedicated
  `creative-writing-drafter` subagent
  (`.claude/agents/creative-writing-drafter.md`), and
  its reference-condensation work (reference_pull, self_revision's
  connection checks) to `creative-writing-librarian-native`
  (`.claude/agents/creative-writing-librarian-native.md`)
  instead of Ollama — see "The librarian" below. Neither subagent has
  Write/Edit/Agent access; both return text only, and the top-level
  Claude still owns every checkpoint and all vault writes. There's no
  headless-CLI equivalent for this backend: a subagent is a feature of a
  live Claude Code session, not something `run_pipeline.py` can invoke
  over a wire.
- **mcp** (`gemini`) — Google Gemini as an alternative to `local`, via
  `llm.py`'s `backend="gemini_mcp"`. **Done.** It calls the Gemini API
  directly (same key and default model as the Gemini MCP plugin's
  `ask_gemini`), since a headless script can't speak MCP stdio. Needs
  `pip install google-genai` and a key: run `python docs/setup_keys.py` and paste it
  into the page that opens. It is saved to `~/.rosw/keys.env`, outside the repo, which
  `llm.py` loads and which overrides any shell value. Or set `$env:GEMINI_API_KEY`; optional
  `$env:GEMINI_MODEL` (default `gemini-3.6-flash`). Select it for drafting
  with `$env:PIPELINE_LLM_BACKEND = "gemini_mcp"`, and/or for the librarian
  with `$env:LIBRARIAN_BACKEND = "gemini_mcp"` (or `librarian.py digest
  ... --backend gemini_mcp`). The two settings are independent. Note that
  this sends vault text to Google's API.

### Two entry points, one spec

[`creative-writing/pipeline/spec.yaml`](creative-writing/pipeline/spec.yaml) is the single
source of truth for the pipeline's stages, prompts, per-mode rules, and
the librarian's defaults. Neither of the two ways to run the pipeline
hardcodes its own copy of that logic:

1. **Claude Code skill** — inside a Claude Code session opened on this repo,
   invoke the
   [`creative-writing-pipeline`](.claude/skills/creative-writing-pipeline/SKILL.md)
   skill. Claude reads `spec.yaml` directly and walks the stages
   conversationally, using its own generation for outline/draft/revision.

2. **Standalone script** — `creative-writing/pipeline/run_pipeline.py`, a CLI
   that drafts each stage via `creative-writing/pipeline/llm.py`'s pluggable
   backend and persists state + artifacts under
   `creative-writing/pipeline/runs/<run-id>/`
   between invocations, so each `continue` call picks up where the last
   one stopped.

Both entry points draft with **Claude or Ollama, never a raw file dump**:
reference material (worked examples, `vault/tools/vault_search.py` hits, and
self-revision's connection checks) is read and condensed by
**`librarian.py`** first — see "Ollama as librarian" below — rather than
being read in full by whichever model is doing the actual writing.

### The librarian: two implementations, one digest format

The librarian's job is narrow and specific: read the *exact* vault files
a stage wants referenced and hand back a condensed Markdown digest
(bullet summary + a checked "Verbatim quotes" list) — never draft prose
itself. This keeps raw vault files out of whichever model is actually
writing. There are two implementations, both producing the same digest
format so downstream handling (treating an `[UNVERIFIED]`-flagged quote
as non-citable) doesn't care which one ran:

- **`librarian.py`** (Ollama by default, Gemini via `LIBRARIAN_BACKEND=gemini_mcp`) — used by the standalone script,
  which has no live subagent to call. See "Setup" below.
- **`creative-writing-librarian-native` subagent** (Claude-only, no
  Ollama) — used by the skill by default in a live Claude Code session.
  No server to start, no CPU-bound local-inference latency; Claude reads
  the file directly and condenses it under the same never-fabricate-a-
  quote discipline, enforced by instruction rather than a separate
  programmatic check. The skill falls back to `librarian.py` only if the
  author explicitly asks for the Ollama path.

Every quote either implementation returns is checked against the source
file before being handed to the drafter — `librarian.py` does this
programmatically (tolerant of curly-vs-straight quote/apostrophe
punctuation, which models routinely "clean up" without actually
fabricating content); the native subagent does it by only ever
copy-pasting from text it just read. An unverified quote is flagged
inline as `[UNVERIFIED]` either way, never silently trusted or dropped.

**Setup** (PowerShell):
```powershell
ollama serve             # start the local server, if not already running as a service
ollama pull llama3.1:8b  # one-time download of the default model (override via $env:OLLAMA_MODEL)
```
If `ollama serve` crashes immediately with `panic: bad origin: ...`, you
likely have an `OLLAMA_ORIGINS` environment variable set (e.g. from an
Obsidian Ollama plugin) whose entries don't satisfy Ollama's CORS
validation — it needs a `*` wildcard or an allowed URL scheme. Fix it with:
```powershell
[Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', 'app://obsidian.md/*', 'User')
```
(adjust the value to whatever origin you actually need; open a new
terminal afterward so the change takes effect).

`librarian.py` can also be run standalone, e.g. to sanity-check it:
```powershell
cd creative-writing\pipeline
python librarian.py digest 11_Essays/02_The_Architecture_of_Being.md --query "duality and presence"
```

Note: CPU-only local inference is slow — expect a `llama3.1:8b` condensation
call to take one to several minutes on modest hardware, not seconds.

### The script's drafting backend

`run_pipeline.py`'s own drafting (intake/outline/draft/self-revision/
vault-integration-metadata) uses `llm.py`'s pluggable backend, independent
of the librarian:

- **`ollama`** (default) — no API key needed. Uses `$env:OLLAMA_MODEL`
  (default `llama3.1:8b`) and `$env:OLLAMA_HOST` (default
  `http://localhost:11434`).
- **`anthropic`** — opt in with `$env:PIPELINE_LLM_BACKEND = "anthropic"`
  and `$env:ANTHROPIC_API_KEY = "sk-ant-..."`. Requires `pip install anthropic`
  (see `requirements.txt`). The model is `$env:ANTHROPIC_MODEL`, default
  `claude-sonnet-5-5`.
- **`gemini_mcp`** — Gemini via google-genai; see "Three execution backends"
  above.

  ```powershell
  cd creative-writing\pipeline
  pip install -r requirements.txt
  # Ollama serving (see above) is enough to get started -- no key needed.

  python run_pipeline.py new --mode essay-self-help --idea "A short essay about persistence"
  ```

  Once a run is created (note the `run-id` it prints — the slugified idea
  plus a short random suffix, e.g. `a-short-essay-about-persistence-3f8a1c`):
  ```
  # review runs/<run-id>/idea.md, then:
  python run_pipeline.py continue <run-id>
  # review references.md, then outline.md, then draft.md, then...
  python run_pipeline.py continue <run-id>
  python run_pipeline.py continue <run-id>
  python run_pipeline.py continue <run-id>
  # review draft_revised.md and revision_notes.md, then preview the vault write:
  python run_pipeline.py continue <run-id>
  # once happy, actually write it into the vault:
  python run_pipeline.py continue <run-id> --confirm

  python run_pipeline.py status <run-id>   # check progress at any time
  ```
  If a stage fails (e.g. Ollama isn't serving, or the Anthropic key wasn't
  set), it prints a clean error and leaves the run's state untouched — fix
  the issue and run the same `continue <run-id>` command again to retry
  that stage; nothing is skipped or corrupted.

  Smaller local models are less reliable than Claude at the strict JSON
  formatting the vault-integration stage's metadata step asks for. That
  stage already fails loudly (no partial/garbage vault write) rather than
  guessing if parsing fails — if you hit that, retry, or temporarily switch
  to the `anthropic` backend for that one run.

The vault-integration stage automates the vault's existing 5-step
Maintenance procedure (see `creative-writing/vault/CLAUDE.md`) — it doesn't invent a new process,
just runs the existing one without you having to remember every step.

### Extending to another mode

Add a new entry under `modes:` in `spec.yaml` (worked examples, structure
rhythm, voice notes, target folder) with `status: implemented`. The six
stages and both entry points work unchanged — they read the mode's rules
out of the spec rather than having them hardcoded per mode.

## Studio pipelines

Makes one thing at a time through six checkpointed stages, and leaves a note in
the vault at [`studio/vault`](studio/vault) that says how it was made, what is
decided about it, and what happens next. Its own [README](studio/README.md)
covers what it contains, what it writes and when, and what it does not do. Its
rules are in [`studio/vault/CLAUDE.md`](studio/vault/CLAUDE.md).

Stages: **intake → context → recipe → execute → review → record**. Every stage is
a checkpoint. Execute and record each need an explicit go-ahead as well. Nothing
is made before every constraint it needs has been resolved and its source shown;
a constraint that cannot be sourced is asked for, never guessed.

Twelve pipelines are declared in
[`studio/pipeline/spec.yaml`](studio/pipeline/spec.yaml) and ten are
implemented: `ui-direction`, which runs the ui-design catalog under the studio's
brand gates; `brand-gate`, which writes a brand gate from an interview with the
author; `still-image`, `video-shot` and `music-cue`, through the Higgsfield
connector; `edit-2d`, through the Adobe connector; `scene-3d`, which builds one room of the
Writing Museum for a work the author names; `scene-blender`, through the
Blender scene connector; `asset-3d`, which makes 3D models from a prompt or a
reference image through the Meshy API (`studio/pipeline/meshy_client.py`, its key
in `~/.rosw/keys.env`); and `assemble-3d`, which assembles those models in Blender,
headless or in the author's live Blender through the Blender MCP server. Each names the connector tools it may call, spends
nothing before the execute go-ahead, and keeps what the author keeps under
`studio/assets/`. `ui-build` and `brush` are entries that say what each needs;
`brush` will run through the brush tool, [`brushes/`](brushes), once it is
finished.

The generations library, [`studio/library`](studio/library), catalogues every
image, video, audio clip and 3D model the author has made on Higgsfield, with
thumbnails and a page to look through them. The `higgsfield-library-sync` skill
brings it up to date; originals are downloaded on request and are not versioned.

The hub, [`studio/hub`](studio/hub), is a local page over the vault's notes, the
runs and the gates: `python studio/hub/serve.py`, then open
`http://127.0.0.1:8765/`. Its Writing tab links to the Writing Museum's library
and viewer on their own server (`--museum-port`, default 8768) and says whether
that server is up; the hub serves none of the museum itself. On Windows,
`studio/hub/launcher/Install-Shortcut.ps1` puts a shortcut on the Desktop and in
the Start Menu, and `Start-Hub.ps1 -Museum` starts both servers.

It carries the ideas of Creative-Headquarters into this repo.
[`studio/docs/INVENTORY.md`](studio/docs/INVENTORY.md) is what that repo
contained; [`studio/docs/IDEAS.md`](studio/docs/IDEAS.md) is what became of each
idea.

From this repo, in a Claude Code session, use the `studio-pipeline` skill. There
is no standalone script: the tools a stage calls exist only inside a live
session.

```powershell
python -m unittest discover -s studio/pipeline/tests     # the studio's own check
python studio/pipeline/studio_run.py status              # every run
python studio/pipeline/content_md.py lint --all          # every note in the vault
python studio/pipeline/meshy_client.py balance           # Meshy credits (free; needs MESHY_API_KEY)
python studio/pipeline/glb_inspect.py <file.glb>         # triangles, textures, size of a model
```

## Writing Museum

A walkable 3D museum of the creative-writing vault, fashioned after the Chronicle
Museum of `Earth_Worldbuild`: a hall with a door to every scene, and one room per
work whose passages hang on the walls as verbatim text panels, cited to their vault
path and lines. The room's door, walls, floor, frames and light follow the work's
own mode, moods and motifs through one reference table. The engine and the data
live in [`writing-museum/`](writing-museum) (its [README](writing-museum/README.md)
says how to view and build it); every scene is made through the studio's
`scene-3d` pipeline and has a note in `studio/vault/writing-museum/3d/`. Beside the
3D viewer is **the library** (`web/explore.html`): a flat page to read every work of
the vault, passage by passage, and look through the rooms, each with its colours,
its door and where every value came from.

Both are published on GitHub Pages, with the docs pages, on every push to `main`
(`.github/workflows/pages.yml`): the library at
<https://groot99-droid.github.io/Pipelines-Plugin/museum/web/explore.html> and the
museum at <https://groot99-droid.github.io/Pipelines-Plugin/museum/web/index.html>.
The deploy rebuilds the museum from the vault, so a merged `scene-3d` run's room is
on the site a few minutes later. The repository's Pages source must be "GitHub
Actions": the workflow tries to set it, but its token cannot (HTTP 403), so the owner
sets it once in Settings > Pages. Until then the workflow warns and skips the deploy,
and a "deploy from a branch" source publishes `docs/` alone and drops `museum/`.

```powershell
python -m http.server 8768 --directory writing-museum          # then open /web/index.html, or /web/explore.html to read
python writing-museum/build/build_museum.py build --lint        # the layout lint
python -m unittest discover -s writing-museum/build/tests       # the builder's tests
node writing-museum/tools/walk_test.mjs                         # the browser walk-through
```

## Sound library

The author's own sound effects, catalogued in [`sound-library`](sound-library):
one entry per recording with its name, category, length, format and hash, and a
stdlib script that searches the catalog and puts a file on disk. The WAVs are not
in git: a batch is hundreds of megabytes, so they are attached as zips to GitHub
Releases of this repo and `fetch` brings one down, checks its hash and places it.
The `sound-library` skill does the searching, fetching and ingesting from a
session; its [README](sound-library/README.md) says how to add a batch.

```powershell
python sound-library/library.py search "boat horn"                          # rank the catalog
python sound-library/library.py fetch --id boats/deep-boat-horn             # from the release
python sound-library/library.py ingest Boats_Pt1.zip --release SFX_2026_01  # a new batch
python -m unittest discover -s sound-library/tests
```

## Blender through Gemini

Lets Claude drive an open Blender by calling Gemini. Claude calls the `gemini` MCP server
(`.mcp.json`), which runs the Gemini CLI, which has the Blender MCP server
(`mcp-for-blender`) registered in its settings; that talks to an add-on inside Blender.
`blender-gemini/install.py` writes that one settings entry and checks the whole chain;
the `blender-gemini` skill tells Claude how to use it. The default profile lets Gemini
only inspect the scene; running code in Blender is a separate, explicit choice. It runs
on your machine, not in a cloud session, and it has not been run end to end: the
[README](blender-gemini/README.md) lists what was and was not verified.

```powershell
python blender-gemini/install.py install --dry-run              # show the Gemini CLI entry, write nothing
python blender-gemini/install.py install                        # read-only profile (add --profile full for code)
python blender-gemini/install.py check                          # read-only preflight of the whole chain
python blender-gemini/install.py sync-key --dry-run             # copy GEMINI_API_KEY from keys.env to ~/.gemini/.env
python -m unittest discover -s blender-gemini/tests             # the installer's tests
```

## UI design plugin

A local search catalog of UI design decisions, plus a generator that turns a
query into a contrast-checked design system, packaged as a Claude Code plugin in
[`plugins/ui-design`](plugins/ui-design). Its own
[README](plugins/ui-design/README.md) covers what it contains, how to install it,
what it will and will not write, how the catalog is verified and refreshed, and
where its data comes from; [`NOTICE`](plugins/ui-design/NOTICE) lists the upstream
sources, and the MIT licence is [`plugins/ui-design/LICENSE`](plugins/ui-design/LICENSE).

From this repo:

```powershell
python plugins/ui-design/maintenance/verify.py          # every gate, from any directory
python plugins/ui-design/catalog/scripts/search.py "keyboard focus modal" --domain ux
claude --plugin-dir ./plugins/ui-design                  # load its skills for a session
```

Install it from this repo in Claude Code with
`/plugin marketplace add groot99-droid/Pipelines-Plugin`, then
`/plugin install ui-design@rosw`. Release steps are in [`CLAUDE.md`](CLAUDE.md), under
"Publishing".

## Blender plugin

`plugins/blender/` lets Claude drive a live Blender through the MCP for Blender server
(scene inspection, bpy scripting checked by looking at the result, asset sourcing from
Poly Haven, Sketchfab and Poly Pizza, and generation with Tripo, Hunyuan3D, Hyper3D Rodin or
Meshy) and documents the Poly Haven Assets Asset Browser add-on. Its second server,
`blender-addons` (`addon-tools/server.py`), turns the operators of the author's own add-ons
into named, typed tools from a manifest per add-on that `server.py discover` drafts, and reads
any asset library on disk, the Poly Haven one included. Install with
`/plugin install blender@rosw`. The server's telemetry is disabled in `.mcp.json`; the GPL Poly
Haven add-on is not bundled. See `plugins/blender/README.md`.

```
python plugins/blender/addon-tools/server.py list                 # add-ons in the open Blender
python plugins/blender/addon-tools/server.py discover <module>    # draft a manifest, all tools off
python plugins/blender/addon-tools/server.py check                # validate the manifests
python -m unittest discover -s plugins/blender/tests
```

`blender-addons/manifests/` already holds tools for 23 of the author's add-ons, among them ACT,
PROTO, Super Duper Batch Exporter, Terrain Mixer, Texture Pipeline Studio and the Unreal PSK/PSA
importer. They were drafted from each add-on's published source; the
[README](blender-addons/README.md) lists every tool, what was left out and why, and how to rebuild them.
To use them, set `BLENDER_ADDON_TOOLS_DIR` to that folder.

```
python -m unittest discover -s blender-addons/tests
```

## Teardowns (UDGT)

`plugins/udgt/` takes a game's repository apart. It reads the documents, the decision log, the data,
the code, the design tokens, the UI copy, the git history and the stated plans, and from them makes a
cross-linked dataset, chapters (Describe, Compare, Critique) and an explorer page dressed in the
game's own look. The owner answers a short creative brief before each chapter, and the answers are
kept verbatim. The first teardown is `teardowns/who-did-it/`; see its README and
[`docs/udgt.html`](docs/udgt.html). `teardowns/ninety-nine/` (The-Intern) and
`teardowns/right-door-wrong-exit/` followed: Right Door has all seven chapters and Ninety-Nine all nine.

## Reach (reading the internet)

`agent-reach/` is Agent Reach (MIT, imported with `git subtree`; its `NOTICE` says from where and what
changed here). It installs, checks (`agent-reach doctor`) and configures read access to the platforms
its `agent_reach/channels/` lists, and after that agents call each platform's own upstream tool. This
folder is the maintained version; the standalone `groot99-droid/Agent-Reach` repository is a secondary
copy. `plugins/reach/` carries `reach-setup`, `reach-connect` and a copy of the engine's own skill
(install with `/plugin install reach@rosw`). The toolsets that use it (`reach-research`,
`reach-references`, `udgt-field-research`) follow `agent-reach/TOOLSETS.md`. Everything it does is
read-only; credentials and cookies stay in `~/.agent-reach/`, outside the repo.

```
pipx install "git+https://github.com/groot99-droid/Pipelines-Plugin.git#subdirectory=agent-reach"
agent-reach doctor
cd agent-reach && python -m pytest tests -q
```

## Video editor

`plugins/video-editor/` edits video by conversation. A short questionnaire picks one recipe (highlight
clips, long-form edit, action montage, with an animated-overlay add-on), so vertical vs landscape and
dialogue vs action work never compete (the audio tools it once held are now the audio plugin). It runs
locally on ffmpeg and local Whisper, with no API keys, and
adds optional extras for word alignment and speaker turns (whisperX), stem separation (Demucs) and a Remotion
overlay template. `ve publish` sends the result through official platform APIs only: dry run by default,
private or draft by default, nothing sent without `--yes`, credentials in the OS keyring or environment
variables and never in a file. Install with `/plugin install video-editor@rosw`. This plugin is the maintained
version; the standalone `groot99-droid/Video-Editor` repository is a secondary copy. `ve publish` has never been
run against a live account; `plugins/video-editor/UNVERIFIED.md` lists what to check first. See
`plugins/video-editor/README.md` and [`docs/video-editor.html`](docs/video-editor.html).

## Audio

`plugins/audio/` works with sound by conversation, on local files: it takes sounds apart and splices new ones
from a cut list (`au resound`), pitch-corrects a sung vocal (`au tune`), runs a take through a studio chain
(`au vocal`), repairs a take in eleven stages from a diagnosis (`au repair`: noise and bleed, room and echo,
clicks, harshness, nasal high notes, sibilance, wind and pops, clipping, breaths, level, timing), finds beats that follow a take sung without a click (`au follow`), composes backing music as stems and MIDI, from a synth or from a kit of your own sounds
(`au compose`), separates stems (`au separate`), and mixes and masters stems of any kind to a loudness target
(`au mix`). Every decision is a JSON you can edit and every result comes with pictures and numbers; none of it
has been judged by ear here. Install with `/plugin install audio@rosw`. The sound library's `resound.py` uses it.
See `plugins/audio/README.md`, and `plugins/audio/skills/audio/references/music.md` for what has worked.

## Films

`films/` holds finished films made with the video editor, one folder per film: the cut list, the finishing
pass (transitions and sound mix), the narration script and subtitles. The video and audio are not versioned;
each film's README links the GitHub release that carries the finished file. First film:
[`films/she-does-not-run/`](films/she-does-not-run/README.md), a 2:20 Sumatran rhino rescue short.

## Graphic design plugin

`plugins/graphic-design/` is for print and screen graphics. A stdlib catalog of seven small tables (print sizes with
bleed and safe margins, print colour rules, social sizes, logo and identity rules, grids, illustration styles, and a
table of which app or provider does which job) is searched with BM25. `svg_lint.py` checks an SVG mark for delivery,
`preflight.py` checks a described layout against print rules (it never says "print-ready"), and `render.py` turns
HTML or SVG into PNG or PDF with headless Chromium. Skills: `graphic-design-catalog`, `vector-mark`, `print-preflight`,
`tool-router`; agents: `print-preflight-reviewer`, `brand-consistency-reviewer`. Install with
`/plugin install graphic-design@rosw`. The figures are typical industry values: confirm them with the printer or the
platform. See `plugins/graphic-design/README.md`.

## Vast plugin

`plugins/vast/` rents GPUs on Vast.ai and runs headless Blender, ComfyUI and your own commands on them, through
the stdlib `vast` MCP server. Renting spends money, so the server guards it itself:
- `quote` prices an offer against the biweekly hour budgets in `limits.json`: up to $1/hr for 100 h per 14 days,
  $1.50 for 50 h, $2.50 for 30 h, $5 for 10 h, $10 for 4 h, and nothing above $10.
- `rent`, `run_shell`, `stop`, `destroy` and `reap` are dry runs without `confirm: true`.
- Every rental starts an on-box watchdog that stops it at its deadline.
- Every result carries a spend meter.

Files move with `scp` inside one local folder. Recipes take typed, shell-quoted arguments. ComfyUI is reached
through an ssh tunnel on 127.0.0.1, so `studio/pipeline/comfy_client.py` needs no `--allow-remote`. The studio
uses it as the `remote` branch of `asset-3d` (image to 3D in ComfyUI) and `assemble-3d` (headless Blender), and a
run claims its rental with `studio_run.py lease`.

The key is `VAST_API_KEY` (set it with `python docs/setup_keys.py`; the repo's `.mcp.json` points the server at
`~/.rosw/keys.env`). Install elsewhere with `/plugin install vast@rosw`. It has had one live run
(2026-11-19); `plugins/vast/UNVERIFIED.md` says what that run settled and what is still open. See `plugins/vast/README.md`.

```
python -m unittest discover -s plugins/vast/tests
python plugins/vast/server/server.py --selftest
```

## Brushes

`brushes/` is a searchable library of Procreate brushes (the author's own packs and Procreate's official
legacy sets: 990 brushes in 65 sets) and a brush designer that reads and writes the real brush file format
byte for byte. Search is a standard-library TF-IDF over a catalog the code builds from the brush files, with a
closed tag vocabulary that Claude fills in from Procreate's own stroke thumbnails; it runs from the command
line, as the `brushes` MCP server, and in the designer's Library tab. There is one Obsidian note per brushset.
The designer is a local browser app (127.0.0.1, a token per run) that opens a brush, edits it as a patch of
changed keys and exports through the server. **No exported file has been opened in Procreate**:
`brushes/device-tests/` holds the iPad sittings that will settle it. See `brushes/README.md` and
[`docs/brushes.html`](docs/brushes.html).

## Session review

The `session-review` skill reads the author's recent Claude Code sessions in this repo and proposes fixes to
the setup: a skill, an agent, a `CLAUDE.md` or a memory. `.claude/skills/session-review/session_scan.py`
(standard library) finds the candidates by rule, with no model: prompts where the author corrected Claude,
requests repeated across sessions, and tool failures seen three or more times. Claude sorts them, proposes each
change as a diff, and applies only what the author approves. The script reads transcripts and writes its own
state (`.claude/session-review/`, git-ignored), nothing else; its report quotes private sessions, so it goes to
the conversation and never into the repo. The rules are loose on purpose, so expect most candidates to be
dismissed.

```
python -I .claude/skills/session-review/session_scan.py scan
python -m unittest discover -s .claude/skills/session-review/tests
```

## NotebookLM briefs

The `notebooklm-brief` skill turns notes, a folder of Markdown, an HTML page, JSON or pasted text into one
Markdown or PDF document to add as a source in a NotebookLM notebook, so its Audio Overview (the podcast) can
be listened to. `.claude/skills/notebooklm-brief/brief.py` (standard library; PDF needs Chrome or Chromium)
turns tables into sentences, drops links, images, long code blocks and dashes, adds a focus line, and splits
into volumes before NotebookLM's per-source word limit. It does not summarize: the skill has Claude write the
source first, from the real material, with the author's own account kept apart from what the record shows. A
brief never holds a key, a token or a private contact detail, and whatever goes in is what the author uploads
to Google.

```
python .claude/skills/notebooklm-brief/brief.py notes.md --title "State of the studio" --focus "..." --format md
python -m unittest discover -s .claude/skills/notebooklm-brief/tests
```
