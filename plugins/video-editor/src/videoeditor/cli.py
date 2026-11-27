"""`ve`: one entry point. Run `ve ask` first; it selects the recipe and `ve plan` prints its steps."""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


def _edit_dir(arg: Path | None, fallback_from: str | None = None) -> Path:
    if arg:
        return arg.resolve()
    if fallback_from:
        return Path(fallback_from).resolve().parent / "edit"
    return Path.cwd() / "edit"


def cmd_ask(a) -> None:
    from videoeditor import questionnaire as Q

    if a.schema:
        print(json.dumps(Q.schema(), indent=2))
        return
    if not a.sources:
        sys.exit("give at least one source video, or use --schema")
    answers = json.loads(a.answers) if a.answers else None
    interactive = answers is None and sys.stdin.isatty() and not a.defaults
    brief = Q.build_brief(a.sources, answers, Q.ask_interactive if interactive else None)
    edit = _edit_dir(a.edit_dir, a.sources[0])
    path = Q.save_brief(brief, edit)
    print(f"\nrecipe: {brief['recipe']}" + (f" + {', '.join(brief['addons'])}" if brief["addons"] else ""))
    for w in brief["warnings"]:
        print(f"warning: {w}")
    print(f"brief saved: {path}\nnext: ve plan --edit-dir {edit}")


def cmd_plan(a) -> None:
    from videoeditor import questionnaire as Q
    from videoeditor import recipes

    brief = Q.load_brief(_edit_dir(a.edit_dir))
    for name in [brief["recipe"], *brief["addons"]]:
        r = recipes.get(name)
        print(f"\n== {r.title} ==  ({r.summary})")
        print(f"playbook: {r.playbook}")
        for s in r.steps(brief):
            print(f"  {s}")


def cmd_transcribe(a) -> None:
    from videoeditor.core import transcribe as T

    for v in a.video:
        edit = _edit_dir(a.edit_dir, str(v))
        T.transcribe(v.resolve(), edit, a.model, None if a.language == "auto" else a.language, a.vad, a.force,
                     backend=a.backend, diarize=a.diarize, hf_token=a.hf_token, min_speakers=a.min_speakers,
                     max_speakers=a.max_speakers, clean_speech=a.clean_speech)


def cmd_pack(a) -> None:
    from videoeditor.core import pack

    sys.argv = ["ve pack", "--edit-dir", str(_edit_dir(a.edit_dir)), *(["-o", str(a.output)] if a.output else [])]
    pack.main()


def cmd_find(a) -> None:
    from videoeditor.core import moments as M
    import tempfile

    lo, hi = (int(x) for x in a.band.split(":"))
    with tempfile.TemporaryDirectory() as td:
        if a.stem:
            from videoeditor.core import stems

            wav = stems.separate(a.video, _edit_dir(a.edit_dir, str(a.video)) / "stems", [a.stem], mono_16k=True)[a.stem]
        else:
            wav = Path(td) / "a.wav"
            M.extract_wav(a.video, wav)
        peaks = M.detect_transients(wav, lo, hi, a.min_flux, a.min_gap)
    if a.top:
        peaks = sorted(peaks, key=lambda x: -x["flux"])[: a.top]
        peaks.sort(key=lambda x: x["time"])
    from videoeditor.core.platform import probe
    out = M.shots_around(peaks, duration=probe(a.video)["duration"]) if a.shots else peaks
    text = json.dumps(out, indent=2)
    if a.output:
        a.output.parent.mkdir(parents=True, exist_ok=True)
        a.output.write_text(text, encoding="utf-8")
        print(f"{len(out)} {'shots' if a.shots else 'strikes'} -> {a.output}")
    else:
        print(text)


def cmd_verify(a) -> None:
    from videoeditor.core import moments as M

    items = json.loads(a.candidates.read_text(encoding="utf-8"))
    times = [float(i["strike"] if "strike" in i else i["time"]) for i in items]
    paths = M.verify_frames(a.video, times, a.out)
    print(f"{len(paths)} frames in {a.out}; view them and drop any candidate where the event is not visible")


def cmd_cut(a) -> None:
    a.output.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", str(a.start), "-to", str(a.end), "-i", str(a.video),
                    "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    str(a.output)], check=True)
    print(a.output)


