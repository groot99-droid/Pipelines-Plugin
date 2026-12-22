# Long jobs on a rented box: the guard, the queue, and what went wrong before

Read this before a rental that runs more than one job, or any job longer than a few minutes. Everything
here was learned on live rentals in December 2026 (multi-GPU RTX 4090 boxes, headless Blender).

## Start the guard in the first minute

`${CLAUDE_PLUGIN_ROOT}/scripts/boxq.py` is a job queue and resource guard for the box (Python standard
library only, Linux). Upload it with the first `upload`, then start it in the background through
`run_shell` and leave it running for the whole rental:

    nohup python3 boxq.py jobs.tsv > boxq.out 2>&1 &

`jobs.tsv` has one job per line, tab separated, and is re-read every 5 seconds, so you add work by
appending lines:

    name <TAB> gpu <TAB> vram_gb <TAB> ram_gb <TAB> shell command

`gpu` is `any` (the card with the most free memory), a card index, or `none` for a CPU-only job. The job
runs with `CUDA_VISIBLE_DEVICES` set to its card, so one process per card runs side by side.

What it does:

- Logs GPU memory and load per card, free RAM and load average to `guard.log` every 5 seconds.
  `tail -1 guard.log` is the status line; it ends in `IDLE` when nothing is running or waiting.
- Starts a job only when its card has `vram_gb + 1` GB free and the box has `ram_gb + 4` GB of RAM
  available, counting memory promised to jobs started in the last 90 seconds.
- RAM below 3 GB: pauses the youngest job (`SIGSTOP`) and resumes it at 8 GB.
- RAM below 1.5 GB, or a card out of memory with two or more jobs on it: stops the youngest job there and
  puts it back in the queue. Pausing cannot free memory, so this is the only safe move.
- A finished job leaves `logs/<name>.ok` and is never run again. A failed job is retried twice.

It only ever pauses or stops processes it started. A file `RESERVE` beside it, holding card indexes such as
`2 3`, keeps those cards free for other work. It ran a fleet of eight boxes in December 2026; run a small loop
that restarts it if it exits.

## Make every job resumable

The guard may stop a job, the box may be preempted, and a deadline may arrive early. A job must be safe
to start again:

- Write one output per unit of work (one still, one frame, one baked object) and a marker file after it.
  Skip units whose marker exists.
- Write the marker after the output, never before: a killed job must not leave a half-written file that
  is marked done.
- Never keep the only copy of a result on the box for more than one job. Download after each batch.

## What went wrong before, and the rule that came out of it

| What happened | Rule |
|---|---|
| A rental ran 7.5 hours past its deadline: the on-box watchdog fired, its one stop request failed, nobody looked. | Never say a rental will stop itself. When everything is saved, `destroy` it yourself (with the user's yes) and check `instances`. Do not `stop` it with work on it: see `incidents.md`. |
| Six 8192-pixel texture bakes were started together on 62 GB of RAM; two were killed by the kernel and their work was lost. | Start jobs through the queue with honest `ram_gb` and `vram_gb` figures. Four of those bakes fit; six did not. |
| GPUs sat idle while the next script was being written and uploaded. | Keep the next jobs written and appended to `jobs.tsv` before the current ones finish. Do the thinking before the rental starts. |
| A 600 MB built scene took 15 minutes to upload from a home line at 0.7 MB/s. | Upload scripts and source assets once and build the scene on the box. The box's own download speed is fast; the laptop's upload is the slow link. |
| A `pkill -f <script name>` run through `run_shell` killed its own shell, because the shell's command line contained the pattern. | Stop jobs by PID (the guard does), never by a name pattern. |
| A second GPU and most CPU cores went unused because one Blender process rendered everything in turn. | One render process per card (`CUDA_VISIBLE_DEVICES`), and give the idle CPU cores simulation or bake jobs with `gpu` set to `none`. |
| Renders used a small part of the video memory. | That is a sign the scene is thin, not that the box is too big: larger textures, real displacement and denser geometry are what the memory is for. |

## Headless Blender on the box

- `--factory-startup` is fine on the box (it is a clean machine). Never use it on the user's own PC against
  their real profile; isolate with `BLENDER_USER_RESOURCES` there.
- Give Blender an absolute render path. A relative `scene.render.filepath` without the `//` prefix is
  resolved against the drive or filesystem root, not the working directory.
- With `CUDA_VISIBLE_DEVICES` set, enable every device Cycles lists; it will only see the one card.
- A Mantaflow or cloth bake uses CPU cores, so it can run beside GPU renders.

## Open models on a spare card

One card of a multi-GPU box can host open models while the others render: a vision model that looks at
every finished still and flags plain faults (black frame, missing texture, object inside another) without
waiting for a download, and a texture upscaler. Give those jobs a fixed card index in `jobs.tsv` so they
never compete with a render for video memory. Do not use open coding models to write the scene scripts:
their mistakes cost box time.
