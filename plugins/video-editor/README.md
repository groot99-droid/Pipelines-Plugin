# video-editor

Claude Code plugin for editing video by conversation. A short questionnaire picks **one** use-case recipe, so
vertical vs landscape and dialogue vs action choices never compete. The editing runs locally on ffmpeg and
local Whisper; no API keys are needed for any of it.

This plugin is the maintained version; the standalone Video-Editor repository it was moved in from is a
secondary copy.

| Piece | What it is |
|---|---|
| `video-editor` skill | Runs the questionnaire, follows the chosen recipe's playbook, and enforces the editing and publishing rules |
| `manim-video` skill | Production pipeline for Manim explainer overlays (vendored from video-use, see NOTICE) |
| `bin/ve.py` | Launcher: runs the CLI from the plugin folder or the install cache, no `pip install` |
| `src/videoeditor/` | The CLI (`ve`): questionnaire, recipes and playbooks, ffmpeg render, captions, reframe, publish |
| `video-editor-render-qa` agent | Read-only check of one finished render against its platform target (codec, size, frame rate, loudness, caption safe zone) |
| `/ve-doctor` command | Runs `ve doctor` and reports what is missing, by name only |
| `hooks/publish_guard.py` | A PreToolUse hook: a real `ve publish send --yes` needs a dry run for that platform first and still asks; `init` and `revoke` always ask |

## Install

```
/plugin marketplace add groot99-droid/Pipelines-Plugin
/plugin install video-editor@rosw
```

