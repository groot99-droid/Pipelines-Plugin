"""`au mix`: stems in, a master out, and every decision written down in a mix JSON.

    stems     each with a level (dB), a pan (-1..1; a stereo stem is balanced) and a role: vocal, beat or other
    duck      the beat stems are turned down while the vocal sings (sidechain: the vocal stems are the key);
              depth in dB, threshold relative to the vocal's sung level, attack and release
    bus       the summed mix, staged to -18 LUFS, through a gentle RMS compressor (glue)
    master    a gain to the loudness target (-9 LUFS for hyperpop, -14 for streaming), then a look-ahead
              true-peak limiter to the ceiling (default -1 dBTP); if the limiter's work leaves the result
              short of the target, the gain is raised and the master redone (at most four times)
    report    integrated loudness (numpy BS.1770 and ffmpeg), true peak (4x oversampled), sample peak, clipped
              samples, L/R correlation, crest (true peak minus loudness), the gain reduction of the ducking, the
              bus compressor and the limiter, scope.png (stems, ducking and limiting over time, a goniometer) and
              spectrum.png

The pictures and numbers are measurements, not listening. Takes file paths only; numpy and ffmpeg; no network.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import subprocess
from pathlib import Path

import numpy as np

from . import mixdsp as M
from . import tune as T

KIND = "mix-spec"
ROLES = ("vocal", "beat", "other")
TARGETS = {"hyperpop": -9.0, "streaming": -14.0, "club": -8.0, "podcast": -16.0}
BUS_LUFS = -18.0


class MixSpecError(Exception):
    pass


def _num(v, where, lo=None, hi=None):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise MixSpecError(f"{where} is a number (got {v!r})")
    if lo is not None and not lo <= v <= hi:
        raise MixSpecError(f"{where} is between {lo} and {hi} (got {v})")
    return float(v)


DUCK = {"depth_db": (4.0, 0, 24), "below_vocal_db": (12.0, 0, 40), "attack_ms": (10.0, 0.5, 200),
        "release_ms": (220.0, 10, 2000), "ratio": (2.0, 1, 20)}
BUS = {"threshold_db": (-22.0, -50, 0), "ratio": (2.0, 1, 10), "attack_ms": (15.0, 0.5, 200),
       "release_ms": (180.0, 10, 2000), "knee_db": (6.0, 0, 24)}


def _fill(d, spec, where):
    d = d or {}
    if not isinstance(d, dict):
        raise MixSpecError(f"{where} is an object")
    bad = sorted(set(d) - set(spec) - {"on"})
    if bad:
        raise MixSpecError(f"{where}: unknown setting {bad[0]!r} (known: {', '.join(spec)})")
    out = {"on": d.get("on", True)}
    if not isinstance(out["on"], bool):
        raise MixSpecError(f"{where}.on is true or false")
    for k, (dflt, lo, hi) in spec.items():
        out[k] = _num(d[k], f"{where}.{k}", lo, hi) if k in d else dflt
    return out


def validate(spec: dict) -> dict:
    if not isinstance(spec, dict) or spec.get("kind", KIND) != KIND:
        raise MixSpecError("not a mix spec (kind must be 'mix-spec')")
    if spec.get("version", 1) != 1:
        raise MixSpecError(f"unsupported mix spec version {spec.get('version')!r}")
    bad = sorted(set(spec) - {"kind", "version", "sr", "stems", "duck", "bus", "target_lufs", "ceiling_db", "note"})
    if bad:
        raise MixSpecError(f"unknown mix field {bad[0]!r}")
    stems = spec.get("stems")
    if not isinstance(stems, list) or not stems:
        raise MixSpecError("a mix needs at least one stem")
    out_stems, names = [], set()
    for i, s in enumerate(stems):
        if not isinstance(s, dict):
            raise MixSpecError(f"stem {i + 1} is an object")
        extra = sorted(set(s) - {"name", "wav", "gain_db", "pan", "role", "sha256"})
        if extra:
            raise MixSpecError(f"stem {i + 1}: unknown setting {extra[0]!r}")
        name = s.get("name")
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", name) or name in names:
            raise MixSpecError(f"stem {i + 1}: name must be 1-64 letters, digits, _ . - and unique (got {name!r})")
        names.add(name)
        if not isinstance(s.get("wav"), str) or not s["wav"]:
            raise MixSpecError(f"stem {name!r} needs wav: a path")
        role = s.get("role", "other")
        if role not in ROLES:
            raise MixSpecError(f"stem {name!r}: role is {', '.join(ROLES)}")
        out_stems.append({"name": name, "wav": s["wav"], "role": role,
                          "gain_db": _num(s.get("gain_db", 0.0), f"stem {name!r} gain_db", -60, 24),
                          "pan": _num(s.get("pan", 0.0), f"stem {name!r} pan", -1, 1),
                          **({"sha256": s["sha256"]} if s.get("sha256") else {})})
    target = spec.get("target_lufs", TARGETS["streaming"])
    if isinstance(target, str):
        if target not in TARGETS:
            raise MixSpecError(f"target_lufs is a number or one of {', '.join(TARGETS)}")
        target = TARGETS[target]
    out = {"kind": KIND, "version": 1, "sr": int(spec.get("sr", 44100)), "stems": out_stems,
           "duck": _fill(spec.get("duck"), DUCK, "duck"), "bus": _fill(spec.get("bus"), BUS, "bus"),
           "target_lufs": _num(target, "target_lufs", -30, -5),
           "ceiling_db": _num(spec.get("ceiling_db", -1.0), "ceiling_db", -6, -0.1)}
    if not 22050 <= out["sr"] <= 96000:
        raise MixSpecError("sr is 22050 to 96000")
    if spec.get("note"):
        out["note"] = spec["note"]
    return out


def parse_stem(arg: str) -> dict:
    """NAME=PATH[,gain=DB][,pan=P][,role=vocal|beat|other]  e.g. vox=vocal.wav,role=vocal,gain=-1"""
    name, eq, rest = arg.partition("=")
    if not eq:
        raise MixSpecError(f"--stem is NAME=PATH[,gain=DB][,pan=P][,role=R] (got {arg!r})")
    parts = rest.split(",")
    d = {"name": name, "wav": parts[0]}
    for p in parts[1:]:
        k, _, v = p.partition("=")
        k = k.strip()
        if k in ("gain", "gain_db"):
            d["gain_db"] = float(v)
        elif k == "pan":
            d["pan"] = float(v)
        elif k == "role":
            d["role"] = v.strip()
        else:
            raise MixSpecError(f"--stem {name}: unknown option {k!r} (gain, pan, role)")
    return d


def _place(x: np.ndarray, pan: float) -> np.ndarray:
    """Mono -> equal-power pan; stereo -> balance (the far side turned down, the near side kept)."""
    if x.shape[1] == 1:
        return M.pan(x[:, 0], pan)
    l, r = x[:, 0], x[:, 1]
    return np.stack([l * min(1.0, 1.0 - pan), r * min(1.0, 1.0 + pan)], axis=1)


def _lufs_ffmpeg(path: Path) -> tuple[float | None, float | None]:
    r = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128=peak=true",
                        "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    i = re.findall(r"I:\s+(-?[\d.]+) LUFS", r.stderr)
    p = re.findall(r"Peak:\s+(-?[\d.]+|-inf)", r.stderr)
    return (float(i[-1]) if i else None), (float(p[-1]) if p and p[-1] != "-inf" else None)


def mix(spec: dict, out_dir: Path, base: Path | None = None) -> dict:
    """Mix a validated spec into out_dir: mix.wav, mix.json (the spec as run, with each stem's sha256),
    report.json, scope.png and spectrum.png. Stem paths are relative to `base` (the spec's folder)."""
    spec = validate(copy.deepcopy(spec))
    sr = spec["sr"]
    base = Path(base or Path.cwd())
    out_dir = Path(out_dir).resolve()
    stems, paths = {}, {}
    for s in spec["stems"]:
        p = Path(s["wav"])
        p = (p if p.is_absolute() else base / p).resolve()
        if not p.is_file():
            raise MixSpecError(f"stem {s['name']!r}: {p} does not exist")
        sha = hashlib.sha256(p.read_bytes()).hexdigest()
        if s.get("sha256") and s["sha256"] != sha:
            raise MixSpecError(f"stem {s['name']!r}: {p} has changed since the mix was written (sha256 differs)")
        s["sha256"] = sha
        paths[s["name"]] = p
        try:
            x = T.load_channels(p, sr)
        except T.TuneError as exc:
            raise MixSpecError(f"stem {s['name']!r}: {exc}") from None
        if x.shape[1] > 2:
            x = x[:, :2]
        stems[s["name"]] = _place(x, s["pan"]) * M.undb(s["gain_db"])
    if (out_dir / "mix.wav") in paths.values():
        raise MixSpecError("the output folder would overwrite a stem; choose another -o")
    n = max(v.shape[0] for v in stems.values())
    stems = {k: np.pad(v, ((0, n - v.shape[0]), (0, 0))) for k, v in stems.items()}
    role = {s["name"]: s["role"] for s in spec["stems"]}
    rep: dict = {"stems": {}, "duck": None, "bus": None}

    vocal = sum((stems[k] for k in stems if role[k] == "vocal"), np.zeros((n, 2)))
    beat_names = [k for k in stems if role[k] == "beat"]
    duck_gain = None
    d = spec["duck"]
    if d["on"] and beat_names and np.any(vocal):
        from .vocal import active_rms_db

        sung = active_rms_db(vocal, sr)
        thr = (sung if sung is not None else -30.0) - d["below_vocal_db"]
        key = vocal.mean(axis=1)
        g, drep = M.duck(np.ones(n), key, sr, d["depth_db"], thr, d["attack_ms"], d["release_ms"], d["ratio"])
        duck_gain = g
        for k in beat_names:
            stems[k] = stems[k] * g[:, None]
        rep["duck"] = {**drep, "threshold_db": round(thr, 2), "key": [k for k in stems if role[k] == "vocal"],
                       "ducked": beat_names}
    for k, v in stems.items():
        rep["stems"][k] = {"role": role[k], "lufs": M.loudness(v, sr), "true_peak_db": M.true_peak(v),
                           "sha256": next(s["sha256"] for s in spec["stems"] if s["name"] == k)}
    bus = sum(stems.values())
    pre = M.loudness(bus, sr)
    if pre is None:
        raise MixSpecError("the stems are silent (or shorter than 0.4 s)")
    bus = bus * M.undb(BUS_LUFS - pre)
    b = spec["bus"]
    if b["on"]:
        bus, brep = M.compress(bus, sr, b["threshold_db"], b["ratio"], b["attack_ms"], b["release_ms"],
                               knee_db=b["knee_db"], detect="rms")
        rep["bus"] = brep
    # Master: gain to the target, limit, and if the limiter ate into the loudness, push a little more.
    gain = spec["target_lufs"] - (M.loudness(bus, sr) or BUS_LUFS)
    tries = []
    for _ in range(4):
        y, lrep = M.limit(bus * M.undb(gain), sr, spec["ceiling_db"])
        got = M.loudness(y, sr)
        tries.append({"gain_db": round(gain, 2), "lufs": got, "limiter_max_gr_db": lrep["max_gr_db"]})
        if got is None or abs(got - spec["target_lufs"]) <= 0.3:
            break
        gain += spec["target_lufs"] - got
    rep["limiter"] = lrep
    rep["master_passes"] = tries
    out_dir.mkdir(parents=True, exist_ok=True)
    wav = out_dir / "mix.wav"
    T.save_wav(y, sr, wav, 2)
    disk = T.load_channels(wav, sr)
    ff_i, ff_tp = _lufs_ffmpeg(wav)
    m = M.meters(disk, sr)
    res = {"lufs": m["lufs"], "lufs_ffmpeg": ff_i, "true_peak_db": m["true_peak_db"], "true_peak_ffmpeg_db": ff_tp,
           "sample_peak_db": m["sample_peak_db"], "clipped": m["clipped"], "correlation": m["correlation"],
           "crest_db": round(m["true_peak_db"] - m["lufs"], 2) if m["lufs"] is not None and m["true_peak_db"] is not None else None,
           "seconds": m["seconds"], "target_lufs": spec["target_lufs"], "ceiling_db": spec["ceiling_db"]}
    warnings = []
    if res["lufs"] is not None and abs(res["lufs"] - spec["target_lufs"]) > 0.5:
        warnings.append(f"loudness {res['lufs']} LUFS misses the target {spec['target_lufs']} (the limiter would "
                        f"have to take more than it can without wrecking the peaks)")
    if res["true_peak_db"] is not None and res["true_peak_db"] > spec["ceiling_db"] + 0.1:
        warnings.append(f"true peak {res['true_peak_db']} dBTP is over the ceiling {spec['ceiling_db']}")
    if res["clipped"]:
        warnings.append(f"{res['clipped']} clipped samples")
    if res["correlation"] is not None and res["correlation"] < 0.2:
        warnings.append(f"L/R correlation {res['correlation']}: check it in mono")
    if lrep["max_gr_db"] > 3 and lrep["limiting_share"] > 0.3:
        warnings.append(f"the limiter works {lrep['limiting_share']:.0%} of the time (up to {lrep['max_gr_db']} dB): "
                        "the master will sound squashed; a quieter target (streaming, -14) or lower beat stems "
                        "leave the limiter alone")
    if lrep["max_gr_db"] > 8:
        warnings.append(f"the limiter takes up to {lrep['max_gr_db']} dB: transients will be flattened (the "
                        "scope shows where)")
    rep.update({"result": res, "warnings": warnings})
    files = {"mix": str(wav)}
    scope = out_dir / "scope.png"
    scope_picture(scope, stems, y, sr, duck_gain, rep)
    files["scope"] = str(scope)
    from .compose import _spectrum
    spec_png = out_dir / "spectrum.png"
    if _spectrum(wav, spec_png):
        files["spectrum"] = str(spec_png)
    used = copy.deepcopy(spec)
    for s in used["stems"]:
        s["wav"] = str(paths[s["name"]])
    (out_dir / "mix.json").write_text(json.dumps(used, indent=1) + "\n", encoding="utf-8")
    files["mix_json"] = str(out_dir / "mix.json")
    rep["files"] = files
    (out_dir / "report.json").write_text(json.dumps(rep, indent=1, default=_json) + "\n", encoding="utf-8")
    return rep


def _json(o):
    if isinstance(o, (np.floating, np.integer)):
        return o.item()
    raise TypeError(type(o))


def scope_picture(path: Path, stems: dict, master: np.ndarray, sr: int, duck_gain, rep: dict) -> None:
    """Stem waveforms (after level, pan and ducking), the ducking gain, the master with the limiter's work,
    short-term loudness, and a goniometer of the master."""
    from PIL import Image, ImageDraw

    W, LANE = 1400, 70
    names = list(stems)
    H = 40 + LANE * (len(names) + 3) + 40 + 300 + 30
    im = Image.new("RGB", (W, H), (18, 18, 22))
    d = ImageDraw.Draw(im)
    pal = [(230, 120, 90), (90, 170, 240), (140, 210, 120), (245, 200, 80), (200, 130, 240), (90, 220, 210)]
    x0, x1 = 120, W - 20
    cols = x1 - x0
    r = rep["result"]
    d.text((x0, 10), f"au mix  ·  {r['lufs']} LUFS (target {r['target_lufs']})  ·  true peak {r['true_peak_db']} dBTP  ·  "
                     f"L/R correlation {r['correlation']}  ·  {r['seconds']} s", fill=(230, 230, 230))

    def lane(i, x, label, col, scale=None):
        mid = 40 + i * LANE + LANE // 2
        m = x.mean(axis=1) if x.ndim == 2 else x
        per = max(1, m.size // cols)
        seg = m[: per * cols].reshape(cols, per) if m.size >= cols else np.pad(m, (0, cols - m.size)).reshape(cols, 1)
        mx, mn = seg.max(axis=1), seg.min(axis=1)
        s_ = scale or (LANE / 2 - 4) / max(1e-9, float(np.max(np.abs(m))))
        for c in range(cols):
            d.line([x0 + c, mid - mx[c] * s_, x0 + c, mid - mn[c] * s_], fill=col)
        d.text((8, mid - 6), label[:15], fill=(220, 220, 220))

    full = LANE / 2 - 4
    for i, k in enumerate(names):
        lane(i, stems[k], f"{k} ({rep['stems'][k]['role']})", pal[i % len(pal)], scale=full)
    i = len(names)
    mid = 40 + i * LANE + LANE // 2
    d.text((8, mid - 6), "duck gain", fill=(220, 220, 220))
    if duck_gain is not None:
        g = 20 * np.log10(np.maximum(duck_gain, 1e-6))
        per = max(1, g.size // cols)
        gs = g[: per * cols].reshape(cols, per).min(axis=1)
        depth = max(1.0, float(-gs.min()))
        for c in range(cols):
            d.point((x0 + c, mid - LANE / 2 + 4 + (-gs[c] / depth) * (LANE - 8)), fill=(240, 150, 200))
        d.text((x1 - 260, mid - LANE / 2 + 2), f"beat ducked up to {rep['duck']['max_db']} dB under the vocal",
               fill=(150, 150, 160))
    else:
        d.text((x0, mid - 6), "off (no vocal or no beat stem)", fill=(120, 120, 130))
    lane(i + 1, master, "master", (120, 220, 200), scale=full)
    d.text((x1 - 300, 40 + (i + 1) * LANE + 2), f"limiter: up to {rep['limiter']['max_gr_db']} dB, working "
           f"{rep['limiter']['limiting_share']:.0%} of the time", fill=(150, 150, 160))
    # short-term loudness (3 s windows, every 0.5 s)
    mid = 40 + (i + 2) * LANE
    d.text((8, mid + LANE // 2 - 6), "short-term", fill=(220, 220, 220))
    win, hop = int(3 * sr), int(0.5 * sr)
    pts = []
    for a in range(0, max(1, master.shape[0] - win + 1), hop):
        v = M.loudness(master[a: a + win], sr)
        if v is not None:
            pts.append((a + win / 2, v))
    lo_l, hi_l = r["target_lufs"] - 12, r["target_lufs"] + 4
    yy = lambda v: mid + LANE - 4 - (min(max(v, lo_l), hi_l) - lo_l) / (hi_l - lo_l) * (LANE - 8)
    d.line([x0, yy(r["target_lufs"]), x1, yy(r["target_lufs"])], fill=(70, 70, 85))
    for (a, v), (b, w) in zip(pts, pts[1:]):
        d.line([x0 + cols * a / master.shape[0], yy(v), x0 + cols * b / master.shape[0], yy(w)], fill=(245, 200, 80))
    d.text((x1 - 260, mid + 2), f"line: the target {r['target_lufs']} LUFS", fill=(150, 150, 160))
    gy, GON = 40 + LANE * (len(names) + 3) + 30, 300
    gx = x0
    d.rectangle([gx, gy, gx + GON, gy + GON], outline=(60, 60, 70))
    d.line([gx + GON / 2, gy, gx + GON / 2, gy + GON], fill=(45, 45, 55))
    d.line([gx, gy + GON / 2, gx + GON, gy + GON / 2], fill=(45, 45, 55))
    step = max(1, master.shape[0] // 40000)
    l, rr = master[::step, 0], master[::step, 1]
    m_, s_ = (l + rr) / math.sqrt(2), (l - rr) / math.sqrt(2)
    sc = (GON / 2 - 6) / max(1e-9, float(np.max(np.abs(np.concatenate([m_, s_])))))
    for a, b in zip(s_, m_):
        d.point((gx + GON / 2 + a * sc, gy + GON / 2 - b * sc), fill=(120, 220, 200))
    tx = gx + GON + 20
    lines = ["goniometer (master): up = mono / centre, sideways = width, a horizontal line = out of phase",
             f"L/R correlation {r['correlation']}  (1 = mono, 0 = wide, < 0 = phase trouble)",
             f"loudness {r['lufs']} LUFS (ffmpeg {r['lufs_ffmpeg']}), true peak {r['true_peak_db']} dBTP "
             f"(ffmpeg {r['true_peak_ffmpeg_db']}), crest {r['crest_db']} dB, clipped {r['clipped']}"]
    if rep.get("bus"):
        lines.append(f"bus compressor: up to {rep['bus']['max_gr_db']} dB, mean {rep['bus']['mean_gr_db']} dB")
    for w in rep["warnings"]:
        lines.append("warning: " + w)
    for j, t in enumerate(lines):
        d.text((tx, gy + 10 + j * 18), t, fill=(200, 200, 200))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def render_report(rep: dict) -> str:
    r = rep["result"]
    L = [f"au mix -> {rep['files']['mix']}"]
    for k, s in rep["stems"].items():
        L.append(f"  {k:<12} {s['role']:<6} {s['lufs']} LUFS, true peak {s['true_peak_db']} dBTP")
    if rep["duck"]:
        dk = rep["duck"]
        L.append(f"  duck: {', '.join(dk['ducked'])} under {', '.join(dk['key'])}: up to {dk['max_db']} dB "
                 f"(mean {dk['mean_db']} dB while ducking, {dk['ducking_share']:.0%} of the time)")
    if rep["bus"]:
        L.append(f"  bus compressor: up to {rep['bus']['max_gr_db']} dB, mean {rep['bus']['mean_gr_db']} dB")
    L.append(f"  limiter: up to {rep['limiter']['max_gr_db']} dB, {rep['limiter']['limiting_share']:.0%} of the time "
             f"({len(rep['master_passes'])} pass(es))")
    L.append(f"  result: {r['lufs']} LUFS (ffmpeg {r['lufs_ffmpeg']}; target {r['target_lufs']}), true peak "
             f"{r['true_peak_db']} dBTP (ffmpeg {r['true_peak_ffmpeg_db']}; ceiling {r['ceiling_db']}), "
             f"clipped {r['clipped']}, L/R correlation {r['correlation']}, crest {r['crest_db']} dB")
    for w in rep["warnings"]:
        L.append(f"  warning: {w}")
    L.append("  Read scope.png and spectrum.png; these are measurements, not a listening test.")
    return "\n".join(L)