def cmd_reframe(a) -> None:
    from videoeditor.core import reframe

    argv = [str(a.clip), "-o", str(a.output), "--mode", a.mode, "--min-dwell", str(a.min_dwell)]
    if a.left_roi:
        argv += ["--left-roi", a.left_roi]
    if a.right_roi:
        argv += ["--right-roi", a.right_roi]
    if a.turns:
        argv += ["--turns", str(a.turns), "--speaker-map", a.speaker_map or "", "--clip-start", str(a.clip_start)]
    reframe.main(argv)


def cmd_separate(a) -> None:
    from videoeditor.core import stems

    paths = stems.separate(a.media.resolve(), _edit_dir(a.edit_dir, str(a.media)) / "stems", a.stems,
                           model=a.model, device=a.device)
    for name, p in paths.items():
        print(f"{name}: {p}")


def cmd_tune(a) -> None:
    from videoeditor.core import tune as T

    opts = T.Options(key=a.key, ref=a.ref, speed_ms=a.speed, amount=a.amount, separate=a.separate, report_only=a.report,
                     stems_dir=(a.edit_dir.resolve() / "stems") if a.edit_dir else None)
    try:
        rep = T.tune(a.media.resolve(), a.output.resolve() if a.output else None, opts)
    except T.TuneError as exc:
        sys.exit(f"ve tune: {exc}")
    print(json.dumps(rep, indent=2) if a.json else T.render_report(rep))


def cmd_compose(a) -> None:
    from videoeditor.core import compose as C

    opts = C.Options(spec=a.spec.resolve() if a.spec else None, title=a.title, style=a.style, tempo=a.tempo,
                     key=a.key, ref=a.ref, seed=a.seed, swing=a.swing, bars=a.bars, progression=a.progression,
                     parts=a.parts, sr=a.sr, kit=a.kit.resolve() if a.kit else None,
                     kit_only=a.kit_only)
    try:
        rep = C.compose(a.output.resolve(), opts)
    except C.ComposeError as exc:
        sys.exit(f"ve compose: {exc}")
    print(json.dumps(rep, indent=2) if a.json else C.render_report(rep))


def cmd_vocal(a) -> None:
    from videoeditor.core import tune as T, vocal as V

    try:
        if a.action == "presets":
            for name, p in V.PRESETS.items():
                print(f"{name}: {p['about']}")
            return
        if a.action == "init":
            out = a.chain.resolve()
            if out.exists() and not a.force:
                sys.exit(f"ve vocal: {out} exists; edit it, or pass --force to replace it")
            ch = V.preset_chain(a.preset, key=a.key, ref=a.ref, bpm=a.bpm, sr=a.sr)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(ch, indent=1) + "\n", encoding="utf-8")
            print(f"wrote {out} ({a.preset}); edit any stage, then: ve vocal run <take> --chain {out} -o <folder>")
            return
        if a.action == "placeholder":
            out = a.output.resolve()
            if out.exists() and not a.force:
                sys.exit(f"ve vocal: {out} exists")
            x, meta = V.synthetic_take(seed=a.seed, bpm=a.bpm, bars=a.bars)
            T.save_wav(x, meta["sr"], out)
            out.with_suffix(".json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")
            print(f"wrote {out}: {V.PLACEHOLDER_LABEL}")
            return
        if a.chain and a.preset:
            sys.exit("ve vocal: give --chain or --preset, not both")
        if a.chain:
            chain = V.load_chain(a.chain)
            for k in ("key", "ref", "bpm"):             # flags given on the command line override the chain
                if getattr(a, k) is not None:
                    chain[k] = getattr(a, k)
            chain = V.validate(chain)
        else:                                           # a preset is checked with the flags already in place
            chain = V.preset_chain(a.preset or "pop", key=a.key or "auto", ref=a.ref or "440", bpm=a.bpm)
        out = (a.output or a.take.with_name(a.take.stem + "-vocal")).resolve()
        rep = V.run(a.take, out, chain, pictures=not a.no_pictures, keep_stages=a.keep_stages)
    except V.VocalError as exc:
        sys.exit(f"ve vocal: {exc}")
    print(json.dumps(rep, indent=2) if a.json else V.render_report(rep))