Then, in a folder of footage, ask for what you want ("cut the best clips from this interview into vertical
shorts with captions"). The skill starts by running `ve doctor` and asking the questionnaire.

## Setup

Required: Python 3.10+, `ffmpeg` and `ffprobe` on `PATH` (with the `subtitles` filter, i.e. libass), and
`pip install numpy pillow`. For transcription: `pip install faster-whisper` (free, local; the model downloads once).

Run `python plugins/video-editor/bin/ve.py doctor` (or `ve doctor`) to see what is missing. It prints names only,
never a credential value.

| Extra (pip, from this folder) | Adds | Improves |
|---|---|---|
| `.[speech]` | faster-whisper | local transcription (all dialogue recipes) |
| `.[speech-plus]` | whisperX | tighter word timing; optional speaker labels (needs a Hugging Face token for diarization; NLTK `punkt_tab` is fetched once). Several GB (torch) |
| `.[stems]` | Demucs | music under speech (`--clean-speech`), drums for action montages (`--stem drums`). About 1.5x track length on CPU |
| `.[tune]` | pyworld (WORLD vocoder, MIT) | `ve tune`: pitch correction. `ve tune --report` works without it |
| `.[publish]` | requests, keyring | `ve publish` |
| (Node 20.19+/22.13+) | Remotion template | `ve overlay --engine remotion`. Remotion is not open source: free for individuals, for-profit organisations of up to 3 people and non-profits, otherwise a company licence |

## Recipes

| Recipe | For |
|---|---|
| `highlight_clips` | pull the best moments from long dialogue; optional 9:16 reframe (centre, speaker pan, split screen) and captions |
| `long_form` | one polished edit: cut retakes, grade, caption, QA |
| `action_montage` | cut on every strike or beat via audio transients; no speech needed |
| `explainer` (add-on) | animated overlays: PIL cards built in, Remotion template, Manim on demand |

A new use case is a recipe module, a playbook and one branch in the questionnaire.

## Pitch correction (`ve tune`)

Not a recipe: a standalone audio command, like `ve separate`.

```
ve tune vocal.wav --key "A minor"                    # natural: 60 ms retune speed, vibrato kept
ve tune vocal.wav --key "A minor" --speed 0          # the hard, robotic snap
ve tune song.wav --separate --key C --speed 30       # a full song: Demucs takes the vocal out, then remixes
ve tune vocal.wav --report                           # analyse only: cents off the key, a pitch picture
ve tune a_cappella.wav --ref auto --key chromatic    # the singer's own tuning, no scale imposed
```

`--ref` is the tuning reference (A4 in Hz, default 440). Singers without accompaniment often sit a fraction of a
semitone off 440; pulling them onto it moves every note. `--ref auto` estimates their own reference from the held
notes (slides are ignored), and every report says where it sits and suggests `--ref auto` when it is more than
15 cents away. `--key chromatic` snaps to the nearest semitone and is the safe choice when the key is unknown or
the singer drifts; a detected key that correlates weakly (r < 0.6) is flagged as a guess. The output keeps the
input's channel count and loudness.

YIN tracks the pitch every 10 ms; each note is chosen from the pitch averaged over about one vibrato cycle,
with hysteresis, and the correction toward it is smoothed by the retune speed (`--speed` ms) and scaled by
`--amount`. The WORLD vocoder (`pyworld`) swaps the pitch and keeps the voice's spectral envelope, so the
timbre stays; breaths and consonants are the original samples. The corrected vocal keeps the input's level,
with a soft knee on WORLD's brief transients. `--key auto` (the default) detects a major or minor key from
the vocal: check it. Scales: major, minor, harmonic/melodic minor, the modes, pentatonics, blues, chromatic,
or a note list (`"C D E G A"`).

Beside the output it writes `<name>.tune.json` (key, cents off before and after) and `<name>.pitch.png`
(the sung pitch in grey, the corrected in orange, the scale's notes as lines), and with `--separate`
`<name>.vocal.wav`. Nothing touches the network.

## Composing music as stems (`ve compose`)

Not a recipe: a standalone audio command. It writes a short song and renders every part as its own stem, with
the MIDI beside it. No extra, no SoundFont, no model, no network: a small numpy synthesiser.

```
ve compose -o song                                         # pop, A minor, 16 bars + a 1-bar ending
ve compose -o lofi --style lofi --key "D dorian" --seed 3  # styles: pop, lofi, rock, ambient, hyperpop
ve compose -o hp --style hyperpop --kit kit.json --kit-only  # every sound from the kit (resound outputs)
ve compose -o s --progression "C G Am F" --key C --tempo 96
ve compose -o s --progression "i VI III VII" --parts bass,chords,lead
ve compose -o s2 --spec song/song.json                      # re-render; hand-edited parts are kept
```

Four parts (drums, bass, chords, lead) are generated from a seed: the same settings give the same song.
The progression is one chord per bar, cycled; chord symbols (`Am`, `G7`, `Cmaj7`, `Bdim`) or numerals in the
key (`i`, `VI`, `bVII`, `V7`, `ii°`). Default sections: intro 4 bars (chords and drums), main, outro 4 (chords and
bass), and a one-bar ending on the tonic. 4/4 only.

It writes `stems/<part>.wav` (stereo, all the same length and starting at 0, so they line up in any DAW),
`mix.wav` (exactly their sum), `song.mid` (one track per part, drums on channel 10), `midi/<part>.mid` and
`song.json`, every note as `[start_beat, pitch, dur_beats, velocity]`. Edit a part's notes and re-run with
`--spec`: a part whose notes no longer match the digest they were generated with is kept as written, and the
others are generated again from the settings, so a new seed or key still applies to them.

Then it checks what it wrote, reading the files back: each stem's peak, RMS, clipped samples and silence; a
null test of the mix against the stems; the mix's loudness (ebur128) and L/R correlation; the lead's pitch,
tracked from its stem with `ve tune`'s YIN, as the share on the key's notes and cents off them; and
`scope.png` (piano roll, stem waveforms, a goniometer of the mix) and `spectrum.png`. It sounds like a
programmed synth arrangement, not a produced record, and has no vocals: sing over it and `ve tune` the take
with the same `--key`.

`--kit kit.json` plays local WAVs instead of the synth for the slots it names: `kick`, `snare`, `hat`, `ohat`,
`crash` replace those drum hits; `bass`, `chords`, `lead` are pitched slots, each resampled from its `root` note
to every note it plays (so a higher note is also shorter, as in a sampler without time-stretch). Each file's
sha256 is recorded, so a kit whose file has changed is refused, and `song.json` records the kit. `ve resound kit`
writes one; a pitched slot's root is measured with YIN when it is not given. Pass `--kit` again when re-rendering
with `--spec`.

`--kit-only` refuses to fall back to the synth: every part the song uses must have a kit slot, so a beat can be
built only from rebuilt sounds. When a slot's WAV is a `ve resound` output, the `<wav>.json` sidecar beside it
names the catalog sounds it was cut from; those ids go into `song.json` and the report (`kit_sources`), so the
lineage reaches the song.

**`hyperpop`** (150-170 bpm, default 160): a sliding, saturated 808 (it glides into each new note and jumps an
octave on the last hit of every other bar), trap hats with 6- and 8-note rolls rising in velocity, supersaw
chords (seven detuned saws, stereo), the chords and bass ducked under the kick (sidechain; the report gives each
part's ducking), a half-time section between two drops, and abrupt stops: the last beat before each new section
is silent. A tempo outside 150-170 is played but warned about.

## Breaking sounds apart and rebuilding them (`ve resound`)

Not a recipe: a standalone audio command for sound design. It takes sounds apart, stresses the pieces and
splices them into new sounds, and every step is written into a cut list. It takes file paths only; choosing
sounds from a library by name belongs to whatever calls it. numpy and ffmpeg; pyworld (extra `tune`) for the
WORLD parts and Demucs (extra `stems`) for stems, both optional.

```
ve resound break hit.wav -o hit-broken             # every piece its own WAV, plus cuts.json and spectrogram.png
ve resound render cuts.json                        # outputs, slices, before/after pictures, lineage.png
ve resound match --corpus a.wav b.wav --target voice.wav -o m/cuts.json --render m
ve resound match --corpus a.wav b.wav --contour '{"centroid": [200, 4000, 300]}' --length 6 -o c/cuts.json
ve resound sort --corpus a.wav b.wav --by centroid -o s/cuts.json --render s
ve resound kit kit.json kick=k.wav snare=s.wav bass=drone.wav:A1 lead=meow.wav
ve resound features hit.wav
```

**Break** cuts a sound every way at once. *Time*: segments at the onsets and level rises (given with
`--analysis`, a JSON with `onsets` and `envelope`, or found from the spectral flux), each split into hit (onset
to 6 dB below the peak), body and tail (from 24 dB below). *Bands*: frequency bands that each hold an equal share
of the energy. *Regions*: the loudest time x frequency blobs of the STFT, as rectangles. *HPSS*: the harmonic and
percussive layers (median filtering). *WORLD*: for a sound with a clear pitch in 10 % or more of it, the pitch
curve, the spectral envelope, the harmonic part and the noise part. *Stems* with `--stems`. Breaking writes a cut
list and renders it, so every piece traces back to the source's sha256.

**Cut list** (`kind: resound-cutlist`). `files` maps a sha256 to a path relative to the cut list. Each slice
gives its source `id`, `sha256`, `t` [start, end] s, `band` [lo, hi] Hz or null, `layer` (`full`, `harmonic`,
`percussive`, `world-pitch`, `world-envelope`, `world-harmonic`, `world-noise`, `stem:<name>`) and `ops` in
order. Ops: `gain`, `reverse`, `stretch` (phase vocoder; PaulStretch from 3x), `freeze` (one frame held into a
drone), `pitch` (semitones, any distance), `crush` (bits, sample-and-hold rate), `granulate`, `cross` (another
slice's spectral envelope on this one, or on its harmonic or noise layer), `world` (pitch curve, envelope or
aperiodicity from other slices), `band`, `fade`, `trim`, `loop`, `normalize`, and for hyperpop: `glide` (a pitch slide over time, from and
to in semitones, played as a sampler plays it, so a slide up shortens the rest: an 808), `saturate` (`soft`,
`hard`, `fold` wavefolding, `warm`, `tape` or `crunch`, with `drive` in dB and `mix`, oversampled), `stutter`
(a grain repeated at a `rate` per second or a `note` value at a `bpm`, `times` repeats, optionally `shrink`ing
so the roll speeds up, with a gain and pitch step per repeat), `formant` (a formant shift through WORLD, with an
optional pitch shift: chipmunk above 1, demonic below) and `filter_sweep` (a resonant `lowpass` or `highpass`
whose cutoff moves `from` and `to` Hz over `time`, with `q`, 2 or 4 poles). Each output places slices `at`
times with a gain and fades, then its own ops and a peak. Rendering checks every file's sha256 first, and is
deterministic: the randomness of each op is seeded from the cut list's seed, the slice and the op's place, so
the same cut list gives the same bytes. An output never clips: one that would is scaled to -1 dBFS and the
report says by how much.

**Render** writes `outputs/<name>.wav`, its spectrogram and a JSON with its lineage (every slice, its source id,
sha256, times, band and ops, and the donors of `cross` and `world`); `slices/<name>.wav`; `pictures/<slice>.png`,
one spectrogram row per stage, before and after every op; and `lineage.png`, the sources with their cut regions
boxed, the slices and their ops, and the outputs they made.

**Auto.** `match` is corpus-based concatenative synthesis: every corpus sound is cut into 80 ms units (40 ms
hop) measured for brightness (centroid), noisiness (flatness), level, onset strength and band-energy shape; a
target sound, or a drawn contour of breakpoints, is measured the same way; a Viterbi pass picks a unit for every
step, preferring to play on through a source over jumping (`--jump-cost`); runs of consecutive units become
slices, level-matched with a gain op. `sort` breaks the corpus at its onsets and lays the hit, body or tail
pieces out in order of one feature. Both write an ordinary cut list (mode `auto-match` or `auto-sort`, with an
`auto` block recording the settings and choices), to render, read and edit like a hand-written one.

**Guided.** Read a break's `spectrogram.png` (hit/body/tail strips, regions boxed, bands at the right edge),
name regions by time and band as slices, give them ops, place them, render, Read the output's spectrogram and
the before/after pictures, and adjust. Describe what the pictures and numbers show; they are not listening.

## A studio vocal chain (`ve vocal`)

Not a recipe: a standalone audio command. A take goes through a chain of ten stages written in a chain JSON, the
way a cut list writes down a rebuilt sound: deterministic (the same take through the same chain gives the same
bytes) and editable. Each stage is a numpy filter with its settings; every setting has a default, and an
unknown one is refused, so a typo cannot silently do nothing. It takes file paths only. numpy and ffmpeg;
pyworld (extra `tune`) for the pitch and harmony stages and for formant shifts.

```
ve vocal presets                                          # natural, pop, hyperpop
ve vocal init chain.json --preset hyperpop --key "A minor" --bpm 160
ve vocal run take.wav --chain chain.json -o take-vocal    # or --preset pop, without a chain file
ve vocal placeholder -o placeholder.wav                   # a synthetic voice, labelled as one, for testing
```

| # | stage | what it does |
|---|---|---|
| 1 | `cleanup` | high-pass (80-100 Hz, 4th order), gain staging to a working level (`level_db`, the RMS of the sung frames), a noise gate with hold and hysteresis, optional gentle spectral noise reduction |
| 2 | `pitch` | `ve tune` (WORLD): `speed_ms` 0 is the hard snap, 60-120 keeps vibrato; the chain's `key` and `ref` |
| 3 | `eq` | subtractive bells: mud at 200-400 Hz, boxiness at 500-900 Hz |
| 4 | `air` | a high shelf at 10-12 kHz, and an optional exciter (the top of the voice saturated, its new harmonics added above half the shelf frequency) |
| 5 | `deess` | split-band: when 5-9 kHz comes within `threshold_db` of the whole frame, that band alone is turned down (ratio, `max_cut_db`); after the air boost |
| 6 | `compress` | a fast peak compressor, a slow RMS level compressor, and a parallel (heavily compressed) copy blended in; makeup restores the sung level |
| 7 | `saturate` | `warm`, `tape`, `crunch`, `soft`, `hard` or `fold`, at 4x oversampling, blended by `mix`; `tone_hz` low-passes the shaped signal only |
| 8 | `double` | detuned (cents), delayed copies panned wide; with `formant` other than 1 they are rebuilt through WORLD (chipmunk above 1, demonic below) |
| 9 | `harmony` | copies moved by scale steps in the key (`third`, `fourth`, `fifth`, `sixth`, `octave`, and the same below), keeping the lead's bends; WORLD |
| 10 | `effects` | delay throws on phrase ends (every Nth phrase, a note value at the chain's `bpm` or ms, ping-pong), reverb (seeded, pre-delayed), a formant shift of the lead, and vocal chops |

**Presets.** `natural`: a gentle tune that keeps vibrato, small cuts, a little air, gentle compression, no doubles,
a short room. `pop`: a quick tune, firm two-stage and parallel compression, warm saturation, a pair of tight
doubles, throws on every second phrase end, a plate-length reverb. `hyperpop`: hard tune, formant-shifted
doubles (one chipmunk, one demonic), an octave-up harmony, very bright air with a strong exciter, heavy
compression, crunch, throws on every phrase end, and chops. `ve vocal init` writes a preset out as a chain to edit.

**Chops** (`effects.chops`, a count). The processed dry lead is written as `chops/lead.wav`, its loudest
syllables become slices of a resound cut list (`chops/cuts.json`, pitched by `chops_pitch`, placed on an
eighth-note grid) and `ve resound` renders it into `chops/render/`. Edit and re-render that cut list like any
other; it is material for a beat.

**Output** (`-o`, default `<take>-vocal/`): `vocal.wav` (stereo: lead, doubles, harmonies and effects, with the
reverb and delay tails), `lead.wav` (the dry processed lead, mono, after saturation), `chain.json` (the chain as
run), `checks.json`, `stages/NN-<stage>.png` and `pitch.png`. The chain's `output` block sets the true-peak
ceiling (default -1 dBTP) and an optional loudness target. The take is never written; an `-o` that would
overwrite it is refused.

**Checks.** For every stage a before-and-after spectrogram (the 5-9 kHz band marked) with its numbers: LUFS,
true peak, the sibilance band's loudest 5 % and its share of the energy, clipped samples. The compressors' gain
reduction (maximum, mean while reducing, share of time), the gate's closed share, the de-esser's cuts, the
pitch picture and cents off the key before and after, and for the result LUFS (numpy BS.1770 and ffmpeg's
ebur128), true peak (4x oversampled), clipped samples and L/R correlation. These say what changed; they are not
a listening test.

## Mixing and mastering stems (`ve mix`)

Not a recipe: a standalone audio command, file paths only. Stems go in with a level, a pan and a role, and one
master comes out. Every setting is in a mix JSON (`kind: mix-spec`), like the cut lists and the vocal chain.

```
ve mix init song.mix.json --stem beat=hp/mix.wav,role=beat --stem vox=take-vocal/vocal.wav,role=vocal,gain=-1 --target hyperpop
ve mix run song.mix.json -o master                   # or --target -14 for streaming, --ceiling -1.5
```

- **Stems.** `gain_db` (-60 to +24), `pan` (-1 to 1: a mono stem is panned at equal power, a stereo stem
  balanced), `role`: `vocal`, `beat` or `other`. Each stem's sha256 is written into `mix.json`; a spec that
  pins one is refused if the file has changed.
- **Duck.** The `beat` stems are turned down while the `vocal` stems sing (sidechain, the vocal as the key):
  `depth_db` (default 4), a threshold `below_vocal_db` under the vocal's sung level (12), attack, release, ratio.
- **Bus.** The sum is staged to -18 LUFS, then a gentle RMS compressor (glue: threshold -22, ratio 2).
- **Master.** A gain to the target (`hyperpop` -9 LUFS, `streaming` -14, `club` -8, `podcast` -16, or a number),
  then a look-ahead true-peak limiter to the ceiling (default -1 dBTP). If the limiter's work leaves the result
  short of the target, the gain is raised and the master redone, up to four passes.

**Output** (`-o`, default `<spec>-master/`): `mix.wav` (stereo, 16-bit), `mix.json` (the spec as run, with
absolute paths and each stem's sha256), `report.json`, `scope.png` and `spectrum.png`. A folder whose `mix.wav`
is one of the stems is refused.

**Report.** Each stem's loudness and true peak after level and pan; how far and how often the beat ducked; the
bus compressor's and the limiter's gain reduction; and for the master integrated loudness (numpy BS.1770 and
ffmpeg's ebur128), true peak (4x oversampled, and ffmpeg's), clipped samples, L/R correlation and crest.
Warnings: a missed target, a peak over the ceiling, clipping, a correlation under 0.2, and a limiter taking more
than 8 dB. `scope.png` shows the stems, the ducking gain, the master, short-term loudness against the target,
and a goniometer. These are measurements, not a listening test.

## Publishing (`ve publish`)

Official platform APIs only: no passwords, cookies, headless login or user-agent spoofing. **Dry run by default;
private or draft by default** wherever a platform has one; nothing sends without `--yes` (one platform per
command); Bluesky and X have no private mode and refuse without `--public` (X also needs `--accept-cost`); an
idempotency ledger stops an identical re-send. Credentials live in the OS keyring or `VE_<PLATFORM>_*`
environment variables, never in a file, and never in this plugin.

| Platform | Default (no `--public`) | `--public` |
|---|---|---|
| YouTube | private upload | public |
| Mastodon | followers-only | public |
| LinkedIn | connections-only (no draft exists for API posts) | public |
| TikTok | inbox upload, finish in the app (caption not sent) | Direct Post |
| Instagram Reels | container prepared, not published | publish |
| Bluesky | refused | public |
| X | refused | public + `--accept-cost` |

`ve publish handoff` needs no API at all: it prints where to upload and the caption to paste.

## What is not verified

- **`ve publish` has never been run against a live account.** Request shapes follow the platforms' official
  docs and are tested against a fake network and a local HTTP server. Open points to check on first real use
  (Bluesky's video service-auth audience, LinkedIn's person id, localhost redirects for LinkedIn/TikTok,
  Instagram resumable upload, X media billing) are listed in `UNVERIFIED.md`, with the rest of what is deferred.
- whisperX **speaker diarization** was not run (needs a Hugging Face token); real footage and real human speech
  were not used (all runs were on synthetic fixtures); GPU paths and Remotion-beyond-our-template
  engines were not run.
- Local Whisper normalizes fillers ("um", "uh"), so filler removal is best-effort.

## Tests

```
python -m unittest discover -s plugins/video-editor/tests     # from the repo root; needs ffmpeg, numpy, pillow, requests
```

The tests run without installing the package and need none of the optional extras (their backends are faked).
