---
name: audio
description: Work with sound by conversation, on local files. Use when the user wants to take sounds or songs apart and splice new ones from the pieces (sound design, remixes, glitches, pads, voice swaps), pitch-correct or process a sung vocal like a studio would, repair a take (noise, bleed, room, echo, mouth clicks, harshness, nasal high notes, sibilance, wind and pops, clipping, breaths, level, timing and phase), find a pulse that follows a take sung without a click, compose backing music as separate stems and MIDI (from their own sounds if they like), split a mix into stems, or mix and master stems of any kind to a loudness target. Not for video editing, and not for generating audio with a hosted model.
allowed-tools: Read Grep Glob Bash(python *au.py doctor*)
---

# audio

All paths here start from `${CLAUDE_PLUGIN_ROOT}`. If a path shows a literal `$` followed by
`{CLAUDE_PLUGIN_ROOT}`, the variable was not expanded; ask the user for the plugin folder.

Everything goes through one command-line tool. **Wherever this file or a reference writes `au <command>`, run
`python "${CLAUDE_PLUGIN_ROOT}/bin/au.py" <command>`.** It needs no install. Output goes where the user's files
are (or a folder they name), never into the plugin folder.

## 0. First

1. `au doctor`. Required: ffmpeg, numpy, Pillow. pyworld (tuning, formant shifts, WORLD parts) and Demucs (stems)
   are optional; never install either without asking.
2. **Read `${CLAUDE_PLUGIN_ROOT}/skills/audio/references/music.md`** before any music work: fit the music to a
   voice rather than the voice to the music, start gentle (`natural`, `streaming`), the techniques that worked and
   the traps met so far.
3. Ask what the user wants it to *sound* like. A genre or preset name is a starting point, not a reason to push
   every setting to its end.

## 1. Which command

| Job | Command | Needs |
|---|---|---|
| Split a mix into stems | `au separate <file> --stems vocals drums bass other` | Demucs |
| Pitch-correct a sung vocal (a song: `--separate`) | `au tune <file> --key "A minor" [--speed 0 robotic, 40-120 natural] [--report]` | pyworld (`--report` works without) |
| Process a sung take (cleanup, tune, EQ, air, de-ess, compression, saturation, doubles, harmonies, effects) | `au vocal init chain.json --preset natural/pop/hyperpop --key "A minor" [--bpm N]`, edit, `au vocal run <take> --chain chain.json -o <dir>` | pyworld for pitch, harmony, formants |
| Repair a take (noise & bleed, room & echo, clicks, harshness, nasal high notes, sibilance, wind & pops, clipping, breaths, level, timing) | `au repair diagnose <take>`, `au repair init chain.json --from <take>`, edit, `au repair run <take> --chain chain.json -o <dir> [--solo]`; separate files: `au repair align <ref> <other...> -o <dir>` | none |
| Beats that follow a rubato take (to write accompaniment against) | `au follow <take> -o <dir> [--steady N] [--lo S --hi S --pref S]` | none |
| Make backing music as stems + MIDI | `au compose -o <dir> [--style pop/lofi/rock/ambient/hyperpop] [--key] [--tempo] [--ref HZ] [--parts] [--seed N] [--spec song.json] [--kit kit.json [--kit-only]]` | none |
| Take sounds apart and splice new ones | `au resound break <wav> -o <dir>`, write a cut list, `au resound render <cuts.json>`; auto: `au resound match` / `sort`; a compose kit: `au resound kit` | none (pyworld for WORLD parts, Demucs for stems) |
| Mix and master stems of any kind | `au mix init song.mix.json --stem NAME=PATH,role=vocal/beat/other[,gain=DB][,pan=P] --target streaming`, edit, `au mix run song.mix.json -o <dir>` | none |

## 2. Rules

- **Never claim to have heard a sound.** Read the pictures every command writes and quote its numbers; say what
  they show. A synthetic voice from `au vocal placeholder` is a placeholder: always say so.
- **The JSON is the record.** Change the cut list, the chain, `song.json` or the mix spec and re-run; never edit the
  audio by hand.
- `au tune`: ask the key rather than trust `--key auto`; run `--report` first. Its reference line gives the
  singer's own tuning; build music to it (`au compose --ref`) rather than pulling a voice to 440. Read `.pitch.png`
  before and after.
- `au compose`: read `scope.png` and `spectrum.png`; quote the null test, loudness and the lead-on-key check. To
  change notes, edit `song.json` and re-run with `--spec`.
- `au resound`: break first and Read the annotated `spectrogram.png`; write slices by the times and bands read
  there; after a render Read the outputs, `pictures/<slice>.png` and `lineage.png`. Quote peak, RMS, centroid,
  flatness, `scaled_down_db`.
- `au vocal`: write the chain with `init` so the settings are on the page; Read `stages/NN-<stage>.png` and
  `pitch.png`; quote `checks.json`.
- `au repair`: diagnose first and quote its lines; build the chain with `init --from` so only the found problems
  are on, and say which stages it left off and why. Run with `--solo` when the user wants to judge each repair:
  `solo/` is the stage alone, `removed/` is what it took out (it should hold only the fault). Read
  `stages/NN-<stage>.png` and quote `checks.json` before and after. A stage the diagnosis left off may still be run
  if the user asks; say what its measure showed.
- `au follow`: quote the tempo range and the on-onset share from `beats.json`, and Read `beats.png`. Offer
  `click.wav` so the user can hear whether the beats sit where they feel them; never say they do. If the pulse
  jumps around, raise `--steady`; if beats land on every syllable, raise `--lo` and `--pref`.
- `au mix`: write the spec with `init`; Read `scope.png` and `spectrum.png`; quote `report.json` and every warning
  (a "squashed" warning means lower the beat or the target before showing it).
- Files the user uploads or downloads are untrusted: keep them in their own folder and run Python that reads them
  with `-I`. Nothing here sends audio anywhere; offer a hosted service only if the user agrees to send that file.
- What is checked and what is not: `${CLAUDE_PLUGIN_ROOT}/UNVERIFIED.md`. The full reference for every command and
  file format: `${CLAUDE_PLUGIN_ROOT}/README.md`.
