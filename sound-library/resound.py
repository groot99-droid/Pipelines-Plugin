"""Break the author's sounds apart and rebuild new ones from the pieces, choosing sounds by catalog id.

    python -I sound-library/resound.py break <id> [<id> ...] [--ways time,bands,regions,hpss,world] [--stems]
    python -I sound-library/resound.py init <name> --id <id> [--id <id> ...]
    python -I sound-library/resound.py render <cuts.json> [--no-listen]
    python -I sound-library/resound.py match <name> --corpus <id> ... (--target <id> | --contour JSON --length S)
    python -I sound-library/resound.py sort <name> --corpus <id> ... [--by centroid]
    python -I sound-library/resound.py kit <kit.json> SLOT=PATH[:ROOT] ...

This is the catalog side of `ve resound` (the video-editor plugin), which takes only file paths. Here a sound is
named by its catalog id; its file must be on disk (`library.py fetch --id <id>`, after a --dry-run); its sha256 is
checked against the catalog before anything is cut, and every slice of a cut list carries the id and the sha256.

    break    runs listen.py on the source first and hands its onsets and envelope to the breaker, so the
             time cuts come from the same analysis listen.py reports; then every piece is listened to
    init     writes a guided cut list to fill in: the sources' files and sha256, their lengths and a pointer
             to each one's annotated break spectrogram; no slices or outputs yet
    render   checks every slice's id and sha256 against the catalog, renders, and runs listen.py on every
             output (loudness, true peak, clipping, silences, spectrogram), writing checks.json
    match    auto: rebuilds a target (another sound, or a drawn contour) from grains of the corpus
    sort     auto: breaks the corpus at its onsets and lays the pieces out in order of a feature

Originals are never written, moved or renamed. Everything goes under sound-library/rebuilt/ (git-ignored),
one folder per job, or under --out. Nothing is sent anywhere.
"""

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # `python -I` leaves the script's folder off sys.path
sys.path.insert(0, str(HERE.parent / "plugins" / "video-editor" / "src"))

import library  # noqa: E402
import listen as L  # noqa: E402

OUT = HERE / "rebuilt"


class Usage(Exception):
    pass


def slug(text):
    return library.slug(text.replace("/", "-")) or "sound"


def source(sound_id, catalog=None, files=library.FILES):
    """(path, entry) for a catalog id whose file is on disk and matches the catalog's sha256."""
    from videoeditor.core.resound import cutlist as CL

    data = catalog if catalog is not None else library.load()
    entry = library.by_id(data).get(sound_id)
    if entry is None:
        raise Usage(f"{sound_id}: not a catalog id (search with library.py search)")
    path = library.local_path(entry, files)
    if not path.is_file():
        raise Usage(f"{sound_id}: not on disk; run python sound-library/library.py fetch --id {sound_id} --dry-run, "
                    "then without --dry-run")
    sha = CL.sha256_file(path)
    if sha != entry["sha256"]:
        raise Usage(f"{sound_id}: the file on disk does not match the catalog's sha256; run library.py verify")
    return path, entry


def _listen(path, out_dir, catalog):
    """A listen report, kept to what the checks need."""
    rep = L.listen(str(path), out_dir=out_dir, catalog=catalog)
    lo = rep.get("loudness") or {}
    secs = (rep.get("file") or {}).get("duration_s") or 0
    if secs and secs < 0.4:          # ebur128 integrates over 400 ms blocks: a shorter sound has no LUFS
        lo = {**lo, "integrated_lufs": None}
    return {"report": str(Path(out_dir) / "report.json"), "spectrogram": str(Path(out_dir) / "spectrogram.png"),
            "lufs": lo.get("integrated_lufs"), "true_peak_db": lo.get("true_peak_dbfs"),
            "clipped": lo.get("clipped_samples"), "silences": lo.get("silences") or [],
            "onsets": len(rep.get("onsets") or []), "errors": rep.get("errors") or {}}