def cmd_mix(a) -> None:
    from videoeditor.core import mix as MX

    try:
        if a.action == "init":
            out = a.spec.resolve()
            if out.exists() and not a.force:
                sys.exit(f"ve mix: {out} exists; edit it, or pass --force to replace it")
            spec = {"kind": MX.KIND, "version": 1, "stems": [MX.parse_stem(s) for s in a.stem],
                    "target_lufs": a.target, "ceiling_db": a.ceiling}
            # Paths are kept relative to the spec's folder where they can be.
            for s in spec["stems"]:
                w = Path(s["wav"]).resolve()
                try:
                    s["wav"] = str(w.relative_to(out.parent))
                except ValueError:
                    s["wav"] = str(w)
            spec = MX.validate(spec)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(spec, indent=1) + "\n", encoding="utf-8")
            print(f"wrote {out}; edit levels, pans, the duck and the bus, then: ve mix run {out} -o <folder>")
            return
        if not a.spec.is_file():
            sys.exit(f"ve mix: no mix spec at {a.spec}; write one with: ve mix init {a.spec} --stem NAME=PATH,role=...")
        spec = json.loads(a.spec.read_text(encoding="utf-8"))
        for k, v in (("target_lufs", a.target), ("ceiling_db", a.ceiling)):
            if v is not None:
                spec[k] = v
        out = (a.output or a.spec.with_name(a.spec.stem + "-master")).resolve()
        rep = MX.mix(spec, out, base=a.spec.resolve().parent)
    except (MX.MixSpecError, ValueError, OSError) as exc:
        sys.exit(f"ve mix: {exc}")
    print(json.dumps(rep, indent=2, default=str) if a.json else MX.render_report(rep))


def _target(v: str):
    from videoeditor.core import mix as MX
    if v in MX.TARGETS:
        return v
    try:
        return float(v)
    except ValueError:
        raise argparse.ArgumentTypeError(f"a LUFS number or one of {', '.join(MX.TARGETS)}") from None


def _corpus(items) -> list:
    out = []
    for it in items or []:
        sid, _, path = it.rpartition("=") if "=" in it else ("", "", it)
        path = Path(path)
        out.append((path, sid or path.stem))
    return out


def cmd_resound(a) -> None:
    from videoeditor.core.resound import auto, breaker, cutlist as CL, dsp, kit as K

    try:
        if a.action == "break":
            analysis = json.loads(a.analysis.read_text(encoding="utf-8")) if a.analysis else None
            ways = tuple(w.strip() for w in a.ways.split(",") if w.strip())
            if a.stems and "stems" not in ways:
                ways += ("stems",)
            out = a.output or Path(f"{a.sound.stem}-broken")
            info = breaker.break_sound(a.sound, out.resolve(), a.id, ways=ways, analysis=analysis,
                                       n_bands=a.bands, n_regions=a.regions, seed=a.seed)
            print(json.dumps(info, indent=2) if a.json else breaker.render_report(info))
        elif a.action == "render":
            out = a.output or a.cutlist.parent
            rep = CL.render(a.cutlist.resolve(), out.resolve(), write_slices=not a.no_slices,
                            slice_pictures=not a.no_pictures)
            print(json.dumps(rep, indent=2) if a.json else CL.render_report(rep))
        elif a.action == "match":
            contour = json.loads(a.contour) if a.contour else None
            weights = json.loads(a.weights) if a.weights else None
            cl = auto.match(_corpus(a.corpus), a.output, target=a.target, contour=contour, length=a.length,
                            grain_ms=a.grain_ms, hop_ms=a.hop_ms, weights=weights, jump_cost=a.jump_cost,
                            name=a.name, seed=a.seed, target_id=a.target_id)
            print(json.dumps(cl["auto"], indent=2))
            if a.render:
                rep = CL.render(a.output.resolve(), a.render.resolve())
                print(CL.render_report(rep))
        elif a.action == "sort":
            cl = auto.sort(_corpus(a.corpus), a.output, by=a.by, parts=tuple(a.parts.split(",")),
                           descending=a.descending, gap_s=a.gap, name=a.name, seed=a.seed)
            print(json.dumps({k: v for k, v in cl["auto"].items() if k != "order"}, indent=2)
                  + f"\n{len(cl['slices'])} pieces in order")
            if a.render:
                rep = CL.render(a.output.resolve(), a.render.resolve())
                print(CL.render_report(rep))
        elif a.action == "kit":
            kit = K.write_kit(a.kit, [K.parse_slot(s) for s in a.slots])
            print(json.dumps(kit, indent=2))
        elif a.action == "features":
            x = CL._load_audio(a.sound, 44100)
            print(json.dumps(dsp.summarise(dsp.frame_features(x, 44100)), indent=2))
    except (CL.ResoundError, dsp.DSPError, json.JSONDecodeError, OSError) as exc:
        sys.exit(f"ve resound {a.action}: {exc}")


