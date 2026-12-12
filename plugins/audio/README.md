# audio

Claude Code plugin for working with sound by conversation, on local files: take any sound apart and splice new
ones from it, pitch-correct and process a sung vocal, compose backing music as separate stems and MIDI (from
your own sounds if you like), separate a mix into stems, and mix and master stems to a loudness target. Every
decision is written down as a JSON you can edit (a cut list, a chain, a song, a mix spec) and every result comes
with pictures and numbers, because a model cannot listen: they are measurements, not a listening test.

| Piece | What it is |
|---|---|
| `audio` skill | Which command for which job, the order to run them in, and the rules (read the pictures, quote the numbers, never claim to have heard a sound) |
| `skills/audio/references/music.md` | Field notes: fit the music to a voice rather than the voice to the music, start gentle, the techniques that worked and the traps |
| `bin/au.py` | Launcher: runs the CLI from the plugin folder or the install cache, no `pip install` |
| `src/audiotools/` | The CLI (`au`): `separate`, `tune`, `compose`, `resound`, `vocal`, `repair`, `follow`, `mix`, `doctor` |
| `/au-doctor` command | Runs `au doctor` and reports what is missing |

## Install

```
/plugin marketplace add groot99-droid/Pipelines-Plugin
/plugin install audio@rosw
```

## Setup

Required: Python 3.10+, `ffmpeg` and `ffprobe` on `PATH`, and `pip install numpy pillow`. Run
`python plugins/audio/bin/au.py doctor` to see what is missing.

| Extra (pip) | Adds | For |
|---|---|---|
| `pyworld` (MIT) | the WORLD vocoder | `au tune` (its `--report` works without it), the vocal chain's pitch and harmony stages, formant shifts, resound's WORLD parts |
| `demucs>=4.1` (MIT) | stem separation | `au separate`, `au tune --separate`, resound's stem layers. Several GB with torch; about 1.5x track length on CPU; the model weights download on first use |

These tools were first built inside the video-editor plugin as `ve tune`, `ve compose`, `ve resound`, `ve vocal`
and `ve mix`; the flags and files are unchanged.

## Pitch correction (`au tune`)

Not a recipe: a standalone audio command, like `au separate`.

```
au tune vocal.wav --key "A minor"                    # natural: 60 ms retune speed, vibrato kept
au tune vocal.wav --key "A minor" --speed 0          # the hard, robotic snap
au tune song.wav --separate --key C --speed 30       # a full song: Demucs takes the vocal out, then remixes
au tune vocal.wav --report                           # analyse only: cents off the key, a pitch picture
au tune a_cappella.wav --ref auto --key chromatic    # the singer's own tuning, no scale imposed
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

## Composing music as stems (`au compose`)

Not a recipe: a standalone audio command. It writes a short song and renders every part as its own stem, with
the MIDI beside it. No extra, no SoundFont, no model, no network: a small numpy synthesiser.

```
au compose -o song                                         # pop, A minor, 16 bars + a 1-bar ending
au compose -o lofi --style lofi --key "D dorian" --seed 3  # styles: pop, lofi, rock, ambient, hyperpop
au compose -o hp --style hyperpop --kit kit.json --kit-only  # every sound from the kit (resound outputs)
au compose -o s --progression "C G Am F" --key C --tempo 96
au compose -o s --progression "i VI III VII" --parts bass,chords,lead
au compose -o s2 --spec song/song.json                      # re-render; hand-edited parts are kept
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
tracked from its stem with `au tune`'s YIN, as the share on the key's notes and cents off them; and
`scope.png` (piano roll, stem waveforms, a goniometer of the mix) and `spectrum.png`. It sounds like a
programmed synth arrangement, not a produced record, and has no vocals: sing over it and `au tune` the take
with the same `--key`.

`--kit kit.json` plays local WAVs instead of the synth for the slots it names: `kick`, `snare`, `hat`, `ohat`,
`crash` replace those drum hits; `bass`, `chords`, `lead` are pitched slots, each resampled from its `root` note
to every note it plays (so a higher note is also shorter, as in a sampler without time-stretch). Each file's
sha256 is recorded, so a kit whose file has changed is refused, and `song.json` records the kit. `au resound kit`
writes one; a pitched slot's root is measured with YIN when it is not given. Pass `--kit` again when re-rendering
with `--spec`.

`--kit-only` refuses to fall back to the synth: every part the song uses must have a kit slot, so a beat can be
built only from rebuilt sounds. When a slot's WAV is an `au resound` output, the `<wav>.json` sidecar beside it
names the catalog sounds it was cut from; those ids go into `song.json` and the report (`kit_sources`), so the
lineage reaches the song.

