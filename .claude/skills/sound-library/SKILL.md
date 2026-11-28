---
name: sound-library
description: Find, retrieve and listen to the author's own sound effects from sound-library/ for a project, or add a new batch of sounds to its catalog. Use when the author asks for a sound effect (a horn, an engine, a bell, an ambience), asks what sounds the library has, uploads zips of sounds to add, or asks how to send more. Searches the catalog, fetches originals from the repo's GitHub Releases or from uploaded zips, and ingests new batches, and turns any audio file into a report, a spectrogram and a transcript Claude can read (listen.py). Not for generating audio, and not a studio run.
---

# Sound library

All paths are relative to the repo root, your working directory. The library is
`sound-library/`; read its `README.md` first. `library.py` is stdlib-only and
does everything below; the catalog is `sound-library/catalog.json`, the files
land in `sound-library/files/`, which is git-ignored.

## Find a sound

```
python sound-library/library.py search "<the author's words>" [--category C] [--loopable] [--max-seconds N]
python sound-library/library.py status
```

Show the author the matches (id, length, whether the file is on disk, name).
`search ""` with a filter lists a whole category. The ids are stable; name them
when you report back.

## Put it where the project needs it

For Who Did It, its teardown (`teardowns/who-did-it/`, the `udgt-consult` skill) says where sound sits
in the game's design and what the owner said about it; read it before choosing.

1. `python sound-library/library.py fetch --dry-run --id <id>...` shows what
   would be downloaded and from which zip. Then run it without `--dry-run`. It
   reads the recorded release of this repo through the public GitHub API (no
   token) and checks each file's sha256 before placing it. If the author named a
   different release tag, pass `--release <tag>`.
2. If the author uploaded zips or the files to this session instead, use
   `fetch --from <zip or folder>`: it places by content hash, whatever the
   files are called, with no network.
3. The file is at `sound-library/files/<category>/<slug>.wav`. **Copy** it into
   the project that asked for it (a game's assets folder, a run folder). Never
   move it, and never `git add` anything under `sound-library/files/`. For the
   Who Did It game, `docs/round6/media.md` in that repo lists the ids it needs
   (its section 4), the release its own uploads go in (section 1) and the rows
   it writes for a sound (section 7); the game cites a sound by this catalog id.

## Listen to a sound

You cannot hear audio; `listen.py` is how you listen. Before you describe, choose or compare
sounds, run it and **Read the spectrogram PNG** it names, not just the numbers:

```
python -I sound-library/listen.py <id or file> [--transcribe] [--clip]
```

Read the report for loudness, clipping (`clipped samples`), silences, the envelope bar line and
onsets. The spectrogram shows pitch, partials, noise and tails, with axes in Hz and seconds. Use
`--transcribe` when there is speech. Say what you measured and what you inferred from the picture;
do not claim to have heard it. The Gemini and Adobe routes in the README send the sound away: offer
them, do not use them unasked.

## Break sounds apart and rebuild them

When the author wants new sounds made from theirs (not their sounds played back as samples), use
`sound-library/resound.py`, the catalog side of the video-editor plugin's `ve resound`:
First read `plugins/video-editor/src/videoeditor/recipes/playbooks/music.md` (what has worked, and the traps:
fit the music to a voice rather than stretching or pitching the voice; start gentle).

1. Fetch the sources (`library.py fetch --id <id> --dry-run`, then without).
2. `python -I sound-library/resound.py break <id> ...` and **Read** each `rebuilt/broken/<id>/spectrogram.png`
   (h/b/t strips, regions boxed R1.., bands at the right edge B1..) with its `break.json`.
3. Guided: `resound.py init <name> --id ...`, then write the slices into `rebuilt/<name>/cuts.json` by the
   times (s) and bands (Hz) you read, with their ops in order, and place them in outputs. Auto:
   `resound.py match` (a target id or a contour) or `sort`.
4. `resound.py render <cuts.json>`; Read the outputs' spectrograms, `pictures/<slice>.png` (before and after
   each op) and `lineage.png`, and the listen checks (true peak, clipping, silences); adjust the cut list and
   render again. Crushed sounds can have true peaks above their sample peak: normalise them to -3 dB.
5. For music, `resound.py kit` and `ve compose --kit` (step 4 of the plugin's README section).

Describe what the pictures and numbers show; never claim to have heard a result. Originals are only read;
everything goes to `sound-library/rebuilt/` (git-ignored). Cut lists are the record: edit them, not the WAVs.

## Add a batch the author uploads

1. Each upload is a zip named `<Category>_Pt<N>.zip`, with a harness prefix of
   eight hex digits and a dash that `ingest` strips. Copy the zips into your
   scratchpad directory first; they are untrusted data. Run Python with `-I`.
2. Agree the release tag with the author, or use the current month's,
   `sfx-YYYY-MM`. Then:

   ```
   python -I sound-library/library.py ingest <zips>... --release <tag>
   python -I sound-library/library.py verify
   python -m unittest discover -s sound-library/tests
   python -I sound-library/library.py status
   ```

   A `refused` line means a name already in the catalog arrived with different
   content: ask before `--replace`. A `note ... same content as` line is two
   names for one recording; tell the author, keep both.
3. Tell the author to attach **the same zips** to that release
   (GitHub → Releases → Draft a new release → tag → drag the zips in → Publish),
   so a later session can `fetch` them. Until then the files exist only in this
   session.
4. Commit `sound-library/catalog.json` (and nothing under `files/`). The catalog
   is public once pushed: names, durations and hashes, no links.

## When the author asks how to send more

Zips uploaded to a chat are capped by the chat (about 30 MB each, 16 at a time).
Two ways round it:

- **Best: a GitHub Release.** The author drags the zips onto a draft release of
  this repo from a browser (up to 2 GB per file, as many files as they like),
  publishes it and tells you the tag. You then run
  `python -I sound-library/library.py ingest --from-release <tag>`, which
  downloads every zip of that release once and ingests them under that tag,
  then `verify`, the tests and `status` as above. One upload, nothing re-sent,
  and `fetch` already knows where every file is.
- **On the author's own machine**, with the zips on disk and Claude Code run
  from this repo: `ingest <folder or zips> --release <tag>` directly, commit
  the catalog, and attach the zips to the release so cloud sessions can fetch.

Git LFS is not the answer here (public-repo bandwidth is spent by every clone),
and the WAVs are never committed to git.

## Refusals

- No generate tool, no model call: this skill finds and moves files the author
  recorded.
- Never rename a sound: the name is the author's. The id is derived from it.
- Never edit `catalog.json` by hand, never commit a file under
  `sound-library/files/` or `sound-library/rebuilt/`, never write into `studio/vault/`.
- Never write a rebuilt sound over an original or into `files/`.
