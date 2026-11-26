# Sound library

The author's own sound effects, catalogued in one place so a project (a game,
a video, a studio run) can find a sound by what it is and have the file put on
disk.

| What | Versioned | |
|---|---|---|
| `catalog.json` | yes | one entry per sound: id, name, category, duration, sample rate, channels, bit depth, size, sha256, tags, and where its original is kept |
| `files/<category>/<slug>.<ext>` | **no** | the originals. A batch of ten zips is 230 MB; the library will be several GB |
| `library.py` | yes | `ingest`, `search`, `show`, `fetch`, `verify`, `status`. Stdlib only |
| `tests/` | yes | run on temporary folders with generated WAVs |

The originals live as zips attached to **GitHub Releases of this repo**, not in
git. A release holds any number of files up to 2 GB each, costs nothing, and is
uploaded from a browser; `fetch` reads the release through the public API and
needs no token. Git LFS was not chosen: a public repo's LFS bandwidth is spent by
every clone, and when it runs out the files are gone for the author too.

## Find a sound

```
python sound-library/library.py search "boat horn"
python sound-library/library.py search "" --category bus --max-seconds 3
python sound-library/library.py search "" --loopable
python sound-library/library.py show boats/deep-boat-horn
python sound-library/library.py status
```

`search` ranks by the words of the query against name, tags and category, and
marks each result `here` when the file is on disk. `--json` gives the same for a
script.

## Put a sound on disk

```
python sound-library/library.py fetch --dry-run --category boats
python sound-library/library.py fetch --id boats/deep-boat-horn --id bus/bus-hydraulic
python sound-library/library.py fetch --query "harley" --release SFX_2026_01
python sound-library/library.py fetch --category bicycle --from ~/Downloads/Bicycle_Pt1.zip --from ~/Downloads/Bicycle_Pt2.zip
```

Without `--from`, `fetch` downloads the zip each entry records from its release
(the recorded tag, or `--release`), takes the member out and checks its sha256
before placing it. One download serves every sound in that zip. With `--from`,
it takes the files from a local zip or folder by content hash, so the author's
own copies, or a zip uploaded to a session, work without the network and whatever
they are named. A sound already on disk is never downloaded again.

All 3,577 sounds in the catalog are in the release `SFX_2026_01`, in 23 zips of
at most about 350 MB (`Sounds_B01.zip` to `Sounds_B15.zip`, `Sounds_12.zip`, and
the themed packs `Atmospheres`, `Beautiful.Nature.Sound.FX`, `Big.City.Sound.FX`,
`Dark.Horror.Sound.FX`, `Dreamscore.2`, `Risers.Sound.FX` and `Who.Did.It`),
each holding `<category>/<file>.wav`. The catalog records only these 23; any
other zip attached to the release is not used by it. An entry's name is the
author's, the member name inside the zip is the cleaned file name.

The file lands at `sound-library/files/<category>/<slug>.wav`. Copy it into the
project that needs it; this folder is not versioned and is never added to git.

## Add a batch

1. Recordings are WAV, or M4A where that is what exists; both are read for
   duration, sample rate and channels. The author zips a batch per category (`Boats_Pt1.zip`, `Boats_Pt2.zip`...).
   The zip's name gives the category: `Motor_Bikes_Pt3.zip` → `motor-bikes`;
   `--category` overrides it. Folders inside the zip and macOS `__MACOSX`
   entries are fine.
2. Attach the zips to a release of this repo (GitHub → Releases → *Draft a new
   release*, tag for instance `SFX_2026_01`, drag the zips in, publish). The
   same zips, byte for byte, that are ingested; if a zip is rebuilt, `fetch`
   still finds each file by its hash.
3. Ingest, with that tag:

   ```
   python sound-library/library.py ingest Boats_Pt1.zip Boats_Pt2.zip --release SFX_2026_01
   python sound-library/library.py verify
   python -m unittest discover -s sound-library/tests
   ```

   Or, once the release is published, from anywhere with no copy of the zips:

   ```
   python sound-library/library.py ingest --from-release SFX_2026_01
   ```

   `ingest` prints `N new, N already there, N replaced, N refused`. A file whose
   name gives an id the catalog already holds with different content is refused
   unless `--replace`. Two files with the same content under different names are
   both kept; `ingest` and `verify` note the pair and neither fails on it.
4. Commit `catalog.json`. Nothing else here changes.

In a Claude Code session on this repo, the `sound-library` skill does steps 3
and 4 from uploaded zips and tells the author which release to attach them to.

## Listen to a sound

Claude cannot hear. `listen.py` turns a sound into a report it can read and two pictures it can
look at, all on this machine:

```
python sound-library/listen.py bicycle/bicycle-bell          # a catalog id, once fetched
python sound-library/listen.py path/to/take.wav --clip       # any file ffmpeg reads
python sound-library/listen.py interview.wav --transcribe    # add a timestamped transcript
```

