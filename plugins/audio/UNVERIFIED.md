# What is not verified

Everything here was checked by numbers and pictures, never by ear on this side. Read it before describing
any result as working.

## `au vocal`: checked by numbers and pictures only, on a synthetic voice
Run on a synthetic voice (additive harmonics through vowel formants, sung up to 30 cents off A minor, with
sibilants, breaths, a 60 Hz hum and a noise floor) through all three presets. The hum falls by more than 12 dB,
the de-esser takes the loudest 5-9 kHz frames down by 7-9 dB after the air boost, the hard tune takes the median
error from about 23 cents to 0, the result sits under -1 dBTP with nothing clipped, loudness agrees with ffmpeg's
ebur128 within 0.1 LU, and the same chain gives the same bytes. Not yet checked:
- [ ] On a real singer's take: the gate threshold and `level_db` staging on a quiet or noisy phone recording, the
      de-esser's threshold on real sibilants, and the noise reduction's artefacts.
- [ ] By ear: every preset, the WORLD formant doubles and harmonies, the exciter and crunch.
- [ ] Throws need a gap of 250 ms or more between phrases (found below 3 kHz); a breathless take gets none.
- [ ] The synthetic voice's saturation stage raised the 5-9 kHz band after de-essing until `tone_hz` was added to
      the presets; a chain without it can end brighter than the de-esser left it (the checks show it).
- Deferred: a look-ahead de-esser, sidechain EQ, multi-band compression, automation over time.

## `au repair`: checked by numbers and pictures only, on synthetic damage and one real take
Each stage was tested on a synthetic sung voice damaged the way the fault arises, with the right answer known
(`tests/test_repair.py`): a channel 13.4 samples late and inverted is found within 0.01 ms and flipped
(correlation over 0.99); clipping at 0.55 of a voice peaking at 0.65 is rebuilt with the error in the clipped
samples more than 6 dB lower (about 12 dB in the test run); 9 or more of 12 injected clicks are found, the clicks standing out of what is under
them are taken down by more than 20 dB in median, and no rebuild makes its stretch worse; three low thumps are
found and cut by more than 10 dB, and a two-second gust by more than 6 dB; steady noise loses more than 8 dB of
floor with the voice within 1 dB; a backing leaking in 20 ms late is found within 0.5 ms and the gaps drop by more
than 8 dB; an RT60 of 0.8 s reads 0.45-1.3 s and phrase tails drop by more than 4 dB; a 120 ms slapback is found
within 2 ms and cancelled by more than 10 dB; a +10 dB ring at 4.5 kHz in one phrase is found and cut there by
more than 3 dB, with another phrase within 1.5 dB; breaths are all found and come down by `breath_db` within
1.5 dB; phrases 14 dB apart end within 6 dB without lifting the gaps. On the author's own phone take (stereo,
58 s) the diagnosis turned on denoise and breath; align found a 0.07 ms offset that would lower the channels'
correlation and left it (two mics, not a fault). Not yet checked:
- [ ] By ear: any stage, and above all the Wiener noise reduction and the late-reverb suppression (both can leave
      a watery sound), the resonance suppressor (on the real take it cuts for vowel changes; it is off by the
      diagnosis there), and the breath gains.
- [ ] Declick inside loud, bright notes: a rebuild there can be wrong; the "not louder" rule catches some, not all.
- [ ] Declip on heavy clipping (every half period clipped): the error comes down by 3-5 dB only.
- [ ] Bleed removal assumes a fixed leak path; a moving singer or a time-varying headphone level is not modelled.
- [ ] The thresholds in `recommend()` are rules of thumb tuned on synthetic damage and one real take.
- [ ] `nasal`: tested on a synthetic melody whose top notes carry +9 dB at 2.2 kHz (cut by more than 4 dB there,
      lower notes within 0.5 dB) and on one real take (excess 9.3 dB at 2.84 kHz, read 4.7 dB after). Not checked
      by ear, and not on a voice whose high notes are meant to be bright (a belt), where the cut may dull them.

## `au follow`: checked by numbers on synthetic pulses and one real take
A synthetic sung pulse slowing from 0.5 s to 0.85 s and back, with softer off-beat syllables, is followed with at
least 85% of the true beats found within 40 ms; a steady 100 bpm pulse stays within 2 bpm and 20 ms. On the
author's a cappella take it gave 95 beats at 71-133 bpm, 87% on an onset. Not yet checked:
- [ ] By ear, against the voice (`click.wav`).
- [ ] Long takes: the dynamic program is Python loops, about 2 s a minute here; a long song takes longer.
- [ ] Music with a strong steady beat: it follows it, but a beat tracker with a fixed tempo would do as well.

## `au resound`: checked by numbers and pictures only
Run on five real sound effects (a bell, crickets by water, a drum hit, a long distorted texture, a cat): every way
of breaking, every op, both auto modes and a kit through `au compose --kit`. Renders are byte-identical when
repeated, nothing clips (a crushed sound's true peak can sit above its sample peak: normalise it to -3 dB),
and the before/after spectrograms show what each op was meant to do. Not yet checked:
- [ ] By ear: every op's artefacts (PaulStretch's smeared edges, crushed aliasing, the WORLD envelope swaps on
      non-voice material), and whether the auto modes' choices are musically useful.
