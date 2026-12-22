# What went wrong on real rentals, and the rule for each

Read this before renting for more than an hour, and again before ending a rental. Written after December 2026, when a
fleet of eight boxes rendered about 400 Blender scenes. One box was destroyed with nothing saved, and four others were
out of reach for hours to days after being stopped. Two of those four never came back.

## The five rules

1. **Save as you go.** Every finished unit leaves the box when it finishes, not at the end.
2. **Never stop a box that holds unsaved work.** A stopped box gives up its GPU. If someone else rents it, the box will
   not start and its disk is out of reach.
3. **Destroy only on evidence.** `scripts/saved_check.py` says READY, a person or the main session has looked at the
   saved copies, and the user has said yes. A script never destroys on its own.
4. **"Nothing left to save" from an empty list is a failure,** not a pass.
5. **Never tell the user what is lost or saved without checking the destination.**

## Losing work

| What happened | Why | Do this |
|---|---|---|
| All boxes were stopped in the morning with most results still on them. After a restart, four would not start again. | A stop frees the GPU, and Vast rents it out. `start` then answers "Required resources are currently unavailable". | Keep the box running until it is saved. Watch the deadline: the on-box watchdog also *stops* the box, so `extend` before it fires. |
| A box was destroyed two minutes after a restart, with nothing saved. | An automatic check read an empty file list as "0 files unsaved" and an empty list of uploads as "all uploads verified". | Fail closed: no list, an empty list or zero verified copies is NOT READY. Test the checker with an empty list first. |
| The user was told three boxes' work was gone. Most of it had been saved by other boxes. The user approved destroying two boxes on that wrong information. | The report came from a list of which box owned which scene, not from the place the files were saved. | List the destination and compare before reporting a loss, and before asking for a decision that depends on it. |
| The loss was first described as "very little". | It was counted in machine time, not in the user's finished work. | Say what is gone, in the user's units (scenes, models), first. |
| Newer versions of some scenes existed only on one box. | Several boxes built the same scene, and an older run was the one saved. | Save the run time or a version with each result, and compare versions, not just names. |

## Money

| What happened | Why | Do this |
|---|---|---|
| The plugin's remaining budget was quoted as what the user had left. | `budget.remaining_usd` is the plugin's own cap. The real limit is `credit_usd` plus `balance_usd` from `account`. | Quote the smaller of the two. Check `account` before every rent, start and extend. |
| Credit fell by about $5 a day with nothing running. | Probably the disks of two stopped boxes: a stopped instance still bills its disk. Not confirmed on an invoice. | A stopped box is not free. Decide within a day: start it, or destroy it. |
| A box sat idle for 75 minutes after its uploads finished. | The watcher wrote READY to a log and exited; nothing told the session. | A watcher must end in something that wakes the session, or be checked on a timer. |
| A night plan needed more hours than were left before the deadline. | The start day was planned, not the finish. | Work back from the deadline: upload, setup, test, queue, save, check. |

## Starting a box

- **Upload is the slow part.** Home upload ran at about 0.4 to 0.7 MB/s, so 6 GB is 3 to 4 hours. Have the box fetch
  anything public itself. Copy from box to box for a second one, but keep a copy of every input off the boxes: they go
  away together.
- **Do one of each job type, end to end, before filling the queue:** build, render, save, check.
- **Test the login and one GPU render in the first five minutes.** Some hosts never allowed a login (`boot_log` shows
  why), and one had GPUs that failed with CUDA error 999. Destroy and pick another.
- Setups that install for an hour on a paid GPU should have been written and checked before the rental.
- Ask for the disk you need. An environment's default (30 GB) is far too small for a batch.
- Read the real CPU and RAM limits from `/sys/fs/cgroup/`: the box may show 64 threads with a quota of 20.
- A restarted box does not restart its job queue. Start it again yourself.

## Queues and scripts

- **Skipping finished work also skips improved work.** Two full passes ran without the step that mattered, because its
  output file was already there. When the code changes, remove or version the old output, and check one result's time.
- Run a small watchdog that restarts the queue if it dies. A crash in the queue script idled a whole box.
- Do not replace a script while jobs are reading it. Upload under a new name, then rename it.
- `pkill -f name` in an ssh command kills the ssh command's own shell. Put it in a script file, or stop by PID.
- Vast's login banner ("Have fun!") is mixed into command output. Search for the value you want; do not parse the
  whole text.
- Scripts written on Windows need LF line endings before they run on the box.
- Many downloads at once met rate limits (429) and dropped connections. Three at a time, in parts of about 60 MB, with
  retries, worked.
- The PC going to sleep stops uploads, downloads and watchers while the box keeps billing. Keep it awake.

## Saving results to GitHub

This worked for about 100 GB of results:

- One deploy key per box, for one repository, with write access. Never put the user's own token on a box. Remove the
  keys when the boxes are gone.
- One new branch per batch of about 1 GB, so nothing is overwritten and pushes can run side by side.
- Files over 95 MB are split into 90 MB parts, with a manifest of path, size, sha256 and part count.
- After each push compare `git ls-remote` with the local commit, then add the files to the ledger.
- GitHub is not meant for hundreds of gigabytes. For regular use, use object storage.
- A public repository makes the results public. Ask first.

## Ending a rental

1. No job is running, and the queue is empty or stopped.
2. On the box, make a fresh list of every file worth keeping: sha256, size, path. Include unfinished and intermediate
   files, or tell the user what is left out.
3. Make the same list from the destination. `python saved_check.py box.tsv saved.tsv --min-files N` says READY.
4. Open two or three saved files.
5. Show the user the counts, and get a yes.
6. `destroy`, then `instances` to confirm. Remove the box's keys.