**`hyperpop`** (150-170 bpm, default 160): a sliding, saturated 808 (it glides into each new note and jumps an
octave on the last hit of every other bar), trap hats with 6- and 8-note rolls rising in velocity, supersaw
chords (seven detuned saws, stereo), the chords and bass ducked under the kick (sidechain; the report gives each
part's ducking), a half-time section between two drops, and abrupt stops: the last beat before each new section
is silent. A tempo outside 150-170 is played but warned about.

Four instruments no style uses yet, for accompaniment written against a sung take: `piano` (struck strings with
stretched partials, the hammer's strike point and felt, a two-stage decay from three unison strings, a hammer and
soundboard knock, dampers), `violin` (a small section, bowed, with delayed vibrato), `cello` (three players through
a modal wooden body; short notes are spiccato strokes, long ones bowed) and `sax` (a tenor, brighter when louder,
with breath, a scoop into each note and early vibrato), all through
`compose.render_note(inst, midi, dur_s, vel, sr, ref=...)`; `compose.render_sax_line` plays a legato sax line.

## Breaking sounds apart and rebuilding them (`au resound`)

Not a recipe: a standalone audio command for sound design. It takes sounds apart, stresses the pieces and
splices them into new sounds, and every step is written into a cut list. It takes file paths only; choosing
sounds from a library by name belongs to whatever calls it. numpy and ffmpeg; pyworld (extra `tune`) for the
WORLD parts and Demucs (extra `stems`) for stems, both optional.

```
au resound break hit.wav -o hit-broken             # every piece its own WAV, plus cuts.json and spectrogram.png
au resound render cuts.json                        # outputs, slices, before/after pictures, lineage.png
au resound match --corpus a.wav b.wav --target voice.wav -o m/cuts.json --render m
au resound match --corpus a.wav b.wav --contour '{"centroid": [200, 4000, 300]}' --length 6 -o c/cuts.json
au resound sort --corpus a.wav b.wav --by centroid -o s/cuts.json --render s
au resound kit kit.json kick=k.wav snare=s.wav bass=drone.wav:A1 lead=meow.wav
au resound features hit.wav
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

## A studio vocal chain (`au vocal`)

Not a recipe: a standalone audio command. A take goes through a chain of ten stages written in a chain JSON, the
way a cut list writes down a rebuilt sound: deterministic (the same take through the same chain gives the same
bytes) and editable. Each stage is a numpy filter with its settings; every setting has a default, and an
unknown one is refused, so a typo cannot silently do nothing. It takes file paths only. numpy and ffmpeg;
pyworld (extra `tune`) for the pitch and harmony stages and for formant shifts.

```
au vocal presets                                          # natural, pop, hyperpop
au vocal init chain.json --preset hyperpop --key "A minor" --bpm 160
au vocal run take.wav --chain chain.json -o take-vocal    # or --preset pop, without a chain file
au vocal placeholder -o placeholder.wav                   # a synthetic voice, labelled as one, for testing
```

| # | stage | what it does |
|---|---|---|
| 1 | `cleanup` | high-pass (80-100 Hz, 4th order), gain staging to a working level (`level_db`, the RMS of the sung frames), a noise gate with hold and hysteresis, optional gentle spectral noise reduction |
| 2 | `pitch` | `au tune` (WORLD): `speed_ms` 0 is the hard snap, 60-120 keeps vibrato; the chain's `key` and `ref` |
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
compression, crunch, throws on every phrase end, and chops. `au vocal init` writes a preset out as a chain to edit.

**Chops** (`effects.chops`, a count). The processed dry lead is written as `chops/lead.wav`, its loudest
syllables become slices of a resound cut list (`chops/cuts.json`, pitched by `chops_pitch`, placed on an
eighth-note grid) and `au resound` renders it into `chops/render/`. Edit and re-render that cut list like any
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

## Repairing a take (`au repair`)

Eleven repairs, each a stage of a repair chain JSON in a fixed order, and a diagnosis that measures every problem
first and says which stages a take needs. numpy and ffmpeg only; it takes file paths only and sends nothing.

```
au repair presets                                         # gentle, voice, restore, and the eleven stages
au repair diagnose take.wav                               # measure each problem; ON where a rule of thumb is crossed
au repair init chain.json --from take.wav                 # a chain with only the diagnosed stages on
au repair run take.wav --chain chain.json -o take-repair --solo
au repair align first.wav second.wav third.wav -o aligned # separate takes or mics lined up with the first
```

| # | stage | the problem | how |
|---|---|---|---|
| 1 | `align` | timing & phase alignment | GCC-PHAT finds each channel's offset and polarity against the first (fractional samples); the move is kept only when it makes the channels agree better, so the honest offset of two spaced mics is left alone. `au repair align` does the same for separate files |
| 2 | `declip` | clipping & distortion repair | runs at the clip level (auto: 99.5 % of the peak) rebuilt by least-squares AR interpolation, kept at least as loud as the clip with the same sign; soft overdrive is reported (crest factor), not undone |
| 3 | `declick` | mouth clicks & transient repair | spikes in a short predictor's error, against a running median; rejected when long, in a row a pitch period apart, at a note's start, mostly below 2 kHz, or 46 dB under the take's peak; rebuilt with a predictor longer than the local pitch period, and a rebuild louder than the stretch it replaces is not kept |
| 4 | `lowend` | low-end wind & pop removal | a high-pass, then a cut below `pop_hz` wherever 20-100 Hz stands `threshold_db` over its own running level and the voice's (short: a pop; longer: wind) |
| 5 | `denoise` | noise & bleed removal | a decision-directed Wiener gain from the quietest 10 % of frames or a named stretch (`profile`); with `bleed_from`, a known source (the backing in the headphones) is lined up, its leak path fitted per frequency and subtracted, at most `bleed_db` per bin |
| 6 | `dereverb` | room & echo removal | a discrete echo found in the whitened signal's autocorrelation and cancelled by an inverse comb; then late reverberation suppressed from the RT60 measured on phrase ends (Lebart) |
| 7 | `resonance` | harshness & resonance taming | each frame's spectral envelope against the take's usual one: a band in `lo_hz`-`hi_hz` that stands out by `threshold_db` is cut there and then (`depth`, `max_cut_db`, `release_ms`); `bells` are fixed cuts the author confirmed |
| 8 | `nasal` | nasal high notes | the harmonic envelope of the voice's highest notes (from `split_midi`, by default the 95th percentile of its pitch) against that of its own lower notes; where the high notes stand more than `over_db` above in `lo_hz`-`hi_hz` (1.15-3.4 kHz), `amount` of the excess is cut (at most `max_cut_db`), only while the voice is high and ramped in over `ramp_st` semitones. A chain written before this stage loads with it off |
| 9 | `deess` | sibilance control | the vocal chain's split-band de-esser on 5-9 kHz |
| 10 | `breath` | breath & silence management | breaths (unvoiced, breathy centroid, 120-900 ms, between the noise floor and the voice) turned down by `breath_db`; room tone by `silence_db`; with `shorten_over_s`, silences longer than that cut down to it |
| 11 | `level` | volume leveling | a K-weighted rider moving each phrase toward the take's median (`amount`, `max_boost_db`, `max_cut_db`), never lifting the gaps |

**Presets.** `gentle` (every stage light), `voice` (firmer noise and room reduction, breaths down 12 dB, firmer
leveling), `restore` (everything at full strength). A chain from `init --from` turns on only the stages the
diagnosis found a problem for, and records each stage's finding under `diagnosis`.

**Output** (`-o`, a new folder): `repaired.wav`, `chain.json`, `checks.json` (each stage's measure before and
after, its own report, and the result's LUFS, true peak and clipped samples), `stages/NN-<stage>.png`; with
`--solo`, `solo/NN-<stage>.wav` (that stage alone on the take) and `removed/NN-<stage>.wav` (the take minus it:
what the stage took out, to check it took only the fault). The chain's `output` block sets the loudness target
(default -16 LUFS) and the peak ceiling.

**What the diagnosis measures.** Channel offset and the correlation that aligning would give; clipped runs and
crest factor; clicks a minute; pops and seconds of wind; noise floor and SNR; RT60 and any echo; how often a
band pokes out of the usual envelope, where, and how bright 2-5 kHz is; the sibilance band's share; how much more the high notes have in 1.15-3.4 kHz than the lower ones; breaths;
the spread of phrase levels. The ON lines are rules of thumb, written in `recommend()`; they are not a listening
test, and a stage off by the diagnosis can still be run.

## Following a rubato take (`au follow`)

A take sung without a click has no tempo to write to: its pulse wanders. `au follow` finds beats that follow it,
chosen from the take's own onsets, so accompaniment can be written against them instead of a fixed grid.

```
au follow take.wav -o take-follow                 # beats.json, click.wav, beats.png
au follow take.wav -o take-follow --steady 12     # steadier: a beat may differ less from the one before
au follow take.wav -o take-follow --lo 0.25 --hi 0.6 --pref 0.4   # count in shorter beats
```

Candidates are every onset (log-spectral flux peaks) plus a 50 ms grid, so a beat can fall in a held note or a
breath. A second-order dynamic program picks the path: each beat earns its onset strength, each interval is
penalised by how much it differs from the one before (`--steady`, log ratio squared) and weakly by how far it is
from `--pref` (`--pref-weight`), and every interval stays within `--lo`..`--hi` seconds.

**Output** (`-o`, a new folder): `beats.json` (`beats` and `onsets` in seconds, `bpm` per interval, `settings`,
and `stats`: the beat count, median interval, tempo range, the median change from one interval to the next, and
the share of beats within 50 ms of an onset), `click.wav` (the take with a click on every beat, to check against)
and `beats.png` (onset strength, onsets and beats above; the local tempo below). On the author's 58 s a cappella
take: 95 beats, median 0.61 s (98 bpm), ranging 71-133 bpm, 87% on an onset.

## Mixing and mastering stems (`au mix`)

Not a recipe: a standalone audio command, file paths only. Stems go in with a level, a pan and a role, and one
master comes out. Every setting is in a mix JSON (`kind: mix-spec`), like the cut lists and the vocal chain.

```
au mix init song.mix.json --stem beat=hp/mix.wav,role=beat --stem vox=take-vocal/vocal.wav,role=vocal,gain=-1 --target hyperpop
au mix run song.mix.json -o master                   # or --target -14 for streaming, --ceiling -1.5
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

## Tests

```
python -m unittest discover -s plugins/audio/tests     # from the repo root; needs ffmpeg, numpy, pillow
```

pyworld-dependent tests skip without it; Demucs is faked.