- [ ] `match` on a large corpus: the cost matrix is target steps x units in memory (fine for minutes of corpus,
      not for hours), and its features follow brightness and level, not pitch or harmonic lines.
- [ ] The `stem:<name>` layers through real Demucs (the code path is shared with `au separate`; no test runs it).
- [ ] A pitched kit slot from an inharmonic sound (a bell): YIN's root is a guess; give the root instead.
- Deferred: multichannel sources (everything is mono), cut-list editing in a GUI, MIDI-driven placement.

## `au mix`: checked by numbers and pictures only, on synthetic stems
On a synthetic beat and a synthetic vocal, the master lands within 0.3 LU of -9 and -14 LUFS with the true peak
under -1 dBTP and nothing clipped, numpy's loudness agrees with ffmpeg's ebur128 within 0.1 LU, and the beat
ducks only while the vocal sings. Not yet checked:
- [ ] By ear: the duck's depth and release on a real vocal, the bus compressor's glue, and how a -9 LUFS master
      sounds when the limiter takes 6 dB or more (the report warns above 8 dB; the scope shows where).
- [ ] Real stems with long reverb tails or a dense vocal (the duck works from the vocal's level, so a vocal with
      no gaps keeps the beat ducked throughout).
- [ ] A streaming platform's own loudness normalisation of a master made here.
- Deferred: per-stem EQ and effects sends, automation, multiband compression, a mid/side stage, dither.

## `au compose`: not yet heard by anyone
The checks (null test -89 dB, peak -1 dBFS, -12 to -14 LUFS, lead 100% on the key's notes, byte-identical
re-render) pass on every style, and the pictures look as intended. Not yet checked:
- [ ] By ear: the balance between parts, the synth timbres (the rock "power" chords are a saw with a fifth and
      soft clipping, not a guitar), the reverb, and whether the generated melodies are worth keeping.
- [ ] `song.mid` opened in a DAW (it reads back with a test parser and follows the format; no DAW has opened it).
- [ ] `--style hyperpop` by ear: the 808's slide and drive, the hat rolls, the supersaw width, and whether the
      kick sidechain (threshold -18 dB, ratio 2, release 60 ms) pumps musically or just dips.
- [ ] `piano` and `violin` by ear: whether the piano's hammer and decay and the violin section's bowing and
      vibrato read as those instruments. Measured only: pitch within 10 cents, a harder strike is brighter. A
      listening model (earshot's AudioSet and CLAP) read the backing's piano stem as Piano 0.73, "a grand piano"
      and "solo piano music", real 0.76, after the 2026-12-03 rebuild (before: Piano 0.61, "a warm analog synth
      pad" first, real 0.26). YIN reads most notes 3-10 cents sharp (A3 at a hard strike up to 19, its fundamental
      on pitch): the stretched partials, as on a real piano.
- [ ] `cello` and `sax` by ear. Measured only: pitch within 15 cents, a spiccato stroke ends before a bowed note,
      the sax brighter when louder. The same models in a backing (2026-12-04) were read by earshot as "classical
      string quartet" (real 0.97) and a strong "saxophone" match, and the author liked them in the mix; the
      plugin's copies were rebuilt from those scripts and have not been listened to on their own.
- [ ] `--kit` by ear: the balance of sampled slots against each other (each is normalised, then given the
      synth's part gains), and resampling far from the root (a sample played two octaves up is a quarter as long).
- Deferred: 3/4 and other metres, more than one chord per bar, key changes, a vocal or vocal-like lead,
  rendering the MIDI with a SoundFont when one is installed.

## `au tune`: not yet heard on a real singer
Tested on synthetic sung vowels (formant-shaped harmonics, detuned and with vibrato), on espeak-ng speech, and on
a synthetic song through real Demucs (htdemucs, CPU): the numbers and pitch pictures come out as intended. Not
yet checked:
- [ ] A real sung vocal, by ear. One phone take (a cappella, 11.7 s) has been run: numbers, pictures and levels
      as intended, but nobody had listened yet when this was written. Check WORLD artefacts on breathy, belted
      or very high notes, faint clicks at hard note switches (seen as thin vertical lines in the spectrogram),
      and whether 60 ms is the right default retune speed.
- [ ] `--key auto` on real songs (Krumhansl-Kessler profiles from the vocal alone confuse relative keys:
      C major and A minor share notes).
- [ ] Demucs bleed (backing left in the vocal stem) dragging the pitch tracker, on a dense mix.
- [ ] Polyphonic material (harmonies, doubled vocals): the tracker follows one pitch only.
- Deferred: following a MIDI melody instead of a scale, formant shift, real-time use, and a Demucs recipe for a
  rented GPU (the vast plugin) for long songs.

