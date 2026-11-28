---
name: video-editor
description: Edit video by conversation, with local tools. Use when the user wants to cut highlight clips from long video, make vertical 9:16 shorts, edit a talking head or interview into one polished video, cut an action or rhythm montage on impacts, add captions, a colour grade or animated overlays, or prepare and (only when they say so) publish the result. Also pitch-corrects a sung vocal or a song (ve tune), composes backing music as separate stems and MIDI (ve compose), and mixes and masters stems (ve mix). Starts with a short questionnaire so only one recipe's tools are used.
allowed-tools: Read Grep Glob Bash(python *ve.py ask*)
---

# video-editor

All paths here start from `${CLAUDE_PLUGIN_ROOT}`. If a path shows a literal `$` followed by
`{CLAUDE_PLUGIN_ROOT}`, the variable was not expanded; ask the user for the plugin folder.

Everything goes through one command-line tool. **Wherever a plan, a playbook or this file writes `ve <command>`,
run `python "${CLAUDE_PLUGIN_ROOT}/bin/ve.py" <command>`.** It needs no install: the launcher puts the plugin's
`src/` on the path. Session output goes to `<videos_dir>/edit/` next to the source footage, never into the
plugin folder.

## 0. Check the machine first

```bash
python "${CLAUDE_PLUGIN_ROOT}/bin/ve.py" doctor
```

It reports, by name only, what is installed (ffmpeg, ffprobe, numpy, Pillow are required) and which optional
extras are missing, each with the `pip install` that adds it. Install nothing large without asking: the extras
`speech-plus` (whisperX) and `stems` (Demucs) pull in torch, several GB. For transcription the user needs
`pip install faster-whisper` (the `speech` extra); the model downloads once on first use and no key is needed.

## 1. Ask first (this is what keeps competing tools out)

Run `ve ask --schema` to get the questions as JSON, then ask the USER those questions (batch them in one
AskUserQuestion call where possible; skip the ones that clearly do not apply). Then:

```bash
ve ask <source.mp4> [more sources] --answers '{"deliverable":"vertical","content":"dialogue","goal":"highlights","captions":"opus"}' --edit-dir <videos_dir>/edit
ve plan --edit-dir <videos_dir>/edit
```

`ve ask` probes the source, prunes questions that do not apply (no reframe question when the source is already
vertical, no captions or goal questions for action footage), saves `brief.json`, and selects ONE recipe. `ve plan`
prints that recipe's concrete steps and the path to its playbook. Read the playbook, then follow the steps. Do not
use tools from other recipes.

| Recipe | Chosen when | Core tools |
|---|---|---|
| `highlight_clips` | dialogue + goal=highlights | transcribe, pack, cut, reframe, finish |
| `long_form` | dialogue + goal=single_edit | transcribe, pack, edl, captions, render, timeline |
| `action_montage` | content=action (no Whisper, no captions) | find, verify, edl, render |
| `explainer` (add-on) | overlays != none | overlay (PIL or Remotion), or Manim slots |

## 2. Rules that apply in every recipe

1. Confirm the plan with the user in plain English before cutting.
2. Never cut inside a word; pad every cut edge 30-200 ms; 30 ms audio fades at every cut (`render` does the fades).
3. Captions are applied LAST in the filter chain; caption times are on the output timeline.
4. Cache transcripts; never re-transcribe an unchanged source.
5. Verify your own output before showing it: `ve timeline` on the RENDERED file at each cut boundary; measure
   loudness rather than guessing; cap self-evaluation at 3 passes.
6. Local Whisper normalizes fillers ("um", "uh"), so filler removal is best-effort. Say so.
7. Action footage: always `ve verify` strikes visually before rendering; audio finds the sound, not the picture.
8. Never skip a recipe step silently; if something cannot be tested or done, tell the user.

## 3. Optional upgrades (only if the user has installed the extra; never install them silently)

| Situation | Use | Extra |
|---|---|---|
| Cut edges or captions drift; need speaker labels | `ve transcribe --backend whisperx [--diarize --max-speakers 2]` (diarize needs `HF_TOKEN`) | `speech-plus` |
| Two people, vertical output, diarized transcript exists | `ve reframe --mode pan --turns <transcript.json> --speaker-map SPEAKER_00=left,SPEAKER_01=right --clip-start S` | `speech-plus` |
| Music under speech | `ve transcribe --clean-speech` (or `ve separate --stems vocals no_vocals`) | `stems` |
| Action footage with a soundtrack | `ve find --stem drums` | `stems` |
| Pitch-correct a sung vocal (a song: add `--separate`) | `ve tune <file> --key "A minor" [--speed 0 robotic, 40-120 natural] [--report]` | `tune` (`--separate`: also `stems`) |
| Make backing music, or a song as separate stems + MIDI | `ve compose -o <dir> [--style pop/lofi/rock/ambient/hyperpop] [--key "A minor"] [--progression "Am F C G"] [--seed N] [--spec song.json] [--kit kit.json [--kit-only]]` | none |
| Mix and master stems (levels, pans, the beat ducked under the vocal, bus glue, a limiter to -9 or -14 LUFS) | `ve mix init song.mix.json --stem NAME=PATH,role=vocal/beat/other[,gain=DB][,pan=P] --target hyperpop/streaming`, edit, then `ve mix run song.mix.json -o <dir>` | none |
| Process a sung take like a studio (cleanup, tune, EQ, air, de-ess, compression, saturation, doubles, harmonies, effects) | `ve vocal init chain.json --preset natural/pop/hyperpop --key "A minor" [--bpm N]`, edit, then `ve vocal run <take> --chain chain.json -o <dir>` | none (`tune` for the pitch and harmony stages and formant shifts) |
| Break sounds apart and splice new ones (sound design) | `ve resound break <wav> -o <dir>`, then a cut list and `ve resound render <cuts.json>`; auto: `ve resound match` / `sort`; a compose kit: `ve resound kit` | none (`tune` for WORLD parts, `stems` for stems) |
| Titles or caption pages as an overlay | `ve overlay "Title" --engine remotion [--captions-from edl.json] [--transparent]` | Node, and a Remotion licence check |

