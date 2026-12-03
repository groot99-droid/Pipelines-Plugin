# Changelog

## Unreleased

- **The audio tools moved to the audio plugin.** `ve tune`, `compose`, `resound`, `vocal` and `mix` (with their
  tests, docs and the music field notes) are now `au tune`, `au compose`, `au resound`, `au vocal` and `au mix`,
  unchanged; `ve <cmd>` prints where each went. `ve separate` stays. `core/stems.py` is shared byte for byte with
  the audio plugin (a test in each checks), and its install hint is now `pip install 'demucs>=4.1'`. The `tune`
  extra is gone from this plugin. The entries below that name a moved command describe it before the move.
- Playbook `music.md` (now in the audio plugin) (read before resound, compose --kit, vocal or mix work):
  fit the music to the voice (tempo, key, `--ref`) rather than stretching or shifting a vocal; start from
  `natural` and `streaming`; the traps met so far and the recombination techniques that worked. The skill points
  to it.
- `ve mix`: warns that the master will sound squashed when the limiter works over 30% of the time and over 3 dB.
- `ve mix run` with a missing spec, and `ve resound sort` with an unknown `--parts` value, give a one-line error
  instead of a traceback.
- `ve tune`: the singer's own reference (`--ref auto`, and the hint to use it) now needs the held notes to share a
  grid: the report gives its strength, and below 0.15 (a singer who slides into every note) it says there is no
  own reference and stays at A=440, instead of reporting an offset a circular mean produces from noise.
- `ve mix`: stems in, a master out, every setting in a mix JSON (`kind: mix-spec`): level, pan and role per stem;
  the beat stems ducked under the vocal stems (sidechain); bus staging and glue compression; a gain to a loudness
  target (`hyperpop` -9, `streaming` -14, `club`, `podcast`, or a number) and a look-ahead true-peak limiter to a
  ceiling (default -1 dBTP), redone until the target is met. Report: loudness (numpy and ffmpeg), true peak,
  clipped samples, correlation, crest, gain reduction of the duck, the bus and the limiter, `scope.png` and
  `spectrum.png`. Each stem's sha256 is pinned in `mix.json`. Tests: `tests/test_mix.py` (synthetic stems).
- `ve compose --style hyperpop`: 150-170 bpm, a sliding saturated 808, trap hats with rolls, supersaw chords,
  sidechain ducking of the chords and bass on the kick, a half-time section and abrupt stops before each new
  section. `--kit-only` refuses the synth for any part the song uses, and a kit slot that is a `ve resound`
  output carries its catalog sources into `song.json` and the report.
- `ve resound`: five new ops for hyperpop material: `glide` (sampler-style pitch slide), `saturate` (soft, hard,
  wavefold and the vocal chain's warm, tape, crunch; oversampled), `stutter` (a grain repeated at a rate or a
  note value, optionally accelerating, with gain and pitch steps), `formant` (WORLD envelope shift, shared with
  `ve vocal`) and `filter_sweep` (a resonant low- or high-pass with a moving cutoff). Errors inside an op are
  reported as cut-list errors naming the slice.
- `ve vocal`: a studio vocal chain written in a chain JSON (`kind: vocal-chain`), ten stages in order: cleanup
  (high-pass, gain staging, gate, optional spectral noise reduction), pitch (`ve tune`), subtractive EQ, air
  (high shelf and exciter), split-band de-essing at 5-9 kHz, two-stage and parallel compression, saturation
  (oversampled, with a tone control), doubles (detuned, delayed, panned; formant-shifted through WORLD),
  diatonic harmonies in the key, and effects (delay throws on phrase ends, reverb, formant shift, vocal chops
  written as a resound cut list and rendered). Presets natural, pop and hyperpop; `init` writes one out to edit;
  `placeholder` writes a labelled synthetic voice. Checks: a before-and-after spectrogram per stage, sibilance
  band levels, compressor gain reduction, the pitch picture, LUFS, true peak, clipped samples, correlation.
  `core/mixdsp.py`: the shared processors (zero-phase EQ curves, compressor, gate, ducking, true-peak limiter,
  saturation, BS.1770 loudness checked against ffmpeg). Tests: `tests/test_vocal.py` (synthetic voices).
