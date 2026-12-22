---
name: vast-gpu
description: Rent a Vast.ai GPU through this plugin's vast MCP server and run headless Blender renders and scripts, ComfyUI workflows, or the user's own commands on it, then bring the results back and destroy the instance. Every rental is quoted against the user's biweekly dollar budget and needs their go-ahead. Use when the user wants GPU work done in the cloud, a Blender render on a real GPU, ComfyUI image-to-3D (Trellis 2, Pixal3D) or other GPU workflows, or asks what is running and costing money on Vast. Not for Meshy or other hosted 3D APIs, and not for a Blender running on the user's own machine.
---

# Rent a GPU on Vast.ai

Paths start from `${CLAUDE_PLUGIN_ROOT}`. The server is `${CLAUDE_PLUGIN_ROOT}/server/server.py`,
registered in this plugin's `.mcp.json` as `vast`. Its tools are `account`, `list_recipes`,
`search_offers`, `quote`, `rent`, `instances`, `wait_ready`, `upload`, `download`, `run_recipe`,
`run_shell`, `job_status`, `tunnel`, `extend`, `stop`, `start`, `boot_log`, `set_watchdog`, `destroy` and
`reap`.

**Renting spends the user's money.** The server enforces its own rules, and you follow these on top:

- Never pass `confirm: true` to `rent`, `run_shell`, `extend`, `stop`, `start`, `destroy` or `reap` until the user has said
  yes to that exact call in this conversation. Show them what it will do first. The call without
  `confirm` is a dry run that shows you what to show them.
- Every result carries a `spend` block with the live rentals, the dollars spent so far, and the budget's
  dollars left in its 14-day window. Mention it whenever something is running.
- Never leave a rented instance idle: keep a queue of work ready, and if a job ends or is stopped, start
  the next one at once or ask the user whether to `destroy`.
- After a context compact, a resume or a "task stopped" notice, check `instances` and `job_status`
  before anything else: whatever was driving the box may have died while it kept billing.
- Save each result off the box as it finishes. Never `stop` a box that holds unsaved work: it gives up its
  GPUs and may not start again, and its disk still bills.
- `destroy` only when `${CLAUDE_PLUGIN_ROOT}/scripts/saved_check.py` says READY, you have opened some of the
  saved files, and the user has said yes. No script may destroy a box on its own.
- Before a rental longer than an hour, and before ending one, read
  `${CLAUDE_PLUGIN_ROOT}/skills/vast-gpu/references/incidents.md`: what has gone wrong, and the rule for each.
- The user's real money is `credit_usd` plus `balance_usd` from `account`, not the plugin's budget. Quote the
  smaller.
- For more than one job, or any long job, read `${CLAUDE_PLUGIN_ROOT}/skills/vast-gpu/references/long-jobs.md`
  first and start `${CLAUDE_PLUGIN_ROOT}/scripts/boxq.py` on the box in the first minute: it watches GPU, RAM
  and CPU, admits a job only when there is headroom, and requeues one under memory pressure, so an overload
  loses minutes and not the run.
- Never read, print or ask for the API key or the ssh private key. `account` reports only whether a key is
  set.

## The budget

`${CLAUDE_PLUGIN_ROOT}/limits.json` holds the user's limits: a budget in dollars per rolling 14 days
(`budget_usd`, $200), and a ladder of price bands ($1.00, $1.50, $2.50, $5.00, $10.00 per hour). The bands
are a reference order, cheapest first; they carry no hours of their own. Anything above $10/hr is refused.
Every rental counts its hours times its $/hr against the one budget. While it lives it reserves dollars up
to its deadline. When it ends, it counts the hours it actually ran.

`quote` caps the requested hours at what the budget still covers at that price. It refuses when the budget
is spent or an offer is over the ceiling. Do not look for a way around a refusal: tell the user what is
spent and when dollars come back.

`extend` moves a live rental's deadline later. It starts a new on-box watchdog for the new deadline and
checks it is running before it removes the old one, then reserves the added cost. Its dry run shows the
added cost and the new deadline; get the user's yes to that before `confirm: true`.

## The walk-through

1. **`account`**: is a key set, and what is the balance. If no key is set, tell the user to set
   `VAST_API_KEY` (or `VAST_KEYS_FILE`), or to run `vastai set api-key` once, and stop.
