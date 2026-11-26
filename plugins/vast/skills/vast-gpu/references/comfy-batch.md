# Long ComfyUI batches on a rented GPU

Read this before running more than a handful of ComfyUI jobs on one rental. It comes from a run that built
459 image-to-3D props (Trellis 2) on an RTX 5090 over about 50 hours (2026-11-21 to 23), and from what went
wrong during it.

## Before renting

- **Ask whose box it is.** If the user says a GPU is "already rented", list `instances` and check what else
  runs there before installing anything. A box another session is using is not yours to fill, restart or
  destroy, and a full disk ("that box is full") means rent your own.
- **Disk: 120 GB, not 30.** ComfyUI plus the Trellis 2, Pixal3D, Flux schnell and helper weights came to
  about 55 GB, and ComfyUI's `temp/` and `output*/` grow by gigabytes an hour during a batch.
- **Use the `base` environment and `${CLAUDE_PLUGIN_ROOT}/scripts/comfy_up.py`** (`bootstrap`, `nodes`,
  `models`, `up`), not the `comfy` environment's v0.3.10 image: Trellis 2 needs the core nodes of a
  current ComfyUI (v0.46.2 worked). Every 3D weight in `comfy_models.json` has a Comfy-Org Hugging Face
  source. `comfy_up.py` fetches with aria2c (16 connections); plain downloads ran at about 1 MB/s.
- **Budget the hours from the measured speed**, and say the number: one prop took about 5.5 min alone and
  about 3.7 min each with three in parallel at first, then 9 to 16 min each later, once only the heavy ones
  were left. Quote the worst case, and remember the disk bills while the instance is stopped.

## While it runs

- **At most two ComfyUI servers on one 32 GB GPU**, each on its own port and tunnel, one batch worker per
  server. Three collided on VRAM. Heavy thin or flat objects (shelving, fences, doors, boulders) make 19 to
  50 million vertex meshes, and two of those at once run out of memory. Put them last, and run them alone.
- **Idle servers leak VRAM.** Restart a server every few hours, and after any out-of-memory error.
- **Clean `/workspace/ComfyUI/temp` and `output*` on a loop.** When the disk filled, every job failed in
  seconds and the batch recorded dozens of false failures before anyone looked.
- **A dropped tunnel is not a model failure.** A batch must wait for a server that stops answering and never
  write a failure for it; when it stays down, stop without recording. Clear any false failures before the
  next pass so the requests are retried.
- **Run exactly one tunnel watchdog.** It checks each local port and reopens the tunnel with
  `tunnel` (`close`, then `open`). Two watchdogs raced each other and closed each other's tunnels.
- **A truncated download is retryable.** A finished model whose GLB arrives short (6.8 MB of 57.9 MB was
  seen) is done on the server; fetch or run it again before calling it failed.
- **Stop starting work 15 minutes before the deadline** so the last model finishes and downloads.
- **On Windows, never stop processes with a name pattern** (`Stop-Process` on a match, `pkill -f`): the
  pattern matched the shell running it. Stop by task id or PID.
- **Progress reports**: give built, failed, skipped, not yet attempted, the rate since the last restart,
  time left on the rental, and what you will do when it ends.

## The deadline

- There is no `extend` tool. The on-box watchdog is a `sleep N; stop` started by the onstart. Extending a
  live rental meant replacing that timer by hand and editing the ledger's deadline, which the plugin does
  not support and the tests do not cover. Prefer a longer quote up front. If the user asks to extend, say
  what it costs and that it is outside the plugin's checks, and keep a backup of the ledger.
- A stopped instance keeps its disk (about $0.03/h for 120 GB) and may fail to restart if the host rents
  its GPU out. Ask the user whether to keep or destroy it, and say both prices.

## After it ends

- **Finalize without touching inputs.** Record every request with no ledger entry as `not_built` and keep
  its image path, so a later run picks it up. A finalize script once converted PNG to JPEG in place and,
  because the request already named the `.jpg`, deleted the file it had just written; check the inputs
  still exist before committing.
- Large outputs (GLBs) go to a release or other storage, not into a git commit. Add late builds as extra
  archives beside the first ones rather than rebuilding them all.
- `destroy` when the user says so, then `instances` to confirm only the rentals that should be there are
  left.