def cmd_edl(a) -> None:
    sources = {}
    for s in a.source:
        name, _, path = s.partition("=")
        if not path:
            sys.exit(f"--source expects NAME=PATH, got {s!r}")
        sources[name] = str(Path(path).resolve())
    ranges = json.loads(a.ranges.read_text(encoding="utf-8"))
    for r in ranges:
        if "source" not in r:
            if len(sources) != 1:
                sys.exit("ranges without 'source' need exactly one --source")
            r["source"] = next(iter(sources))
        if r["source"] not in sources:
            sys.exit(f"range references unknown source {r['source']!r}")
    edl = {"version": 1, "sources": sources,
           "ranges": [{k: v for k, v in r.items() if k in ("source", "start", "end", "beat", "quote", "reason")} for r in ranges],
           "total_duration_s": round(sum(float(r["end"]) - float(r["start"]) for r in ranges), 3)}
    if a.grade:
        edl["grade"] = a.grade
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(edl, indent=2), encoding="utf-8")
    print(f"{a.output} ({len(ranges)} ranges, {edl['total_duration_s']}s)")


def cmd_captions(a) -> None:
    from videoeditor.core import captions

    captions.main([str(a.edl), "--style", a.style])


def cmd_render(a) -> None:
    from videoeditor.core import render

    sys.argv = ["ve render", str(a.edl), "-o", str(a.output), *a.extra]
    render.main()


def cmd_grade(a) -> None:
    from videoeditor.core import grade

    sys.argv = ["ve grade", *a.extra]
    grade.main()


def cmd_timeline(a) -> None:
    from videoeditor.core import timeline

    sys.argv = ["ve timeline", *a.extra]
    timeline.main()


def cmd_overlay(a) -> None:
    from videoeditor.core import overlays

    if a.engine == "pil":
        if not a.text:
            sys.exit("the pil engine needs the card text")
        print(overlays.render_text_card(a.text, a.output, a.duration, font_path=a.font))
        return
    pages, duration = None, a.duration
    if a.captions_from:
        edl_path = a.captions_from.resolve()
        edl = json.loads(edl_path.read_text(encoding="utf-8"))
        pages = overlays.caption_pages_from_edl(edl, edl_path.parent)
        duration = a.duration if a.duration_set else float(edl.get("total_duration_s") or a.duration)
    w, h = (int(v) for v in a.size.lower().split("x"))
    spec = overlays.build_overlay_spec(title=a.text, pages=pages, duration=duration, size=(w, h),
                                       transparent=a.transparent, font_family=a.font_family)
    slot = overlays.scaffold_remotion_slot(a.output.resolve().parent, spec)
    print(overlays.render_remotion(slot, a.output.name, a.transparent, a.browser))


def cmd_doctor(a) -> None:
    from videoeditor import doctor

    raise SystemExit(doctor.main(as_json=a.json))


def cmd_publish(a) -> None:
    from videoeditor.publish import cli as publish_cli

    publish_cli.main(a.extra)


