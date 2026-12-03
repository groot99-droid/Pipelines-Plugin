"""`au`: the audio tools in one entry point: separate, tune, compose, resound, vocal, repair, follow, mix and doctor.

Every command takes local file paths, writes its decisions to a JSON beside its audio, and draws pictures to read.
None touches the network (Demucs fetches its model weights on first use). Read skills/audio/references/music.md
before music work."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def _edit_dir(arg: Path | None, fallback_from: str | None = None) -> Path:
    if arg:
        return arg.resolve()
    if fallback_from:
        return Path(fallback_from).resolve().parent / "edit"
    return Path.cwd() / "edit"


def cmd_separate(a) -> None:
    from audiotools.core import stems

    paths = stems.separate(a.media.resolve(), _edit_dir(a.edit_dir, str(a.media)) / "stems", a.stems,
                           model=a.model, device=a.device)
    for name, p in paths.items():
        print(f"{name}: {p}")


def cmd_tune(a) -> None:
    from audiotools.core import tune as T

    opts = T.Options(key=a.key, ref=a.ref, speed_ms=a.speed, amount=a.amount, separate=a.separate, report_only=a.report,
                     stems_dir=(a.edit_dir.resolve() / "stems") if a.edit_dir else None)
    try:
        rep = T.tune(a.media.resolve(), a.output.resolve() if a.output else None, opts)
    except T.TuneError as exc:
        sys.exit(f"au tune: {exc}")
    print(json.dumps(rep, indent=2) if a.json else T.render_report(rep))


def cmd_compose(a) -> None:
    from audiotools.core import compose as C

    opts = C.Options(spec=a.spec.resolve() if a.spec else None, title=a.title, style=a.style, tempo=a.tempo,
                     key=a.key, ref=a.ref, seed=a.seed, swing=a.swing, bars=a.bars, progression=a.progression,
                     parts=a.parts, sr=a.sr, kit=a.kit.resolve() if a.kit else None,
                     kit_only=a.kit_only)
    try:
        rep = C.compose(a.output.resolve(), opts)
    except C.ComposeError as exc:
        sys.exit(f"au compose: {exc}")
    print(json.dumps(rep, indent=2) if a.json else C.render_report(rep))


def cmd_vocal(a) -> None:
    from audiotools.core import tune as T, vocal as V

    try:
        if a.action == "presets":
            for name, p in V.PRESETS.items():
                print(f"{name}: {p['about']}")
            return
        if a.action == "init":
            out = a.chain.resolve()
            if out.exists() and not a.force:
                sys.exit(f"au vocal: {out} exists; edit it, or pass --force to replace it")
            ch = V.preset_chain(a.preset, key=a.key, ref=a.ref, bpm=a.bpm, sr=a.sr)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(ch, indent=1) + "\n", encoding="utf-8")
            print(f"wrote {out} ({a.preset}); edit any stage, then: au vocal run <take> --chain {out} -o <folder>")
            return
        if a.action == "placeholder":
            out = a.output.resolve()
            if out.exists() and not a.force:
                sys.exit(f"au vocal: {out} exists")
            x, meta = V.synthetic_take(seed=a.seed, bpm=a.bpm, bars=a.bars)
            T.save_wav(x, meta["sr"], out)
            out.with_suffix(".json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")
            print(f"wrote {out}: {V.PLACEHOLDER_LABEL}")
            return
        if a.chain and a.preset:
            sys.exit("au vocal: give --chain or --preset, not both")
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
        sys.exit(f"au vocal: {exc}")
    print(json.dumps(rep, indent=2) if a.json else V.render_report(rep))


def cmd_repair(a) -> None:
    from audiotools.core import repair as RP

    try:
        if a.action == "presets":
            for name, p in RP.PRESETS.items():
                print(f"{name}: {p['about']}")
            for st in RP.ORDER:
                print(f"  {st:<9} {RP.WHAT[st]}")
            return
        if a.action == "diagnose":
            d = RP.diagnose(a.take, a.sr)
            print(json.dumps(d, indent=2, default=RP._json) if a.json else RP.render_diagnosis(d))
            return
        if a.action == "init":
            out = a.chain.resolve()
            if out.exists() and not a.force:
                sys.exit(f"au repair: {out} exists; edit it, or pass --force to replace it")
            if getattr(a, "from_take", None):
                ch = RP.chain_from_diagnosis(RP.diagnose(a.from_take, a.sr), a.preset)
            else:
                ch = RP.preset_chain(a.preset, a.sr, only=a.only.split(",") if a.only else None)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(ch, indent=1, default=RP._json) + "\n", encoding="utf-8")
            on = [s["stage"] for s in ch["stages"] if s["on"]]
            print(f"wrote {out} ({a.preset}; on: {', '.join(on) or 'none'}); edit any stage, then: "
                  f"au repair run <take> --chain {out} -o <folder>")
            return
        if a.action == "align":
            rep = RP.align_files([a.ref, *a.others], a.output, a.sr, a.max_ms)
            print(json.dumps(rep, indent=2, default=RP._json))
            return
        if a.chain and a.preset:
            sys.exit("au repair: give --chain or --preset, not both")
        chain = RP.load_chain(a.chain) if a.chain else RP.preset_chain(a.preset or "gentle", a.sr,
                                                                       only=a.only.split(",") if a.only else None)
        out = (a.output or a.take.with_name(a.take.stem + "-repair")).resolve()
        if out == a.take.resolve().parent:
            sys.exit("au repair: the output folder must not be the take's own folder; give -o <new folder>")
        rep = RP.run(a.take, out, chain, pictures=not a.no_pictures, solo=a.solo)
    except RP.RepairError as exc:
        sys.exit(f"au repair: {exc}")
    print(json.dumps(rep, indent=2, default=RP._json) if a.json else RP.render_report(rep))


def cmd_follow(a) -> None:
    from audiotools.core import follow as F

    try:
        s = F.settings(lo_s=a.lo, hi_s=a.hi, pref_s=a.pref, lam=a.steady, pref_w=a.pref_weight)
        out = (a.output or a.take.with_name(a.take.stem + "-follow")).resolve()
        if out == a.take.resolve().parent:
            sys.exit("au follow: the output folder must not be the take's own folder; give -o <new folder>")
        res = F.follow(a.take, out, s, a.sr, a.start, a.end, pictures=not a.no_pictures, clicks=not a.no_click)
    except F.FollowError as exc:
        sys.exit(f"au follow: {exc}")
    print(json.dumps(res, indent=1) if a.json else F.render(res))


def cmd_mix(a) -> None:
    from audiotools.core import mix as MX

    try:
        if a.action == "init":
            out = a.spec.resolve()
            if out.exists() and not a.force:
                sys.exit(f"au mix: {out} exists; edit it, or pass --force to replace it")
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
            print(f"wrote {out}; edit levels, pans, the duck and the bus, then: au mix run {out} -o <folder>")
            return
        if not a.spec.is_file():
            sys.exit(f"au mix: no mix spec at {a.spec}; write one with: au mix init {a.spec} --stem NAME=PATH,role=...")
        spec = json.loads(a.spec.read_text(encoding="utf-8"))
        for k, v in (("target_lufs", a.target), ("ceiling_db", a.ceiling)):
            if v is not None:
                spec[k] = v
        out = (a.output or a.spec.with_name(a.spec.stem + "-master")).resolve()
        rep = MX.mix(spec, out, base=a.spec.resolve().parent)
    except (MX.MixSpecError, ValueError, OSError) as exc:
        sys.exit(f"au mix: {exc}")
    print(json.dumps(rep, indent=2, default=str) if a.json else MX.render_report(rep))


def _target(v: str):
    from audiotools.core import mix as MX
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
    from audiotools.core.resound import auto, breaker, cutlist as CL, dsp, kit as K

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
        sys.exit(f"au resound {a.action}: {exc}")


def cmd_doctor(a) -> None:
    from audiotools import doctor
    rep = doctor.report()
    print(json.dumps(rep, indent=2) if a.json else doctor.render(rep))
    if rep["problems"]:
        sys.exit(1)


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="au", description="Audio tools: separate, tune, compose, resound, vocal, mix")
    sub = ap.add_subparsers(dest="cmd", required=True)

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
                                            "lead (pitched slots carry a root note); see au resound kit")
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
    q = rs.add_parser("kit", help="write a kit.json for au compose --kit from SLOT=PATH[:ROOT] pairs")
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
    q.add_argument("--chain", type=Path, help="a chain JSON (from au vocal init); default: --preset")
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

    p = sub.add_parser("repair", help="diagnose and repair a vocal take: noise, room, clicks, harshness, sibilance, "
                                      "low end, clipping, nasal high notes, breaths, level, timing (no network)")
    rp = p.add_subparsers(dest="action", required=True)
    q = rp.add_parser("presets", help="list the presets and the eleven stages")
    q = rp.add_parser("diagnose", help="measure every stage's problem in a take and say which stages it needs")
    q.add_argument("take", type=Path)
    q.add_argument("--sr", type=int, default=44100)
    q.add_argument("--json", action="store_true")
    q = rp.add_parser("init", help="write an editable repair chain JSON (from a preset, or from a diagnosis)")
    q.add_argument("chain", type=Path)
    q.add_argument("--preset", default="gentle", choices=["gentle", "voice", "restore"])
    q.add_argument("--from", dest="from_take", type=Path, help="turn on only the stages a diagnosis of this take needs")
    q.add_argument("--only", help="comma-separated stages to turn on (default: the preset's)")
    q.add_argument("--sr", type=int, default=44100)
    q.add_argument("--force", action="store_true", help="replace an existing chain file")
    q = rp.add_parser("run", help="run a take through a repair chain: repaired.wav, checks, a picture per stage")
    q.add_argument("take", type=Path, help="a take (any format ffmpeg reads)")
    q.add_argument("--chain", type=Path, help="a chain JSON (from au repair init); default: --preset")
    q.add_argument("--preset", choices=["gentle", "voice", "restore"])
    q.add_argument("--only", help="with --preset: comma-separated stages to turn on")
    q.add_argument("-o", "--output", type=Path, help="a new folder (default <take>-repair beside the take)")
    q.add_argument("--solo", action="store_true", help="also each stage alone on the take, and what it removed")
    q.add_argument("--sr", type=int, default=44100)
    q.add_argument("--no-pictures", action="store_true")
    q.add_argument("--json", action="store_true")
    q = rp.add_parser("align", help="line separate takes or mics up with the first (time and polarity)")
    q.add_argument("ref", type=Path)
    q.add_argument("others", type=Path, nargs="+")
    q.add_argument("-o", "--output", type=Path, required=True)
    q.add_argument("--max-ms", type=float, default=500.0, help="the largest offset to look for")
    q.add_argument("--sr", type=int, default=44100)
    p.set_defaults(fn=cmd_repair)

    p = sub.add_parser("follow", help="a pulse that follows a rubato take: beats from its own onsets, free to "
                                      "speed up and slow down (beats.json, click.wav, beats.png; no network)")
    p.add_argument("take", type=Path, help="a take (any format ffmpeg reads)")
    p.add_argument("-o", "--output", type=Path, help="a new folder (default <take>-follow beside the take)")
    p.add_argument("--lo", type=float, help="the shortest beat, seconds (default 0.4)")
    p.add_argument("--hi", type=float, help="the longest beat, seconds (default 1.2)")
    p.add_argument("--pref", type=float, help="a comfortable beat, seconds, weakly preferred (default 0.7)")
    p.add_argument("--steady", type=float, help="how much a beat may differ from the one before: higher is "
                                                "steadier (default 6)")
    p.add_argument("--pref-weight", type=float, help="how strongly --pref pulls (default 0.6)")
    p.add_argument("--start", type=float, help="seconds; default the first onset")
    p.add_argument("--end", type=float, help="seconds; default the last onset")
    p.add_argument("--sr", type=int, default=44100)
    p.add_argument("--no-click", action="store_true", help="skip click.wav")
    p.add_argument("--no-pictures", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_follow)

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

    p = sub.add_parser("doctor", help="what is installed: ffmpeg, numpy, Pillow, and the optional pyworld and Demucs")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_doctor)

    a = ap.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
