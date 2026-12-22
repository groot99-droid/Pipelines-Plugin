# Changelog

## 0.1.4 (2026-12-22)

After a fleet run in which a box was destroyed with nothing saved and four stopped boxes would not start again.

- `skills/vast-gpu/references/incidents.md`: every failure of the December rentals, its cause and the rule for it, with
  the steps for ending a rental.
- `scripts/saved_check.py`: compares a box's files with the saved copies. An empty or unreadable list is NOT READY.
- New tools: `start` (a stopped instance), `boot_log` (a box that refuses ssh) and `set_watchdog` (after a start).
- `boot_log` hides keys and tokens in the log. The pattern first written for this never matched.
- The `stop` and `destroy` dry runs say what can be lost.
- `boxq.py`: a `RESERVE` file keeps cards free, and a paused job that has ended no longer crashes the queue.

## 0.1.3 (2026-12-12)

- `scripts/boxq.py`: a job queue and resource guard to run on the box. It logs GPU memory and load, RAM and
  load average every 5 seconds, starts a job only when its card and the box have headroom, pauses the
  youngest job when RAM runs low, and requeues it when memory is critical. Two of six texture bakes started
  together had been killed by the kernel, and their work lost. Not yet run on a live rental.
- `skills/vast-gpu/references/long-jobs.md`: how to use the guard, how to make jobs resumable, and the rules
  that came out of the December rentals (end the rental yourself, build the scene on the box, one render
  process per card, stop jobs by PID, absolute render paths).
- The skill points at both.

## 0.1.2 (2026-12-11)

A rental ran 7.5 hours past its deadline: its on-box watchdog fired, the single stop request failed, and
nothing recorded it.

- The watchdog repeats the stop request every minute until the instance is gone, and logs every attempt
  (attempt number, curl's exit code and output, time) to `/var/log/vast-watchdog.log` on the box.
- Every result's `spend` block carries `warnings` while a rental in the ledger is past its deadline
  and not yet seen stopped.
- `extend` on such a rental no longer says the watchdog has fired; it says to check `instances`.
- `instances` no longer ends a rental in the ledger when Vast lists it as `offline`: a host dropped off for a
  few minutes and came back still running, but the ledger had closed it and the spend meter went blank. A
  rental closed that way by 0.1.1 is reopened when it is seen running.
- Why the one request failed is not known: the box was stopped before its state was looked at.
  The new watchdog has run only against a fake `curl`, not on a live host.

## 0.1.1 (2026-11-19)

Fixes from the first live run (two one-hour rentals of an RTX 3090; `UNVERIFIED.md` has the results).

- `quote` and `rent` found no offer: Vast matches nothing on an `id` filter. The offer is now looked up
  by `ask_contract_id`.
- `instances` answered HTTP 410: the v0 list is retired. That one call now goes to `/api/v1/instances/`.
- The `blender` environment never installed: download.blender.org answers 403 to wget and curl. It now
  installs Blender 5.2.1 LTS from a mirror (two mirrors, then blender.org), checked against a sha256
  pinned in `recipes.json`. A failed install leaves `.blender-failed` and `logs/blender-install.log`,
  and the `ready` recipe shows them.
- A background start (`run_shell` with `background`, or a background recipe) hung for 60 s and returned
  no `job_id`, though the job ran. The job now gets its own session with stdin, stdout and stderr away
  from ssh, ssh itself reads from the null device, and a start that still times out returns the `job_id`
  with `start_confirmed: false`. Not yet tried on a live host.
- `quote` shows `disk_dph_estimate`, `dph_with_disk_estimate` and `worst_case_cost_with_disk_usd`: the
  listed price does not include the disk asked for. The band and the ledger still use the listed price.
- `verified` on an offer is read from Vast's `verification` field (it was always null).
- `search_offers` takes `min_cuda`; each environment states its `cuda`, and `quote` warns when a host
  lists less.

## 0.1.0 (2026-11-19)

- First version: the `vast` MCP server (stdlib) with offer search, quotes priced against biweekly
  per-price-band hour budgets (`limits.json`), confirm-gated renting with an on-box stop watchdog, ssh/scp
  transfer inside fixed folders, typed recipes (`recipes.json`: Blender 4.2.3 LTS, ComfyUI v0.3.10),
  background jobs, ssh tunnels, stop/destroy/reap, and a spend meter on every result.
- The `vast-gpu` skill and the `/vast-status` command.
- Not yet run against a live account (`UNVERIFIED.md`).
