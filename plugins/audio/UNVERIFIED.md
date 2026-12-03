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