| Part | From | What it tells |
|---|---|---|
| file | ffprobe | codec, duration, sample rate, channels, bit depth |
| loudness, levels | ffmpeg `ebur128`, `astats` | LUFS, loudness range, true peak, RMS, crest, DC offset, samples at full scale |
| silences | ffmpeg `silencedetect` | spans below -50 dBFS for 0.3 s or more |
| envelope, onsets | `listen.py` (stdlib) | 60 windows of level and rough brightness, a bar line, the moments the level jumps |
| `spectrogram.png`, `waveform.png` | ffmpeg | frequency over time (log scale, with axes), and the waveform per channel |
| speech (`--transcribe`) | faster-whisper, optional | segments with start and end times; `--model tiny/base/small`, `--language` |
| `clip.mp3` (`--clip`) | ffmpeg | the first 60 s as small mono MP3, for a hosted model that takes audio |

Output goes to `sound-library/.listen/<slug>/` (not versioned), or `--out`. Needs ffmpeg and
ffprobe; `pip install faster-whisper` for `--transcribe`, whose first use of a model downloads its
weights from Hugging Face. Nothing else touches the network. Exit codes: 0 done, 1 a step failed
(the report says which), 2 usage error.

Two hosted routes take audio too, and both send the sound away, so use them only for a sound the
author is content to send:

- **Gemini**, through the `gemini` MCP server (`ask-gemini` with `@<path>` to the clip). It needs
  the Gemini CLI on PATH and `GEMINI_API_KEY` (see `blender-gemini/README.md`); cloud sessions have
  neither unless the author sets them up, and `ask-gemini` then fails with `spawn gemini ENOENT`.
- **Adobe `media_summarize`**: upload the clip with `asset_initialize_file_upload`, a PUT and
  `asset_finalize_file_upload`, then pass the asset id. It summarizes spoken content only.

## Break sounds apart and rebuild them

`resound.py` is the catalog side of `ve resound` (the video-editor plugin, which takes only file paths). It
takes sounds apart, stresses the pieces and splices them into new sounds, choosing sources by catalog id, and
every step is written into a cut list (JSON) in which each slice carries its source's id and sha256:

```
python -I sound-library/resound.py break gym-boxing/boxing-bell hits/drums-hit   # every piece its own WAV
python -I sound-library/resound.py init my-sound --id gym-boxing/boxing-bell --id animals-cats/cute-cat-miauw
python -I sound-library/resound.py render sound-library/rebuilt/my-sound/cuts.json
python -I sound-library/resound.py match cat-from-others --corpus <ids> --target animals-cats/cute-cat-miauw
python -I sound-library/resound.py match sweep --corpus <ids> --contour '{"centroid": [80, 4000, 300]}' --length 6
python -I sound-library/resound.py sort dark-to-bright --corpus <ids> --by centroid
python -I sound-library/resound.py kit sound-library/rebuilt/kit/kit.json kick=<wav> bass=<wav>:A1 lead=<wav>
```

- `break` runs `listen.py` on the source first and hands its onsets and envelope to the breaker, so the time
  cuts come from the same analysis; then it cuts every way (time into hit, body and tail; equal-energy bands;
  the loudest spectrogram regions; harmonic and percussive layers; WORLD pitch, envelope, harmonic and noise
  parts for a pitched sound; Demucs stems with `--stems`), and runs `listen.py` on every piece (`checks.json`).
  Its `spectrogram.png` marks the segments, regions and bands to cut from.
- `init` writes a guided cut list to fill in: the sources' files and sha256 and their break spectrograms.
- `render` checks every slice's id and sha256 against the catalog, renders, and runs `listen.py` on every
  output: loudness (none for a sound under 0.4 s), true peak, clipped samples, silences. It writes each output
  with its spectrogram, a before-and-after picture of every op per slice, and `lineage.png`.
- `match` and `sort` are the auto modes (concatenative synthesis toward a target or contour, and pieces in
  order of a feature); they write the same kind of cut list, then render it.
- `kit` writes a kit for `ve compose --kit` (drum slots, and pitched slots with a root note, measured if not
  given): `python plugins/video-editor/bin/ve.py compose -o <dir> --kit <kit.json>`.

The ops and the cut-list format are in the video-editor plugin's README. The sounds must be on disk first
(`library.py fetch --id <id> --dry-run`, then without). Originals are only read: everything goes under
`sound-library/rebuilt/` (not versioned). Needs numpy and ffmpeg; pyworld for the WORLD parts and Demucs for
stems are optional. Nothing is sent anywhere.

## What it keeps, and what it does not

- Names are the author's, verbatim; the id is derived from them
  (`Riding Bike Wet Ground (loopable)` → `bicycle/riding-bike-wet-ground-loopable`).
  A name with `loop` in it marks the sound loopable.
- The catalog is versioned and the repo is public: a sound's name, duration and
  hash become public when pushed, and so does a zip attached to a release of a
  public repo. The catalog holds no link and no path.
- It is not a studio run. It writes nothing into `studio/vault/` or `studio/assets/`.
- Never edit `catalog.json` by hand; `ingest` and `--replace` are the ways in.

## Checking it

```
python -m unittest discover -s sound-library/tests
python sound-library/library.py verify
```

Exit codes: 0 done, 1 some items failed or refused, 2 usage error.