2. **`list_recipes`**: the environments (`base`, `blender`, `comfy`) and the recipes each one runs.
3. **`search_offers`**: filter by `gpu_name`, `min_gpu_ram_gb`, `max_dph`, `geolocation` and `min_cuda`
   (pass the environment's `cuda` from `list_recipes`). Results are cheapest first, each with
   `hours_affordable`. A Blender render or Trellis 2 wants 24 GB or more.
4. **`quote`**: pass `offer_id`, `environment` and `hours`. Show the user the $/hr, the estimate with the
   disk (`dph_with_disk_estimate`, `worst_case_cost_with_disk_usd`), `cap_hours`, any `warnings` and
   `leaves_this_machine`, and ask for the go-ahead. The estimate leaves out bandwidth.
5. **`rent`** with `confirm: true` after they say yes. The quote is spent once, and expires after 15
   minutes.
6. **`wait_ready`**. The environment's onstart may still be installing after ssh answers. The `ready`
   recipe shows its markers (`.blender-ready`, `.comfy-ready`). A `.blender-failed` marker means the
   install gave up: read `logs/blender-install.log` in the same output, tell the user, and do not keep
   waiting on a billing instance.
7. **Work**:
   - `upload` takes a path relative to `VAST_WORK_DIR` on this machine and a path relative to
     `/workspace/job` there.
   - `run_recipe` runs a named recipe. Background recipes return a `job_id`; poll it with `job_status`.
     A result with `start_confirmed: false` means ssh did not answer in time: the job may be running, so
     ask `job_status` before starting it again.
   - `run_shell` is only for what no recipe covers.
   - `download` brings results back into `VAST_WORK_DIR`. Check the returned sha256 and size.
8. **`destroy`** with the user's go-ahead, after the "Ending a rental" steps in `references/incidents.md`. Then call `instances` to confirm nothing is left running.

## Getting the newest software onto the box

These run after `wait_ready`, on a rental the user already approved.

- **The user's plugin or other public GitHub repo:** `run_recipe` `repo_fetch` with the repository URL the
  user names and a folder name. Run it again to update. A private repo fails; never put a token in a URL.
- **ComfyUI:** `run_recipe` `comfy_update` on the `comfy` environment, then `comfy_start`. Say first that this
  leaves the pinned version, and that a failed import in the log may mean the image's PyTorch is too old.
- **Unreal Engine:** no recipe. Epic's Linux builds and container images need the user's own Epic account
  (the images also need a linked GitHub account and its token). Never ask for either. If the user downloads a
  Linux build themselves, `upload` it and unpack it with `run_shell`; rent enough disk.
- **Roblox Studio:** not possible here. Roblox supports Windows and macOS only, and these instances are Linux.
  Say so and do not try to run it through Wine.

## Blender

- Rent with `environment: "blender"`. It gives Blender 5.2.1 LTS, checked against a sha256 pinned in
  `recipes.json`.
- Upload the `.blend` and its textures, then run the `blender_render` recipe. Its arguments are `blend`,
  `output` (e.g. `render/frame_####`), `frame_start`, `frame_end` and `device` (`OPTIX`, `CUDA` or
  `CPU`).
- For scripted scenes, upload the script and its inputs and run `blender_script` with `script` and
  `args`. It runs `blender -b --factory-startup --python <script> -- <args>` from `/workspace/job`.

## ComfyUI

For image-to-3D (Trellis 2, Pixal3D) or any recent model, rent the `base` environment and set ComfyUI up
with `${CLAUDE_PLUGIN_ROOT}/scripts/comfy_up.py` (`/comfy-up`): it installs a current ComfyUI and the free,
local models of `comfy_models.json`. The `comfy` environment's v0.3.10 is too old for Trellis 2. Before a
batch of more than a few jobs, read `${CLAUDE_PLUGIN_ROOT}/skills/vast-gpu/references/comfy-batch.md`: disk
size, how many servers fit, tunnel drops, false failures and the deadline.

1. Rent with `environment: "comfy"`, which gives ComfyUI v0.3.10, or `base` with `comfy_up.py` as above.
   When `ready` shows `.comfy-ready`, run `comfy_start`.
2. Open a tunnel: `tunnel` with `action: "open"`, the `instance_id` and `local_port: 8188`. ComfyUI is
   now at `http://127.0.0.1:8188` on this machine, and never listens on a public port there.
3. Find out what the workflow lacks with ComfyUI's own `/object_info`, or with the user's client.
   - Add missing custom nodes with `comfy_install_node`: a GitHub `repo`, a folder `name`, and a pinned
     `ref` (prefer a commit).
   - Add missing models with `comfy_fetch_model`: a Hugging Face `url`, a models `folder`, and a
     `filename`.
   - Then run `comfy_start` again.
4. Close the tunnel when done (`action: "close"`). `destroy` closes it too.

## When something goes wrong

- **`no_ssh_key`**: the user needs an OpenSSH key pair, by default `~/.ssh/id_ed25519` (or set
  `VAST_SSH_KEY`). Only the `.pub` is ever sent.
- **`price_changed` or `offer_gone`**: search and quote again.
- **`instances` shows `over_deadline: true`, or a result's `spend` has `warnings`**: the on-box watchdog did
  not stop it and it is still billing. Tell the user now. Save what is on it first, then offer `destroy` (dry
  run first). Never
  tell the user a rental will stop itself: when the work is done, end it and confirm with `instances`.
- **An instance shows `in_ledger: false`**: it was rented outside this server and is not budgeted here.
  Tell the user; do not destroy it unasked.
- **A stopped instance will not start** ("Required resources are currently unavailable"): its GPUs are rented to
  someone else. Only waiting and trying again helps, and its disk bills meanwhile. After a start, call
  `set_watchdog` and start the job queue again.
- **It runs but refuses ssh:** `boot_log` shows the container's own log.
- `${CLAUDE_PLUGIN_ROOT}/UNVERIFIED.md` lists what has and has not been seen to work on a live account. If an endpoint answers in a shape the server does not expect, report it plainly.
