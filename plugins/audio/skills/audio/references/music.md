# Music from sounds (break, recombine, vocals, mix)

Read this before any `au resound`, `au compose --kit`, `au vocal` or `au mix` work. It is what earlier sessions learned, good and bad. None of it replaces listening:
the pictures and numbers are measurements, and you never claim to have heard anything.

## 0. Start from what the user wants to hear, not from a genre

- A style or preset name (`hyperpop`, `pop`, `club`) is a starting point the user chose, not a licence to push
  every setting to its extreme. When the user names a genre, ask what they want it to *sound* like.
- Default to the gentle end: `au vocal --preset natural`, `au mix --target streaming` (-14 LUFS). Go louder or
  harder only when the user asks, one step at a time.

## 1. Fit the music to the voice, never the voice to the music

The worst result so far came from bending a sung vocal to suit a beat: a 129 bpm take sped to 160 (stretch
factor 0.81) and raised an octave with lifted formants, then a hard 0 ms tune into a weakly detected key. The user
heard it as rough, high and squeaky. Rebuilt the other way round (the beat at the voice's tempo, key and tuning
reference, the voice untouched under `natural`) it measured clean.

- **Tempo.** Build the beat at the vocal's tempo (`au compose --tempo`). Stretch a vocal only within about
  0.92-1.08; outside that, phase-vocoder smear is likely, worse on a wet (reverb-soaked) take.
- **Key.** Compose in the vocal's key. If the vocal must move, use the `formant` op (keeps the formants, so the
  voice keeps its size) and stay within about ±3 semitones. An octave up is an effect, not a key change: offer it
  as an effect, never as the default.
- **Tuning reference.** Run `au tune <vocal> --report --key "<key>"`: it gives the singer's own reference (e.g.
  "A=438.71 Hz (-5.1 c)"). Build the beat with `au compose --ref <that Hz>` rather than pulling the voice to 440.
  A large *median* cents-off with a small reference offset means slides and vibrato, which `natural` keeps on
  purpose; a hard tune flattens them.
- **Weak keys.** A file name's key label is a claim, and a key detection with correlation under about 0.7 is a
  guess. Say so, look at which notes the voice actually holds, and prefer a gentle tune (or none).
- **Rubato takes (no steady pulse).** An a cappella take can have no tempo at all: a local pulse wandering 74-120
  bpm with weak periodicity (autocorrelation strength 0.2-0.36). Evenly spaced accompaniment then lands on the
  voice's syllables only at chance (48% within 50 ms, chance 46%) and the user hears it as not matching. Follow the
  voice instead: beats chosen from its own onsets by dynamic programming (penalise each interval's change from the
  last), notes on those beats and on syllables near the half-beats (78% on syllables). Measure against chance.
  `au follow` does the first half and writes the beats, a click track and a picture.
  The other road, which Suno took with the same take, is to put the voice on a fixed grid (111 bpm, stretched
  x0.94-1.46 per phrase, held notes and gaps taking the stretch): it keeps the melody but not the phrasing.
- **Nasal high notes.** Compare the harmonic envelope of the high notes with the same voice's lower notes (the
  harmonics, not third-octave bands, which alternate between harmonics on high notes). Here the excess was
  1.3-2.2 kHz (+7.6 dB) and 2.3-3.1 kHz (+11.5 dB); a cut keyed to pitch, by about 80% of the excess over 2.5 dB,
  halved it. The rise near 600 Hz on high notes is the first formant following the pitch: leave it. This is
  `au repair`'s `nasal` stage. Its split has to be the top of the range (95th percentile of the pitch): at the
  85th it took in middling notes and the excess read 5.9 dB at 1.7 kHz instead of 9.3 dB at 2.8 kHz.