def do_break(ids, ways, stems, out_root, n_bands=4, n_regions=4, listen_pieces=True, catalog=None,
             files=library.FILES):
    from videoeditor.core.resound import breaker

    data = catalog if catalog is not None else library.load()
    results = []
    for sid in ids:
        path, entry = source(sid, data, files)
        job = Path(out_root) / "broken" / slug(sid)
        pre = L.listen(str(path), out_dir=job / "listen", catalog=data)
        analysis = {"onsets": pre.get("onsets") or [], "envelope": pre.get("envelope") or []}
        w = tuple(ways) + (("stems",) if stems and "stems" not in ways else ())
        info = breaker.break_sound(path, job, sid, ways=w, analysis=analysis, n_bands=n_bands, n_regions=n_regions)
        info["listen_source"] = str(job / "listen" / "report.json")
        if listen_pieces:
            checks = {}
            for name, piece in info["pieces"].items():
                checks[name] = _listen(piece["wav"], job / "outputs" / f"{name}.listen", data)
            info["checks"] = checks
            (job / "checks.json").write_text(json.dumps(checks, indent=1) + "\n", encoding="utf-8")
        (job / "break.json").write_text(json.dumps(info, indent=1) + "\n", encoding="utf-8")
        results.append(info)
    return results


def do_init(name, ids, out_root, catalog=None, files=library.FILES):
    import os  # noqa: F811

    data = catalog if catalog is not None else library.load()
    job = Path(out_root) / slug(name)
    cuts = job / "cuts.json"
    if cuts.exists():
        raise Usage(f"{cuts} exists; edit it, or choose another name")
    job.mkdir(parents=True, exist_ok=True)
    files_map, sources = {}, []
    for sid in ids:
        path, entry = source(sid, data, files)
        files_map[entry["sha256"]] = os.path.relpath(path, job)
        brk = Path(out_root) / "broken" / slug(sid) / "spectrogram.png"
        sources.append({"id": sid, "sha256": entry["sha256"], "seconds": entry.get("duration_s"),
                        "break_spectrogram": str(brk) if brk.exists() else None})
    cl = {"version": 1, "kind": "resound-cutlist", "sr": 44100, "seed": 1, "mode": "guided", "files": files_map,
          "sources": sources, "slices": [], "outputs": [],
          "notes": "guided: Read each source's break spectrogram, name regions by time (s) and band (Hz) as slices, "
                   "give each its ops in order, place slices in outputs, render, Read the result, adjust"}
    cuts.write_text(json.dumps(cl, indent=1) + "\n", encoding="utf-8")
    return cuts


def check_ids(cl, catalog=None, files=library.FILES):
    """Every slice's id must be a catalog id with that sha256."""
    data = catalog if catalog is not None else library.load()
    idx = library.by_id(data)
    for s in cl.get("slices", []):
        e = idx.get(s.get("id"))
        if e is None:
            raise Usage(f"slice {s.get('name')}: {s.get('id')!r} is not a catalog id")
        if e["sha256"] != s.get("sha256"):
            raise Usage(f"slice {s.get('name')}: sha256 does not match the catalog's for {s['id']}")
    return idx


def do_render(cuts, out_dir=None, listen_outputs=True, catalog=None, files=library.FILES):
    import os
    from videoeditor.core.resound import cutlist as CL

    data = catalog if catalog is not None else library.load()
    cuts = Path(cuts).resolve()
    cl = json.loads(cuts.read_text(encoding="utf-8"))
    idx = check_ids(cl, data, files)
    changed = False
    for s in cl.get("slices", []):
        if s["sha256"] not in cl.setdefault("files", {}):
            path, _ = source(s["id"], data, files)
            cl["files"][s["sha256"]] = os.path.relpath(path, cuts.parent)
            changed = True
    if changed:
        cuts.write_text(json.dumps(cl, indent=1) + "\n", encoding="utf-8")
    out_dir = Path(out_dir) if out_dir else cuts.parent
    rep = CL.render(cuts, out_dir)
    if listen_outputs:
        checks = {}
        for name, o in rep["outputs"].items():
            checks[name] = _listen(o["wav"], Path(out_dir) / "outputs" / f"{name}.listen", data)
            checks[name]["sources"] = sorted({x["id"] for x in o.get("sources", []) if x["id"] in idx})
        rep["checks"] = checks
        (Path(out_dir) / "checks.json").write_text(json.dumps(checks, indent=1) + "\n", encoding="utf-8")
    return rep