- `ve resound`: breaks sounds apart and splices new ones, every step in a cut list (JSON, deterministic, each
  slice tracing back to its source's id and sha256). `break`: time (onsets and level rises into hit, body,
  tail), equal-energy bands, STFT regions, HPSS, WORLD parts (pitch curve, envelope, harmonic, noise; pyworld)
  and Demucs stems, each piece its own WAV. Ops: stretch (phase vocoder, PaulStretch), spectral freeze, pitch,
  bit-crush and sample-rate reduction, reverse, granulation, cross-synthesis, WORLD swaps, band, fade, trim,
  loop, normalize. `render` writes the outputs, a before-and-after spectrogram per slice and a lineage diagram.
  Auto modes: `match` (concatenative synthesis by Viterbi over unit features: centroid, flatness, level, onset,
  band shape, from a target sound or a drawn contour) and `sort` (pieces ordered by a feature). `kit` writes a
  kit for `ve compose --kit`. Tests: `tests/test_resound.py` (synthetic sounds).
- `ve compose --kit kit.json`: local WAVs for drum slots and pitched slots (resampled from a root note); the kit
  is recorded in `song.json`, and a file whose sha256 changed is refused.
- `ve compose`: writes a short song (drums, bass, chords, lead; styles pop, lofi, rock, ambient; chord symbols or
  numerals; seeded) and renders each part as its own stem with a numpy synthesiser (band-limited wavetables,
  synthesised drums, convolution reverb), plus `mix.wav`, `song.mid`, per-part MIDI and `song.json` (hand-edited
  parts are kept on re-render). Checks from the files on disk: per-stem levels and clipping, a null test, LUFS,
  L/R correlation, the lead's pitch on the key (YIN), `scope.png` and `spectrum.png`. No extra. Tests:
  `tests/test_compose.py`.
- `ve tune`: pitch correction. YIN pitch tracking (numpy) with an octave check, notes chosen from
  vibrato-averaged pitch with hysteresis, a retune-speed curve (0 ms robotic to natural), WORLD resynthesis
  (new extra `tune` = pyworld) that keeps timbre, level matching, `--separate` through Demucs and a remix,
  and a report: cents off the key before and after, `<name>.tune.json` and a pitch picture. `--report`
  needs no extra. `--ref` (A4 in Hz, or auto: the singer's own reference from their held notes), a flag on a
  weak key guess, and the output keeps the input's channel count and loudness. Tests: `tests/test_tune.py`
  (synthetic voices; Demucs faked). First real take (11.7 s phone video, a cappella): the singer sat 38 c below
  A440; `--ref auto --key chromatic` took it from 23 c median off to 2.5 c at `--speed 0`.
- Command `/ve-doctor`; agent `video-editor-render-qa` (read-only render check); `manim-video` creative direction moved to `references/creative-direction.md`, non-standard `version:` dropped.
- UTF-8 on all text I/O, no `fc-match` assumption, and console output that survives cp1252 (`c46e693`, `33de76f`); CI runs the tests on Linux, Windows and macOS.
- The HyperFrames overlay option, which the CLI never accepted, is gone from the questionnaire (`c46e693`).
- The OAuth loopback server binds without `getfqdn`, which stalled on macOS (`ec77792`).
- Hook `hooks/publish_guard.py`: a real `ve publish send --yes` needs a dry run for that platform first, then still asks; `init` and `revoke` always ask (`b3b87d0`).
- `ve render`: each segment is now cut to a whole number of frames on both streams (`-frames:v`, audio
  resampled to 48 kHz and padded/trimmed to the same length). A millisecond-rounded `-t` could land just past a
  frame boundary, giving the video an extra frame the audio never got; over many cuts the audio ran ahead of the
  picture (about 150 ms across 17 cuts). Regression test: `tests/test_render_av_sync.py`.

## 0.1.0

- Moved in from the standalone Video-Editor repository (its PRs #1 to #3), plus `ve doctor`
  and the `bin/ve.py` launcher so the plugin runs from an install cache with no `pip install`.
- Questionnaire (`ve ask`) selects one recipe: highlight clips, long-form edit, action montage, with an
  animated-overlay add-on. Local faster-whisper transcription; word-level JSON shared by every recipe.
- Reframe 16:9 to 9:16 (centre, speaker pan, split screen), one caption engine, grade, loudness, timeline QA.
- Optional extras: whisperX (word alignment, speaker turns), Demucs stems, a Remotion overlay template.
- `ve publish`: official APIs only, dry run by default, private/draft by default, idempotency ledger,
  credentials in the OS keyring or environment variables. YouTube, Mastodon, Bluesky, LinkedIn, TikTok,
  Instagram Reels, X. Never run against a live account; see README "What is not verified".