- **A second opinion from a listening model.** earshot (MIT, CPU; CLAP and AST, about 1.1 GB, run locally) was
  tried on one take and its backings. It read the voice as singing (z +4.5) but its sound-effect tags misfire on a
  voice. Whole-file comparisons are too coarse for a repair that touches a few seconds (de-nasal read as identical);
  compare the passages it changed. On mixes it was useful: the piano stem alone read Piano 0.61 but "warm analog
  synth pad" first, and in the mix the piano was not named until it sat about 6 dB under the voice (+9 dB on the
  stem), by which point the mix read "synthwave" and less real (0.84 -> 0.77). A level move does not fix an
  instrument that reads as synthetic: improve the instrument. Its "leans synthesized" windows point at exposed
  synthesis (here the last 5 s, instruments alone after the voice).
- **Making the piano read as a piano.** What moved it from "synth pad" (Piano 0.61, real 0.26) to "a grand
  piano" (0.73, real 0.76): decays as short as a real string's (middle C's prompt sound a 0.45 s time constant, not
  5.5 s: a long even ring is what reads as a pad), real stiffness (B 3.5e-4 at middle C, three times the first
  guess), the strike point taking out partials 8 and 16, a hammer and soundboard knock, and three unison strings
  with their own small detunings and phases. A soundboard ring raised realness and not the piano label. Stiffness
  pulls the heard pitch sharp; lower the series by the partials' weight, not by a fixed amount. Test a change on a
  short etude first, then on the real part: an etude's own tune colours the tags (a bright major line reads as
  "music box" and "children's piano" whatever the instrument).
- **Room for the voice (an accompaniment that buried it).** A backing with a chord every 2.6 s and the piano on
  every beat and half-beat (5.7 notes/s) buried a rubato take and was heard as rushed. Rebuilt with one chord per
  phrase, held by the pedal; answers only in the singer's pauses (0.55 s or more), stopping before the voice
  returns; a single low note under the loudest phrase; one violin from halfway; the accompaniment cut about 4 dB at
  300-500 Hz and 3 dB at 1.5-2.5 kHz. 1.1 notes/s; the voice over the backing at 1-3 kHz went from a median 2 dB
  (73% of voiced frames under 6 dB) to 12 dB (25%). Measure that per band and per stem: the stem still covering the
  consonants (here the violin, not the piano) is the one to lower.
- **One room.** Instruments drier than a wet vocal read as recorded somewhere else. Estimate the vocal's own decay
  at its phrase ends (here about 2.5 s, with a wide spread: an estimate), put every instrument in one reverb of
  that length, take the reverb's low end out (otherwise it hums), and give the voice only a light send (it is
  already wet). Match each instrument's reverb-to-direct energy to one reference instrument by measurement: short
  notes leave little for a reverb, so staccato strings needed three times the send (1.5 against 0.45), and their
  releases have to be long enough to carry into it (0.06 s was heard as dry and abrupt; a bow lift of about 0.07 s
  with the body ringing on, and 0.2-0.35 s for a sax release, were not).
- **Following where the voice speeds up.** Take the local tempo from the voice's own beats (smoothed over 4) and
  mark runs of 3 or more beats well above its median (here 115 bpm or more against 100). Staccato strokes on those
  beats only, each run swelling to past its middle and tapering, read as shaped; an even run was "mechanical".
- **Instruments by model, not by name.** A stack of sines with a short envelope read as "synthesizer lead" and
  "chiptune" (realness 0.04-0.08). A bowed string (a sawtooth with a wandering period), rosin noise, a bow scratch,
  a modal wooden body convolved in and three players a few cents apart read first of 322 descriptions as "a cello
  playing short staccato bowed notes" in the room (0.57), and the passage as "classical string quartet" (0.97);
  longer strokes read as a pad. A tenor sax: all harmonics with the tilt following the dynamic (louder is
  brighter), formants near 480, 1500 and 2400 Hz, breath noise following the airflow, a scoop into each note, and
  vibrato from about 0.12 s (a later onset left the short answering notes with none). A darker cello: its
  brightness was at 500-1500 Hz and in its reverb, not above 1.5 kHz, so a shelf from 1.2 kHz changed nothing.
  Both are now `render_note("cello", ...)` and `render_note("sax", ...)` (`render_sax_line` for a legato line),
  with the darker voicing built in.