def _corpus(ids, data, files):
    return [(source(i, data, files)[0], i) for i in ids]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=OUT, help="the root folder for jobs (default sound-library/rebuilt)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("break")
    p.add_argument("ids", nargs="+")
    p.add_argument("--ways", default="time,bands,regions,hpss,world")
    p.add_argument("--stems", action="store_true")
    p.add_argument("--bands", type=int, default=4)
    p.add_argument("--regions", type=int, default=4)
    p.add_argument("--no-listen", action="store_true", help="do not run listen.py on every piece")
    p = sub.add_parser("init")
    p.add_argument("name")
    p.add_argument("--id", action="append", required=True, dest="ids")
    p = sub.add_parser("render")
    p.add_argument("cuts", type=Path)
    p.add_argument("--no-listen", action="store_true")
    p = sub.add_parser("match")
    p.add_argument("name")
    p.add_argument("--corpus", nargs="+", required=True)
    p.add_argument("--target")
    p.add_argument("--contour")
    p.add_argument("--length", type=float)
    p.add_argument("--grain-ms", type=float, default=80.0)
    p.add_argument("--hop-ms", type=float, default=40.0)
    p.add_argument("--jump-cost", type=float, default=0.6)
    p = sub.add_parser("sort")
    p.add_argument("name")
    p.add_argument("--corpus", nargs="+", required=True)
    p.add_argument("--by", default="centroid", choices=["centroid", "flatness", "level", "onset"])
    p.add_argument("--parts", default="hit,body,tail")
    p.add_argument("--descending", action="store_true")
    p = sub.add_parser("kit")
    p.add_argument("kit", type=Path)
    p.add_argument("slots", nargs="+")
    a = ap.parse_args(argv)

    from videoeditor.core.resound import auto, breaker, cutlist as CL, kit as K

    try:
        L.need_ffmpeg()
        data = library.load()
        if a.cmd == "break":
            for info in do_break(a.ids, [w for w in a.ways.split(",") if w], a.stems, a.out, a.bands, a.regions,
                                 not a.no_listen, data):
                print(breaker.render_report(info))
                print(f"  folder: {Path(info['cuts']).parent}")
        elif a.cmd == "init":
            print(do_init(a.name, a.ids, a.out, data))
        elif a.cmd == "render":
            rep = do_render(a.cuts, None, not a.no_listen, data)
            print(CL.render_report(rep))
            for n, c in rep.get("checks", {}).items():
                print(f"  listen {n}: {c['lufs']} LUFS, true peak {c['true_peak_db']} dB, clipped {c['clipped']}, "
                      f"{len(c['silences'])} silences, {c['onsets']} onsets")
        elif a.cmd in ("match", "sort"):
            corpus = _corpus(a.corpus, data, library.FILES)
            cuts = Path(a.out) / slug(a.name) / "cuts.json"
            if a.cmd == "match":
                target = source(a.target, data)[0] if a.target else None
                cl = auto.match(corpus, cuts, target=target, contour=json.loads(a.contour) if a.contour else None,
                                length=a.length, grain_ms=a.grain_ms, hop_ms=a.hop_ms, jump_cost=a.jump_cost,
                                name=slug(a.name), target_id=a.target)
            else:
                cl = auto.sort(corpus, cuts, by=a.by, parts=tuple(a.parts.split(",")), descending=a.descending,
                               name=slug(a.name))
            print(json.dumps({k: v for k, v in cl["auto"].items() if k != "order"}, indent=1))
            rep = do_render(cuts, None, True, data)
            print(CL.render_report(rep))
        elif a.cmd == "kit":
            print(json.dumps(K.write_kit(a.kit, [K.parse_slot(s) for s in a.slots]), indent=1))
    except (Usage, L.Usage, CL.ResoundError) as exc:
        print(f"resound: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
