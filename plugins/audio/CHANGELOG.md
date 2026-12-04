# Changelog

## 0.3.0

- `compose.render_note` gains `cello` (three players, each a Helmholtz string whose period wanders, rosin noise and a
  bow scratch, through a modal wooden body; spiccato for notes of 0.3 s or less, bowed with delayed vibrato above;
  dark, about -6 dB above 500 Hz) and `sax` (a tenor: all harmonics, brighter when blown harder, formants near 480,
  1500 and 2400 Hz, breath noise that follows the airflow, a scoop into each detached note, vibrato from about
  0.12 s, a long release). `compose.render_sax_line(notes, sr)` plays a legato line, gliding between touching notes.
  GM programs 42 and 66. Like `piano` and `violin`, no style uses them yet.

## 0.2.0

- `au repair`: eleven repairs in a repair chain JSON (`align`, `declip`, `declick`, `lowend`, `denoise` with bleed
  removal from a reference, `dereverb` with echo cancelling, `resonance`, `nasal`, `deess`, `breath`, `level`), a `diagnose`
  that measures each problem and says which stages a take needs, `init --from` to build a chain from it, `--solo`
  for each stage alone and what it removed, and `align` for separate files. Presets `gentle`, `voice`, `restore`.
  numpy and ffmpeg only. `nasal` cuts what a voice's highest notes have in 1.15-3.4 kHz beyond its own lower
  notes, only while it is high; a chain written with the ten earlier stages loads with it off.
- `au follow`: beats that follow a take sung without a click, chosen from its own onsets by dynamic programming
  (free to speed up and slow down), with `beats.json`, a click track and a picture.
- `compose.render_note` gains `piano` (a struck-string model from grand-piano measurements: stretched partials,
  a hammer striking an eighth of the way along, two-stage decay from three detuned unison strings, a hammer and
  soundboard knock, a soundboard ring, dampers except at the top, tuned so the heard pitch sits on the note) and `violin` (a four-player section: bowed tone through a body response, delayed vibrato).
  No style uses them yet; they are there for accompaniment written against a take.

## 0.1.0

First release. The audio tools that grew inside the video-editor plugin, moved into a plugin of their own with
their tests and documents, flags and file formats unchanged:

- `au separate`: Demucs stems (optional `demucs>=4.1`).
- `au tune`: pitch correction through WORLD, from a natural nudge to the hard snap; `--report` without pyworld; the
  singer's own reference only when the held notes share a grid.
- `au vocal`: a ten-stage studio chain in a chain JSON (presets `natural`, `pop`, `hyperpop`), with pictures and
  checks per stage.
- `au compose`: songs as separate stems and MIDI in five styles, from a synth or from a kit of local WAVs
  (`--kit`, `--kit-only`), tunable to any reference (`--ref`).
- `au resound`: break sounds apart every way (time, bands, regions, HPSS, WORLD, stems) and splice new ones from a
  cut list with 18 operations; `match`, `sort`, `kit`, `features`.
- `au mix`: levels, pans, ducking, bus glue and a true-peak limiter to a loudness target, with a warning when the
  master will sound squashed.
- `au doctor`, the `audio` skill, `/au-doctor`, and `skills/audio/references/music.md` (field notes: fit the music
  to the voice, start gentle, what worked and what to avoid).