def cmd_finish(a) -> None:
    """Single video in -> optional captions + grade + loudnorm -> out. Used for per-clip finishing."""
    from videoeditor.core import captions, transcribe as T
    from videoeditor.core.platform import probe

    video = a.video.resolve()
    edit = a.edit_dir.resolve() if a.edit_dir else a.output.resolve().parent / f"edit_{video.stem}"
    edit.mkdir(parents=True, exist_ok=True)
    dur = probe(video)["duration"]
    edl = {"version": 1, "sources": {video.stem: str(video)},
           "ranges": [{"source": video.stem, "start": 0.0, "end": dur}], "total_duration_s": dur}
    if a.grade:
        edl["grade"] = a.grade
    if a.captions != "none":
        T.transcribe(video, edit, a.model, None if a.language == "auto" else a.language)
        edl["subtitles"] = str(captions.build_captions(edl, edit, a.captions))
    edl_path = edit / "edl.json"
    edl_path.write_text(json.dumps(edl, indent=2), encoding="utf-8")
    from videoeditor.core import render
    sys.argv = ["ve render", str(edl_path), "-o", str(a.output.resolve())]
    render.main()


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="ve", description="Questionnaire-driven video editor")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("ask", help="questionnaire -> brief.json -> recipe")
    p.add_argument("sources", nargs="*")
    p.add_argument("--answers", help="JSON of answers (skips prompts for those keys)")
    p.add_argument("--defaults", action="store_true", help="use defaults for unanswered questions, no prompts")
    p.add_argument("--schema", action="store_true", help="print the questions as JSON and exit")
    p.add_argument("--edit-dir", type=Path)
    p.set_defaults(fn=cmd_ask)

    p = sub.add_parser("plan", help="print the selected recipe's steps")
    p.add_argument("--edit-dir", type=Path)
    p.set_defaults(fn=cmd_plan)

    p = sub.add_parser("transcribe", help="local Whisper -> Scribe-shaped JSON (cached)")
    p.add_argument("video", type=Path, nargs="+")
    p.add_argument("--edit-dir", type=Path)
    p.add_argument("--model", default="base.en")
    p.add_argument("--language", default="en")
    p.add_argument("--vad", action="store_true")
    p.add_argument("--force", action="store_true")
    p.add_argument("--backend", default="faster-whisper", choices=["faster-whisper", "whisperx"],
                   help="whisperx = tighter word timing + optional speaker labels (extra: speech-plus)")
    p.add_argument("--diarize", action="store_true", help="label speakers (whisperx backend, needs HF_TOKEN)")
    p.add_argument("--hf-token", help="Hugging Face token for diarization (or set HF_TOKEN)")
    p.add_argument("--min-speakers", type=int)
    p.add_argument("--max-speakers", type=int)
    p.add_argument("--clean-speech", action="store_true",
                   help="separate the vocals stem first (Demucs, extra: stems); for music under speech")
    p.set_defaults(fn=cmd_transcribe)

    p = sub.add_parser("pack", help="transcripts -> takes_packed.md")
    p.add_argument("--edit-dir", type=Path)
    p.add_argument("-o", "--output", type=Path)
    p.set_defaults(fn=cmd_pack)

    p = sub.add_parser("find", help="detect audio impact transients")
    p.add_argument("video", type=Path)
    p.add_argument("--band", default="1000:6000")
    p.add_argument("--min-flux", type=float, default=30.0)
    p.add_argument("--min-gap", type=float, default=0.6)
    p.add_argument("--top", type=int, default=0)
    p.add_argument("--shots", action="store_true", help="emit cut ranges (0.4s before, 0.5s after each strike)")
    p.add_argument("--stem", help="detect on an isolated stem (e.g. drums) when music is playing (extra: stems)")
    p.add_argument("--edit-dir", type=Path)
    p.add_argument("-o", "--output", type=Path)
    p.set_defaults(fn=cmd_find)

    p = sub.add_parser("verify", help="grab a frame per candidate so off-screen events can be dropped")
    p.add_argument("video", type=Path)
    p.add_argument("candidates", type=Path)
    p.add_argument("--out", type=Path, required=True)
    p.set_defaults(fn=cmd_verify)

    p = sub.add_parser("cut", help="accurate re-encoded cut of one range")
    p.add_argument("video", type=Path)
    p.add_argument("--start", type=float, required=True)
    p.add_argument("--end", type=float, required=True)
    p.add_argument("-o", "--output", type=Path, required=True)
    p.set_defaults(fn=cmd_cut)

    p = sub.add_parser("reframe", help="landscape -> 1080x1920 (center | pan | split)")
    p.add_argument("clip", type=Path)
    p.add_argument("-o", "--output", type=Path, required=True)
    p.add_argument("--mode", choices=["center", "pan", "split"], default="center")
    p.add_argument("--left-roi")
    p.add_argument("--right-roi")
    p.add_argument("--min-dwell", type=float, default=1.0)
    p.add_argument("--turns", type=Path, help="diarized transcript JSON: use real speaker turns instead of motion")
    p.add_argument("--speaker-map", help="SPEAKER_00=left,SPEAKER_01=right")
    p.add_argument("--clip-start", type=float, default=0.0, help="clip start time within the transcribed source")
    p.set_defaults(fn=cmd_reframe)

    p = sub.add_parser("separate", help="split audio into stems with Demucs (extra: stems)")
    p.add_argument("media", type=Path)
    p.add_argument("--stems", nargs="+", default=["vocals", "no_vocals"],
                   help="e.g. vocals drums bass other, or no_vocals for everything else")
    p.add_argument("--model", default="htdemucs")
    p.add_argument("--device", default="cpu")
    p.add_argument("--edit-dir", type=Path)
    p.set_defaults(fn=cmd_separate)

    p = sub.add_parser("tune", help="pitch-correct a sung vocal to a key (extra: tune; --separate also needs stems)")
    p.add_argument("media", type=Path, help="a dry vocal, or a full song with --separate")
    p.add_argument("-o", "--output", type=Path, help="default: <name>.tuned.wav beside the input")
    p.add_argument("--key", default="auto",
                   help="'A minor', 'F# major', 'Bb dorian', 'C D E G A', 'chromatic', or auto (detected; check it)")
    p.add_argument("--ref", default="440",
                   help="A4 in Hz (default 440), or auto: the singer's own reference, from their held notes (a cappella)")
    p.add_argument("--speed", type=float, default=60.0,
                   help="retune speed in ms: 0 = hard robotic snap, 40-120 = natural (keeps vibrato). Default 60")
    p.add_argument("--amount", type=float, default=1.0, help="how far to pull, 0..1 (default 1)")
    p.add_argument("--separate", action="store_true", help="take the vocal out of a full song first (Demucs), then remix")
    p.add_argument("--report", action="store_true", help="analyse only: cents off the key and a pitch picture, no audio")
    p.add_argument("--edit-dir", type=Path, help="where Demucs stems are cached (default: stems/ beside the output)")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_tune)

    p = sub.add_parser("compose", help="write a song and render each part as its own stem, plus MIDI (no extra, no network)")
    p.add_argument("-o", "--output", type=Path, default=Path("composed"), help="output folder (default ./composed)")
    p.add_argument("--spec", type=Path, help="a song.json from an earlier run (hand-edited parts are kept); flags override it")
    p.add_argument("--style", choices=["pop", "lofi", "rock", "ambient", "hyperpop"], help="default pop")
    p.add_argument("--key", help="'A minor', 'F# major', 'D dorian' (default A minor)")
    p.add_argument("--tempo", type=float, help="bpm (default: the style's)")
    p.add_argument("--bars", type=int, help="body length in bars (default 16: intro 4, main 8, outro 4, then a 1-bar ending)")
    p.add_argument("--progression", help="one chord per bar, cycled: 'Am F C G' or numerals 'i VI III VII'")
    p.add_argument("--parts", help="comma list of drums,bass,chords,lead (default all; ambient leaves out drums)")
    p.add_argument("--seed", type=int, help="a different seed, a different melody and groove (default 1)")
    p.add_argument("--swing", type=float, help="0.5 straight to 0.75 (default: the style's)")
    p.add_argument("--ref", type=float, help="A4 in Hz (default 440)")
    p.add_argument("--title")
    p.add_argument("--kit", type=Path, help="kit.json: local WAVs for slots kick, snare, hat, ohat, crash, bass, chords, "
                                            "lead (pitched slots carry a root note); see ve resound kit")
    p.add_argument("--kit-only", action="store_true", help="refuse to synthesise: every drum lane and part the song uses must have a kit slot")
    p.add_argument("--sr", type=int, default=44100, help=argparse.SUPPRESS)
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_compose)

    p = sub.add_parser("resound", help="break sounds apart, stress them and splice them into new ones from a cut list")
    rs = p.add_subparsers(dest="action", required=True)
    q = rs.add_parser("break", help="take one sound apart every way, each piece its own WAV, plus cuts.json")
    q.add_argument("sound", type=Path)
    q.add_argument("-o", "--output", type=Path, help="folder (default ./<name>-broken)")
    q.add_argument("--id", help="the source's id, written into every slice (default: the file name)")
    q.add_argument("--ways", default="time,bands,regions,hpss,world", help="comma list of time,bands,regions,hpss,world,stems")
    q.add_argument("--stems", action="store_true", help="also Demucs stems (extra: stems)")
    q.add_argument("--analysis", type=Path, help="a JSON with onsets [s] and envelope [{t, db}] (e.g. a listen report)")
    q.add_argument("--bands", type=int, default=4)
    q.add_argument("--regions", type=int, default=4)
    q.add_argument("--seed", type=int, default=1)
    q.add_argument("--json", action="store_true")
    q = rs.add_parser("render", help="render a cut list: outputs, slices, before/after pictures, lineage.png")
    q.add_argument("cutlist", type=Path)
    q.add_argument("-o", "--output", type=Path, help="folder (default: beside the cut list)")
    q.add_argument("--no-slices", action="store_true", help="do not write slices/*.wav")
    q.add_argument("--no-pictures", action="store_true", help="no before/after picture per slice")
    q.add_argument("--json", action="store_true")
    q = rs.add_parser("match", help="auto: rebuild a target sound or contour from grains of a corpus (writes a cut list)")
    q.add_argument("--corpus", nargs="+", required=True, help="WAVs, each PATH or ID=PATH")
    q.add_argument("--target", type=Path, help="the sound to imitate")
    q.add_argument("--target-id")
    q.add_argument("--contour", help='JSON breakpoints, e.g. \'{"centroid": [200, 4000], "level": [-30, -10]}\'')
    q.add_argument("--length", type=float, help="seconds (a contour needs it; trims a target)")
    q.add_argument("--grain-ms", type=float, default=80.0)
    q.add_argument("--hop-ms", type=float, default=40.0)
    q.add_argument("--weights", help='JSON, e.g. \'{"centroid": 2, "onset": 0}\'')
    q.add_argument("--jump-cost", type=float, default=0.6, help="higher keeps longer runs of one source")
    q.add_argument("--name", default="match")
    q.add_argument("--seed", type=int, default=1)
    q.add_argument("-o", "--output", type=Path, required=True, help="the cut list to write")
    q.add_argument("--render", type=Path, help="also render it into this folder")
    q = rs.add_parser("sort", help="auto: break a corpus at its onsets and lay the pieces out in order of a feature")
    q.add_argument("--corpus", nargs="+", required=True, help="WAVs, each PATH or ID=PATH")
    q.add_argument("--by", default="centroid", choices=["centroid", "flatness", "level", "onset"])
    q.add_argument("--parts", default="hit,body,tail", help="which part of each onset segment: comma list of hit, body, tail")
    q.add_argument("--descending", action="store_true")
    q.add_argument("--gap", type=float, default=0.05)
    q.add_argument("--name", default="sorted")
    q.add_argument("--seed", type=int, default=1)
    q.add_argument("-o", "--output", type=Path, required=True)
    q.add_argument("--render", type=Path)
    q = rs.add_parser("kit", help="write a kit.json for ve compose --kit from SLOT=PATH[:ROOT] pairs")
    q.add_argument("kit", type=Path)
    q.add_argument("slots", nargs="+")
    q = rs.add_parser("features", help="a sound's measured features (centroid, flatness, onsets, bands)")
    q.add_argument("sound", type=Path)
    p.set_defaults(fn=cmd_resound)

    p = sub.add_parser("vocal", help="a studio vocal chain from a chain JSON: cleanup to effects, with pictures (no network)")
    vs = p.add_subparsers(dest="action", required=True)
    q = vs.add_parser("presets", help="list the presets (natural, pop, hyperpop)")
    q = vs.add_parser("init", help="write a preset as an editable chain JSON")
    q.add_argument("chain", type=Path)
    q.add_argument("--preset", default="pop", choices=["natural", "pop", "hyperpop"])
    q.add_argument("--key", default="auto", help="'A minor', 'F# major', or auto (detected; check it)")
    q.add_argument("--ref", default="440", help="A4 in Hz, or auto")
    q.add_argument("--bpm", type=float, help="the song's tempo, for delay throws in note values")
    q.add_argument("--sr", type=int, default=44100)
    q.add_argument("--force", action="store_true", help="replace an existing chain file")
    q = vs.add_parser("run", help="run a take through a chain (or a preset): vocal.wav, lead.wav, checks, pictures")
    q.add_argument("take", type=Path, help="a dry vocal take (any format ffmpeg reads)")
    q.add_argument("--chain", type=Path, help="a chain JSON (from ve vocal init); default: --preset")
    q.add_argument("--preset", choices=["natural", "pop", "hyperpop"])
    q.add_argument("-o", "--output", type=Path, help="folder (default <take>-vocal beside the take)")
    q.add_argument("--key", help="overrides the chain's key ('A minor', or auto)")
    q.add_argument("--ref", help="overrides the chain's A4 reference (Hz, or auto)")
    q.add_argument("--bpm", type=float, help="overrides the chain's tempo")
    q.add_argument("--keep-stages", action="store_true", help="also write each stage's audio")
    q.add_argument("--no-pictures", action="store_true")
    q.add_argument("--json", action="store_true")
    q = vs.add_parser("placeholder", help="write a synthetic test voice, clearly labelled as one")
    q.add_argument("-o", "--output", type=Path, required=True)
    q.add_argument("--seed", type=int, default=3)
    q.add_argument("--bpm", type=float, default=150.0)
    q.add_argument("--bars", type=int, default=4)
    q.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_vocal)

    p = sub.add_parser("mix", help="mix and master stems from a mix JSON: levels, pans, ducking, bus, limiter (no network)")
    ms = p.add_subparsers(dest="action", required=True)
    q = ms.add_parser("init", help="write an editable mix JSON from stems")
    q.add_argument("spec", type=Path)
    q.add_argument("--stem", action="append", required=True, metavar="NAME=PATH[,gain=DB][,pan=P][,role=R]",
                   help="role is vocal, beat or other; beat stems duck under vocal stems")
    q.add_argument("--target", type=_target, default="streaming", help="LUFS, or hyperpop (-9), streaming (-14), club, podcast")
    q.add_argument("--ceiling", type=float, default=-1.0, help="true-peak ceiling in dBTP (default -1)")
    q.add_argument("--force", action="store_true")
    q = ms.add_parser("run", help="mix a mix JSON: mix.wav, report.json, scope.png, spectrum.png")
    q.add_argument("spec", type=Path)
    q.add_argument("-o", "--output", type=Path, help="folder (default <spec>-master beside the spec)")
    q.add_argument("--target", type=_target, help="overrides the spec's loudness target")
    q.add_argument("--ceiling", type=float, help="overrides the spec's true-peak ceiling")
    q.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_mix)

    p = sub.add_parser("edl", help="build edl.json from sources and a ranges JSON list")
    p.add_argument("--source", action="append", required=True, metavar="NAME=PATH")
    p.add_argument("--ranges", type=Path, required=True)
    p.add_argument("--grade")
    p.add_argument("-o", "--output", type=Path, required=True)
    p.set_defaults(fn=cmd_edl)

    p = sub.add_parser("captions", help="build captions for an EDL")
    p.add_argument("edl", type=Path)
    p.add_argument("--style", default="bold-overlay", choices=["bold-overlay", "opus", "karaoke", "minimal"])
    p.set_defaults(fn=cmd_captions)

    p = sub.add_parser("render", help="EDL -> video (extra flags pass through to render.py)")
    p.add_argument("edl", type=Path)
    p.add_argument("-o", "--output", type=Path, required=True)
    p.set_defaults(fn=cmd_render)

    p = sub.add_parser("grade", help="colour grade (flags pass through to grade.py)")
    p.set_defaults(fn=cmd_grade)

    p = sub.add_parser("timeline", help="filmstrip + waveform PNG (args pass through to timeline.py)")
    p.set_defaults(fn=cmd_timeline)

    p = sub.add_parser("overlay", help="overlay clip: PIL text card, or a Remotion slot (titles/captions)")
    p.add_argument("text", nargs="?", help="title / card text")
    p.add_argument("--engine", choices=["pil", "remotion"], default="pil")
    p.add_argument("--duration", type=float, default=None, help="seconds (default 4, or the EDL length with --captions-from)")
    p.add_argument("--font", help="pil: path to a .ttf")
    p.add_argument("--font-family", help="remotion: installed font family name")
    p.add_argument("--captions-from", type=Path, help="remotion: EDL whose captions become overlay pages")
    p.add_argument("--transparent", action="store_true", help="remotion: WebM with alpha instead of an opaque MP4")
    p.add_argument("--size", default="1920x1080", help="remotion: WxH")
    p.add_argument("--browser", help="remotion: Chrome/Chromium executable (or set REMOTION_BROWSER_EXECUTABLE)")
    p.add_argument("-o", "--output", type=Path, required=True)
    p.set_defaults(fn=cmd_overlay)

    p = sub.add_parser("doctor", help="what is installed and configured (names only, never credential values)")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_doctor)

    p = sub.add_parser("publish", add_help=False, help="send a finished video through official platform APIs (dry run by default)")
    p.set_defaults(fn=cmd_publish)

    p = sub.add_parser("finish", help="caption/grade/loudnorm one finished clip")
    p.add_argument("video", type=Path)
    p.add_argument("-o", "--output", type=Path, required=True)
    p.add_argument("--captions", default="none", choices=["none", "bold-overlay", "opus", "karaoke", "minimal"])
    p.add_argument("--grade")
    p.add_argument("--model", default="base.en")
    p.add_argument("--language", default="en")
    p.add_argument("--edit-dir", type=Path)
    p.set_defaults(fn=cmd_finish)

    a, extra = ap.parse_known_args(argv)
    if a.cmd == "overlay":  # distinguish "default 4s" from "user asked for 4s" (EDL length wins only by default)
        a.duration_set = a.duration is not None
        a.duration = a.duration if a.duration is not None else 4.0
    if extra and a.cmd not in ("render", "grade", "timeline", "publish"):
        ap.error(f"unrecognized arguments: {' '.join(extra)}")
    a.extra = extra  # render/grade/timeline pass these through to their own parsers
    a.fn(a)


if __name__ == "__main__":
    main()
