"""Break a sound apart, every way at once, and keep each piece as its own WAV. The analysis decides the cuts:

    time      onsets and envelope changes (handed in from elsewhere, e.g. a listen report, or found here from
              the spectral flux) give segments, each split into hit, body and tail by its own level curve
    bands     frequency bands that each hold an equal share of the sound's energy
    regions   the loudest time x frequency blobs of the spectrogram, as rectangles
    hpss      the harmonic (tonal) and percussive (noisy, transient) layers, median-filter HPSS
    world     for pitched sound (pyworld): the pitch curve, the spectral envelope, the harmonic and the noise parts
    stems     with Demucs installed and asked for: vocals, drums, bass, other

The pieces are not cut directly: breaking writes a cut list (cuts.json) with one slice and one output per
piece, then renders it, so every piece traces back to the source's sha256 and can be re-rendered or edited.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from . import cutlist as CL
from . import dsp, pictures

WAYS = ("time", "bands", "regions", "hpss", "world", "stems")
DEFAULT_WAYS = ("time", "bands", "regions", "hpss", "world")


def _env_changes(envelope: list[dict], rise_db: float = 6.0) -> list[float]:
    """Times where a listen-style envelope (windows of {t, db}) rises by `rise_db` or more."""
    out = []
    for a, b in zip(envelope, envelope[1:]):
        if b["db"] - a["db"] >= rise_db and b["db"] > -60:
            out.append(float(b["t"]))
    return out


def _own_envelope(x: np.ndarray, sr: int, windows: int = 60) -> list[dict]:
    n = len(x)
    out = []
    for i in range(windows):
        a, b = i * n // windows, (i + 1) * n // windows
        seg = x[a:b]
        rms = float(np.sqrt(np.mean(seg ** 2))) if len(seg) else 0.0
        out.append({"t": round(a / sr, 3), "db": round(20 * np.log10(rms), 1) if rms > 0 else -90.0})
    return out


def _pitched(x: np.ndarray, sr: int) -> float:
    """The share of 10 ms frames (above -45 dBFS) with a clear pitch, by YIN (ve tune's tracker)."""
    from videoeditor.core import tune as T

    f0, _ = T.yin(x[: sr * 30], sr)
    return float((f0 > 0).mean()) if f0.size else 0.0


def plan(path: Path, source_id: str, sr: int = 44100, ways=DEFAULT_WAYS, analysis: dict | None = None,
         n_bands: int = 4, n_regions: int = 4, stems: tuple[str, ...] = ("vocals", "drums", "bass", "other"),
         seed: int = 1) -> tuple[dict, dict]:
    """The cut list that breaks one sound apart, and the analysis behind it."""
    bad = [w for w in ways if w not in WAYS]
    if bad:
        raise CL.ResoundError(f"unknown way(s) {bad}; ways are {', '.join(WAYS)}")
    path = Path(path)
    sha = CL.sha256_file(path)
    x = CL._load_audio(path, sr)
    dur = len(x) / sr
    if dur < 0.05:
        raise CL.ResoundError(f"{path} is too short to break ({dur:.3f} s)")
    feat = dsp.frame_features(x, sr)
    info = {"source": str(path), "id": source_id, "sha256": sha, "seconds": round(dur, 3), "sr": sr,
            "features": dsp.summarise(feat), "skipped": {}}
    slices = []

    def add(name, t, band=None, layer="full"):
        slices.append({"name": name, "id": source_id, "sha256": sha, "t": [round(t[0], 4), round(t[1], 4)],
                       "band": band, "layer": layer, "ops": []})

    if "time" in ways:
        given = (analysis or {}).get("onsets")
        on = [float(t) for t in given] if given is not None else dsp.onsets(feat)
        env = (analysis or {}).get("envelope") or _own_envelope(x, sr)
        changes = _env_changes(env)
        cuts = sorted({round(t, 3) for t in on + changes})
        merged = []
        for t in cuts:                                                    # one cut per 80 ms
            if not merged or t - merged[-1] >= 0.08:
                merged.append(t)
        segs = dsp.segment(x, sr, merged)
        info["time"] = {"onsets": on, "onsets_from": "given" if given is not None else "spectral flux",
                        "envelope_rises": changes, "segments": segs}
        for i, s in enumerate(segs, 1):
            for part in ("hit", "body", "tail"):
                a, b = s[part]
                if b - a >= 0.01:
                    add(f"time_s{i:02d}_{part}", (a, b))
    if "bands" in ways:
        bands = dsp.energy_bands(x, sr, n_bands)
        info["bands"] = bands
        for i, (lo, hi) in enumerate(bands, 1):
            add(f"band_{i}_{int(lo)}-{int(hi)}hz", (0, dur), [lo, hi])
    if "regions" in ways:
        regs = dsp.regions(x, sr, n_regions)
        info["regions"] = regs
        for i, rg in enumerate(regs, 1):
            add(f"region_{i}", tuple(rg["t"]), rg["band"])
    if "hpss" in ways:
        add("hpss_harmonic", (0, dur), layer="harmonic")
        add("hpss_percussive", (0, dur), layer="percussive")
    if "world" in ways:
        share = _pitched(x, sr)
        info["pitched_share"] = round(share, 3)
        try:
            from . import world
            world._pw()
            have = True
        except world.WorldMissing as exc:
            have = False
            info["skipped"]["world"] = str(exc)
        if have and share >= 0.1:
            for part in ("pitch", "envelope", "harmonic", "noise"):
                add(f"world_{part}", (0, dur), layer=f"world-{part}")
        elif have:
            info["skipped"]["world"] = f"only {share:.0%} of the sound has a clear pitch (needs 10 %)"
    if "stems" in ways:
        try:
            import demucs.api  # noqa: F401
            for st in stems:
                add(f"stem_{st}", (0, dur), layer=f"stem:{st}")
        except ImportError:
            info["skipped"]["stems"] = "stem layers need Demucs: pip install 'videoeditor[stems]'"
    if not slices:
        raise CL.ResoundError("nothing to break: every way was skipped")
    cl = {"version": 1, "kind": "resound-cutlist", "sr": sr, "seed": seed, "mode": "break",
          "files": {sha: str(path)}, "slices": slices,
          "outputs": [{"name": s["name"], "place": [{"slice": s["name"], "at": 0.0}], "peak_db": None}
                      for s in slices],
          "notes": f"break of {source_id}: one slice and one output per piece; edit and re-render, or copy "
                   "slices into a cut list of your own"}
    return cl, info


def break_sound(path: Path, out_dir: Path, source_id: str | None = None, **kw) -> dict:
    """Plan, write cuts.json, render it, and draw the annotated spectrogram the guided mode starts from."""
    path = Path(path).resolve()
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    cl, info = plan(path, source_id or path.stem, **kw)
    cuts = out_dir / "cuts.json"
    CL.relative_files(cl, out_dir)
    cuts.write_text(json.dumps(cl, indent=1) + "\n", encoding="utf-8")
    rep = CL.render(cuts, out_dir, write_slices=False, slice_pictures=False)
    x = CL._load_audio(path, cl["sr"])
    marks = []
    for s in (info.get("time") or {}).get("segments", []):
        for part in ("hit", "body", "tail"):
            if s[part][1] - s[part][0] >= 0.01:
                marks.append({"t": s[part], "band": None, "label": part[0]})
    for i, rg in enumerate(info.get("regions") or [], 1):
        marks.append({"t": rg["t"], "band": rg["band"], "label": f"R{i}"})
    for i, (lo, hi) in enumerate(info.get("bands") or [], 1):
        marks.append({"t": [0, len(x) / cl["sr"]], "band": [lo, hi], "label": f"B{i}", "edge": True})
    spec = out_dir / "spectrogram.png"
    pictures.spectrogram_png(x, cl["sr"], spec, f"{info['id']}: h/b/t = hit/body/tail, R = regions, B = bands",
                             marks)
    info.update({"cuts": str(cuts), "spectrogram": str(spec), "pieces": {
        n: {k: o[k] for k in ("wav", "seconds", "peak_db", "rms_db", "centroid_hz", "flatness") if k in o}
        for n, o in rep["outputs"].items()}})
    (out_dir / "break.json").write_text(json.dumps(info, indent=1) + "\n", encoding="utf-8")
    return info


def render_report(info: dict) -> str:
    f = info["features"]
    lines = [f"ve resound break: {info['id']} ({info['seconds']} s): centroid {f.get('centroid_hz')} Hz, "
             f"flatness {f.get('flatness')}, pitched {info.get('pitched_share', 'n/a')}"]
    if "time" in info:
        t = info["time"]
        lines.append(f"  time: {len(t['segments'])} segments from {len(t['onsets'])} onsets ({t['onsets_from']}) "
                     f"and {len(t['envelope_rises'])} envelope rises")
    if "bands" in info:
        lines.append("  bands (equal energy): " + ", ".join(f"{a:g}-{b:g} Hz" for a, b in info["bands"]))
    if "regions" in info:
        lines.append("  regions: " + "; ".join(f"{r['t'][0]:g}-{r['t'][1]:g} s x {r['band'][0]:g}-{r['band'][1]:g} Hz "
                                                f"({r['share']:.0%})" for r in info["regions"]))
    for k, v in info["skipped"].items():
        lines.append(f"  skipped {k}: {v}")
    lines.append(f"  {len(info['pieces'])} pieces in outputs/; cuts.json; spectrogram.png (annotated)")
    return "\n".join(lines)