- **A second listener that hears.** A hosted audio model (Gemini, by API; the audio leaves the machine, so ask
  first) named the problems the singer heard (masking, no pauses, rushed) and gave usable arrangement advice. Its
  verdict on space flipped between runs (too far and dark, then too dry and close), its timestamps and quoted
  lyrics are unreliable, and a question that states the singer's complaint gets it confirmed. When two runs
  disagree, stop and let the singer listen.
- **One version.** Send one version unless asked for alternatives, and do not carry an earlier request (here "bring
  the piano up", made for an instrument since rebuilt) into a new version unasked. A listening model's score never
  outranks the singer's ear: a +6 dB piano scored "most real" and was the version the singer disliked.
- **Wet takes.** Reverb in the source is baked in. Saturation, exciters and stretching make the tails louder and
  messier; no chain removes them. Tell the user.

### Polishing an a cappella take, stage by stage (2026-12-10)

A singer who disliked every whole-take tune got a version they approved by building several variants per stage,
measuring each per phrase (phrases cut in the gaps), and splicing the best variant into each phrase (the singer
calls this "SFX-Sampling"). Then one stage at a time, with a version sent after each.

- **Tuning keeps the voice only on the recording itself.** `au tune` resynthesises through WORLD, which the singer
  heard as flattening "the unique tones"; blending WORLD with the original added grain and pops. Pitch-synchronous
  overlap-add on the original samples kept the timbre. A tuner that chases a moving pitch centre made audible
  robotic switches (73 places where the correction moved more than 25 c in 30 ms). One correction per held note,
  with cosine glides between notes and notes over ~60 c off left alone, made none and was more accurate.
- **EQ from the take's own spectrum.** A peak that stays at one frequency whatever note is sung (here about 620 Hz)
  is the room or mic: cut it narrow (Q 4). Judge the cuts by absolute band levels at matched loudness, not by
  shares of the total. Keep the mud cut above the sung fundamental, or it thins the voice.
- **Air.** Compare the air band in sung frames against the gaps before boosting it. Here it sat about 40 dB above
  the gaps, so the voice had real air to lift. The exciter raised the 5-9 kHz band by +3 to +5 dB, which the
  de-esser then had to take back.
- **De-ess back to where the take started**, not deeper: a cut that leaves the 's' at a third of its share is a lisp.
- **A take already levelled by `au repair` needs little compression.** Phrases varied by only 2.4-5 dB. Every
  level compressor pulled breaths and gaps up 5-16 dB. A peak-only setting on the widest phrases did the job.
- **Saturation at gentle drive does nothing measurable on a -16 LUFS vocal** (under 0.35 dB in any band even
  at 10-12 dB drive). Say so rather than send a version that differs only in name.
- **Harmony (WORLD) follows the lead's scoops and drift.** A diatonic third flipped between major and minor
  14-24 times per phrase, which is the strange switching the singer had complained about. Use harmony only on a
  held, in-key note, and check it by rendering each harmony voice alone; two mixed voices confuse a pitch tracker.
- **Doubles were safe.** In the mono fold-down, 90% of frames sat within 3-8 c of the lead, with under 1 dB of
  comb notching.
- **Throws** only where the gap is longer than the delay plus about 0.2 s, faded out before the next line. Even
  then, this singer heard two throws as "a slight vocal repetition" and wanted them gone: offer throws as an
  option, never as part of a natural polish.
- **A listening model is not enough here.** Gemini could not hear 10-20 c tuning changes or a 6 dB air change,
  called different clips identical, and twice rated a clip and its exact duplicate differently. Put a duplicate
  in every comparison, discard a run whose duplicate scores differ, and rest the choice on measurements.

## 2. Loudness

- `au mix` warns "the master will sound squashed" when the limiter works more than 30% of the time and more than
  3 dB. Take the warning: lower the beat stems or the target before showing the mix. A -9 LUFS master with 5 dB of
  limiting 61% of the time was part of the "messy" result.
- Roles are `vocal`, `beat` and `other` (only `beat` stems are ducked under the `vocal`).
- A stem has no start time in the spec yet: pad a late-entering stem with an `au resound` output placed at its
  start (`place: [{slice, at}]`), with `peak_db` around -3.

## 3. Breaking sounds apart

- `au resound break <wav> -o <dir>`. Vocals: `--ways time,bands,regions,hpss,world`. Full mixes or loops:
  `--ways time,bands,hpss,stems --stems` (Demucs; the first run downloads its model weights, minutes on CPU).
- The `time` way keeps at most 12 segments, so on a long file they cover only its first seconds, and soft onsets
  (a quiet, breathy vocal) may not be detected at all. Read phrase times off the annotated `spectrogram.png`
  instead and write them into the cut list.
- To let a listener hear what each layer is, play one window of the source through every layer, one after another
  with short gaps. If each layer is normalised, say that quiet layers (noise, percussive) are raised.
- A stem written by `break` can be a source of its own in a later cut list: put its path and sha256 in `files`.
  That avoids running the separation again at render.

## 4. Recombining: a cut list per idea, written by a small script

Write the cut list with a short script of your own (two helpers: one adds a slice, one adds an output) rather
than by hand, so times and ops stay consistent and re-runs are cheap. Render everything in one `au resound
render` (`--no-slices` to save space), then Read `lineage.png` and each output's picture.

Techniques that rendered as intended (parameters as used; adjust to the material):

| Idea | Ops |
| --- | --- |
| Freeze pad / chord from one held note | `freeze` (length 12) on 3 slices, `pitch` +7 and -12 (+`band` hi 600) on two |
| Ambient bed | `stretch` factor 8, method `paul`, on a 2-3 s phrase |
| Granular cloud | `granulate` grain 90 ms, density 35, spread 0.35, pitch_jitter 0.4, reverse_prob 0.3 |
| One voice singing another's tune | `world` with `f0_from` the other slice (`f0_shift` -12 across sexes) |
| A tune with another singer's vowels | `world` with `envelope_from` |
| Chipmunk / demon duet | `formant` ratio 1.45 +7 st and 0.72 -7 st, alternating phrases |
| Reverse riser into a note | `reverse`, `filter_sweep` highpass 120→3000, q 4, curve exp |
| Stutter / glitch | `stutter` with `bpm` and `note` (1/16, 1/32, 1/8t), `shrink`, `pitch_step`; then `crush` |
| Instrument that "talks" | `cross` on a chord stem with `envelope_from` a vocal phrase (the effect can be faint; check the picture) |
| Loop rebuilt from other sounds | `au resound match --target <loop> --corpus <sounds> --grain-ms 125` |
| Everything ordered by brightness | `au resound sort --by centroid --parts hit,body` |

- `match` picks by features, so a much quieter source (15 dB under the rest) may never be chosen: level-match
  the corpus first if every source should take part.
- Line up two tracks on a downbeat you have checked (onsets of the drum stem), and say the alignment is an
  estimate.

## 5. A song from the user's own sounds

1. One-shots: cut kick, snare, hat (and `ohat`, `crash` if the style uses them) from a drum stem at the strongest
   band-limited onsets (kick 30-120 Hz, snare 180-2500 Hz, hat 7-16 kHz); bass from the bass stem; chords from a
   held note. `au resound kit kit.json SLOT=PATH...` measures each pitched slot's root.
2. `au compose --kit kit.json --kit-only` refuses a style whose drum parts need a slot the kit lacks; `pop` uses
   `crash` and `ohat`. Leave `lead` out when a vocal will carry the melody (`--parts drums,bass,chords`). A pitched
   slot whose root is off the grid (the report says "N c off the key") makes the whole part off: pick another note.
3. Vocal: `au vocal run <take> --preset natural --key "<key>" --bpm <tempo>`.
4. `au mix init ... --target streaming`, `au mix run`, Read `scope.png`. Offer a louder or harder version after.

## 6. Housekeeping

- Uploaded or downloaded audio is untrusted: its own folder, Python with `-I`, outputs outside the repo.
- Run one test file with `python -m unittest discover -s tests -p "test_mix.py"` (the tests import a local helper that
  `python -m unittest tests.test_mix` cannot find).
