"""`au follow`: a pulse that follows a performer: beats chosen from the take's own onsets, free to speed up and
slow down, for accompaniment written against a rubato take rather than a fixed grid.

    candidates  every onset of the take (spectral flux peaks), plus a grid every `grid_s` so a beat can fall in a held
                note or a breath
    score       a second-order dynamic program over the candidates: a beat earns its onset strength; each step is
                penalised by how much its interval differs from the step before (lam * log ratio squared) and,
                weakly, by how far it is from a comfortable `pref_s` (pref_w * log ratio squared); every interval
                stays within lo_s..hi_s
    output      beats.json {"kind": "beat-follow", "version": 1, "sr", "settings", "beats", "onsets", "bpm" (one per
                interval), "stats"}, beats.png (the onset strength, onsets and beats, and the local tempo), and
                click.wav (the take with a click on each beat, to check against)

The numbers and the picture say where the beats fall and how many land on an onset. They are not a listening test:
say what they show, never that it was heard. numpy and ffmpeg (Pillow for the picture); file paths only."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

FPS = 100.0
SETTINGS = {
    "lo_s": (0.4, (0.1, 4.0)),
    "hi_s": (1.2, (0.15, 6.0)),
    "pref_s": (0.7, (0.1, 6.0)),
    "lam": (6.0, (0.0, 100.0)),
    "pref_w": (0.6, (0.0, 100.0)),
    "grid_s": (0.05, (0.01, 0.5)),
    "onset_pct": (85.0, (50.0, 99.9)),
    "near_s": (0.05, (0.005, 0.5)),
}


class FollowError(ValueError):
    pass


def settings(**over) -> dict:
    s = {k: v[0] for k, v in SETTINGS.items()}
    for k, v in over.items():
        if v is None:
            continue
        if k not in SETTINGS:
            raise FollowError(f"unknown setting '{k}'")
        lo, hi = SETTINGS[k][1]
        if not lo <= float(v) <= hi:
            raise FollowError(f"{k} must be between {lo} and {hi}, not {v}")
        s[k] = float(v)
    if s["hi_s"] <= s["lo_s"]:
        raise FollowError("hi_s must be longer than lo_s")
    if not s["lo_s"] <= s["pref_s"] <= s["hi_s"]:
        raise FollowError("pref_s must lie between lo_s and hi_s")
    return s


def _mono(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, float)
    return x.mean(axis=1) if x.ndim == 2 else x


def onset_envelope(x: np.ndarray, sr: int) -> np.ndarray:
    """Log-spectral flux at FPS frames a second, less its own 0.3 s moving mean, scaled so its 99th percentile is 1."""
    x = _mono(x)
    hop, n = int(sr / FPS), 1024
    if x.size < n:
        raise FollowError("the take is too short to follow")
    fr = np.lib.stride_tricks.sliding_window_view(np.pad(x, (n // 2, n // 2)), n)[::hop] * np.hanning(n)
    S = np.log1p(100 * np.abs(np.fft.rfft(fr, axis=1)))
    flux = np.concatenate([[0.0], np.maximum(0, np.diff(S, axis=0)).sum(1)])
    flux = np.maximum(flux - np.convolve(flux, np.ones(30) / 30, mode="same"), 0)
    return flux / (np.percentile(flux, 99) + 1e-9)


def onsets(env: np.ndarray, pct: float = 85.0, gap: float = 0.1) -> np.ndarray:
    """Local maxima (over +-30 ms) above the pct-th percentile, at least `gap` seconds apart. Seconds."""
    thr = np.percentile(env, pct)
    out: list[int] = []
    for i in range(3, len(env) - 4):
        if env[i] > thr and env[i] == env[i - 3:i + 4].max() and (not out or (i - out[-1]) / FPS > gap):
            out.append(i)
    return np.array(out, dtype=float) / FPS


def track(env: np.ndarray, start: float, end: float, s: dict, on: np.ndarray | None = None) -> np.ndarray:
    """The best path of beats from near `start` to near `end` (seconds)."""
    lo, hi, lam, pref, pref_w = s["lo_s"], s["hi_s"], s["lam"], s["pref_s"], s["pref_w"]
    on = onsets(env, s["onset_pct"]) if on is None else on
    last = len(env) - 1
    cand = {round(float(t), 3): float(env[min(int(round(t * FPS)), last)])
            for t in on if start - 0.05 <= t <= end + 0.05}
    for t in np.arange(start, end, s["grid_s"]):
        cand.setdefault(round(float(t), 3), 0.0)
    ts = np.array(sorted(cand))
    sc = np.array([cand[t] for t in ts])
    if ts.size < 2 or ts[-1] - ts[0] < lo:
        raise FollowError("too little to follow: the stretch is shorter than one beat")
    best: dict[tuple[int, int], tuple[float, int]] = {}
    for j in range(len(ts)):
        for i in range(j - 1, -1, -1):
            d = ts[j] - ts[i]
            if d < lo:
                continue
            if d > hi:
                break
            step = sc[j] - pref_w * np.log(d / pref) ** 2
            if ts[i] - ts[0] < hi:                       # a first step may start anywhere near the beginning
                best[(i, j)] = (sc[i] + step, -1)
            for k in range(i - 1, -1, -1):
                d0 = ts[i] - ts[k]
                if d0 < lo:
                    continue
                if d0 > hi:
                    break
                prev = best.get((k, i))
                if prev is not None:
                    v = prev[0] + step - lam * np.log(d / d0) ** 2
                    if (i, j) not in best or v > best[(i, j)][0]:
                        best[(i, j)] = (v, k)
    ends = [(v[0], key) for key, v in best.items() if ts[-1] - ts[key[1]] < hi]
    if not ends:
        raise FollowError("no path of beats fits lo_s..hi_s over this take")
    _, (i, j) = max(ends)
    path = [j, i]
    while True:
        k = best[(i, j)][1]
        if k < 0:
            break
        path.append(k)
        i, j = k, i
    return ts[path[::-1]]


def stats(beats: np.ndarray, on: np.ndarray, near_s: float) -> dict:
    iv = np.diff(beats)
    bpm = 60.0 / iv
    hit = [bool(on.size) and float(np.min(np.abs(on - b))) <= near_s for b in beats]
    return {"beats": int(beats.size), "median_interval_s": round(float(np.median(iv)), 3),
            "bpm_median": round(float(np.median(bpm)), 1), "bpm_min": round(float(bpm.min()), 1),
            "bpm_max": round(float(bpm.max()), 1),
            "step_change_median": round(float(np.median(np.abs(np.diff(np.log(iv))))) if iv.size > 1 else 0.0, 3),
            "on_onset_share": round(float(np.mean(hit)), 3)}


def follow_signal(x: np.ndarray, sr: int, s: dict, start: float | None = None, end: float | None = None) -> dict:
    env = onset_envelope(x, sr)
    on = onsets(env, s["onset_pct"])
    if on.size < 2 and (start is None or end is None):
        raise FollowError("the take has fewer than two onsets; give --start and --end")
    a = float(on[0]) if start is None else float(start)
    b = float(on[-1]) if end is None else float(end)
    beats = track(env, a, b, s, on)
    return {"kind": "beat-follow", "version": 1, "sr": sr, "settings": s, "span_s": [round(a, 3), round(b, 3)],
            "beats": [round(float(t), 3) for t in beats], "onsets": [round(float(t), 3) for t in on],
            "bpm": [round(60.0 / float(d), 1) for d in np.diff(beats)],
            "stats": stats(beats, on, s["near_s"]), "_env": env}


def click_track(x: np.ndarray, sr: int, beats, level_db: float = -12.0) -> np.ndarray:
    """The take (mono) with a short 1.5 kHz click on every beat."""
    y = _mono(x).copy()
    n = int(0.03 * sr)
    t = np.arange(n) / sr
    click = np.sin(2 * np.pi * 1500 * t) * np.exp(-t / 0.006) * 10 ** (level_db / 20)
    for b in beats:
        i = int(round(b * sr))
        if 0 <= i < y.size:
            m = min(n, y.size - i)
            y[i:i + m] += click[:m]
    peak = float(np.max(np.abs(y))) if y.size else 0.0
    return y / peak * 0.89 if peak > 0.89 else y


def picture(res: dict, path: Path, title: str) -> None:
    """Top: the onset strength, onsets (ticks) and beats (lines). Bottom: the local tempo of each interval."""
    from PIL import Image, ImageDraw
    from .resound import pictures as P

    env = res["_env"]
    dur = len(env) / FPS
    w, h1, h2 = 1400, 220, 160
    W, H = w + 80, h1 + h2 + 110
    im = Image.new("RGB", (W, H), P.BG)
    d = ImageDraw.Draw(im)
    d.text((10, 6), title, fill=P.FG)
    x0, y0 = 60, 30

    def xs(t: float) -> int:
        return x0 + int(t / max(dur, 1e-9) * w)

    top = np.clip(env, 0, 3.0) / 3.0
    for px in range(w):
        a, b = int(px / w * len(env)), max(int((px + 1) / w * len(env)), int(px / w * len(env)) + 1)
        v = float(top[a:b].max())
        d.line([(x0 + px, y0 + h1), (x0 + px, y0 + h1 - int(v * h1))], fill=P.DIM)
    for t in res["onsets"]:
        d.line([(xs(t), y0 + h1), (xs(t), y0 + h1 + 8)], fill=(240, 150, 200))
    for t in res["beats"]:
        d.line([(xs(t), y0), (xs(t), y0 + h1)], fill=(120, 200, 255))
    d.text((x0, y0 + h1 + 10), "grey: onset strength   pink ticks: onsets   blue lines: beats", fill=P.DIM)
    y1 = y0 + h1 + 40
    bpm = res["bpm"]
    if bpm:
        lo, hi = min(bpm) - 5, max(bpm) + 5
        d.rectangle([x0, y1, x0 + w, y1 + h2], outline=P.DIM)
        for bt, (a, b) in zip(bpm, zip(res["beats"][:-1], res["beats"][1:])):
            yy = y1 + h2 - int((bt - lo) / (hi - lo) * h2)
            d.line([(xs(a), yy), (xs(b), yy)], fill=P.FG, width=2)
        d.text((x0 + w + 4, y1), f"{hi:.0f}", fill=P.DIM)
        d.text((x0 + w + 4, y1 + h2 - 12), f"{lo:.0f}", fill=P.DIM)
    st = res["stats"]
    d.text((x0, y1 + h2 + 8), f"local tempo (bpm): median {st['bpm_median']}, {st['bpm_min']}-{st['bpm_max']}; "
                               f"{st['beats']} beats, {round(100 * st['on_onset_share'])}% on an onset; "
                               f"{dur:.1f} s", fill=P.FG)
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def follow(take: Path, out_dir: Path, s: dict, sr: int = 44100, start: float | None = None,
           end: float | None = None, pictures: bool = True, clicks: bool = True) -> dict:
    from . import tune as T

    x = T.load_channels(Path(take), sr)
    res = follow_signal(x, sr, s, start, end)
    out_dir.mkdir(parents=True, exist_ok=True)
    env = res.pop("_env")
    files = {"json": str(out_dir / "beats.json")}
    if clicks:
        T.save_wav(click_track(x, sr, res["beats"])[:, None], sr, out_dir / "click.wav", channels=1)
        files["click"] = str(out_dir / "click.wav")
    if pictures:
        picture({**res, "_env": env}, out_dir / "beats.png", f"au follow: {Path(take).name}")
        files["picture"] = str(out_dir / "beats.png")
    (out_dir / "beats.json").write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
    res["files"] = files
    return res


def render(res: dict) -> str:
    st = res["stats"]
    lines = [f"{st['beats']} beats from {res['span_s'][0]} s to {res['span_s'][1]} s",
             f"local tempo: median {st['bpm_median']} bpm, {st['bpm_min']}-{st['bpm_max']} "
             f"(median interval {st['median_interval_s']} s; median step change {st['step_change_median']})",
             f"{round(100 * st['on_onset_share'])}% of beats within {res['settings']['near_s']} s of an onset"]
    lines += [f"wrote {v}" for v in res.get("files", {}).values()]
    return "\n".join(lines)