whisperX still gives untimed words for tokens like "$13.60"; they are interpolated, so treat their timing as
approximate. `ve tune` is not a recipe and skips the questionnaire. Ask the key rather than trust `--key auto`
(it is a guess from the vocal), ask whether they want it natural or robotic, run `--report` first (if it says
`try --ref auto`, the singer is in tune with themselves off 440: use it; with no key or a drifting singer, use
`--key chromatic`), then Read the
`.pitch.png` it writes before and after: describe what the picture and the cents show, not how it sounds.
`ve compose` is not a recipe either. Ask the style, key, tempo and length (or chords) if the user has a view;
otherwise the defaults are fine. Read its `scope.png` and `spectrum.png`, and quote its checks (null test,
loudness, the lead on the key's notes); never claim to have heard it. To change notes, edit the part in
`song.json` and re-run with `--spec` (that part is kept; the rest follow the flags). To write a melody yourself,
replace a part's `notes` the same way.
**Before any `ve resound`, `ve compose --kit`, `ve vocal` or `ve mix` work, read `${CLAUDE_PLUGIN_ROOT}/src/videoeditor/recipes/playbooks/music.md`** (fit the music to the voice, never the voice to the music; start gentle: `natural`, `streaming`; techniques that worked, and the traps).
`ve resound` is not a recipe either, and takes file paths only. Break first and Read the annotated
`spectrogram.png`; write slices by the times and bands you read there (`t` in seconds, `band` in Hz), render, then
Read the output spectrograms and `pictures/<slice>.png` (before and after each op) and adjust the cut list.
Quote the render's numbers (peak, RMS, centroid, flatness, `scaled_down_db`), and say what the pictures show;
never claim to have heard a sound. The cut list is the record: edit it rather than the WAVs.
`ve vocal` is not a recipe either, and takes file paths only. Ask the key (or run `ve tune --report` first),
the tempo if there are throws in note values, and which preset; write the chain with `ve vocal init` so the
settings are on the page, then run it. Read `stages/NN-<stage>.png` and `pitch.png`, quote `checks.json`
(sibilance before and after, gain reduction, LUFS, true peak, clipped samples), and change the chain, not the
audio. A synthetic voice from `ve vocal placeholder` is a placeholder: always say so. Never claim to have heard it.
`ve mix` is not a recipe either, and takes file paths only. Write the spec with `ve mix init` so levels, pans and
the target are on the page; run it, Read `scope.png` and `spectrum.png`, and quote `report.json` (loudness and
ffmpeg's, true peak, clipped samples, correlation, ducking and limiter gain reduction, warnings). Change the
spec, not the audio. Never claim to have heard the mix.
Manim overlays: read `${CLAUDE_PLUGIN_ROOT}/skills/manim-video/SKILL.md` (needs LaTeX and `pip install manim`).

## 4. Publishing (only when the user asks; read `${CLAUDE_PLUGIN_ROOT}/src/videoeditor/recipes/playbooks/publish.md` first)

`ve publish prepare | plan | init | send | handoff | status | revoke`. It is a dry run until the USER says to send.
It uses official platform APIs only, and nothing in it has been run against a live account (see the plugin README).

- **Never** pass `--yes`, `--public`, `--accept-cost` or `--force`, and never run `ve publish init` or `revoke`,
  on your own judgement: each needs the user's explicit instruction in this conversation, per platform.
- **Never read, print, echo or ask for a credential value.** The user pastes tokens into `ve publish init` at their
  own terminal, or sets the `VE_<PLATFORM>_*` environment variables. `ve doctor` and `ve publish status` report
  presence by name only. Never open the OS keyring or an `.env` file.
- Never choose the YouTube "made for kids" declaration for them, and never decide `--ai-generated` or `--branded` for them.
- A platform that refuses `--yes` without `--public` (Bluesky, X) is working as intended; do not work around it.

## 5. Command reference

`ve ask | plan | doctor | transcribe | pack | find | separate | tune | compose | resound | vocal | mix | verify | cut | reframe | edl | captions | render |
grade | timeline | overlay | finish | publish` (`ve <cmd> --help` for flags; `render`, `grade`, `timeline` pass extra
flags through, for example `ve render edl.json -o out.mp4 --preview`).

Adding a use case: a recipe module in `${CLAUDE_PLUGIN_ROOT}/src/videoeditor/recipes/`, a playbook, and a branch in
`questionnaire.select_recipes`.
