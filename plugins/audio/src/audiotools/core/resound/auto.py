"""Auto splicing: measured features choose and order the pieces, and the result is a cut list like any other.

    match   corpus-based concatenative synthesis (Schwarz's CataRT idea, simplified): every source is cut into
            short overlapping units; each unit gets a feature vector (brightness, noisiness, level, onset
            strength, band-energy shape); a target, either another sound or a drawn contour, is measured the
            same way; a Viterbi pass picks, for every target step, the unit that matches best, preferring to
            keep playing on through a source over jumping; consecutive units of one source merge into one slice
    sort    every source is broken at its onsets into hit, body and tail pieces; the chosen pieces are put in
            order of one feature (e.g. dark to bright) and laid end to end
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np

from . import cutlist as CL
from . import dsp

FEATURES = ("centroid", "flatness", "level", "onset", "bands")
DEFAULT_WEIGHTS = {"centroid": 1.0, "flatness": 1.0, "level": 1.0, "onset": 0.5, "bands": 0.5}


def _unit_matrix(feat: dict, sr: int, grain_s: float, hop_s: float) -> tuple[np.ndarray, np.ndarray]:
    """Unit start times and their raw features: [log2 centroid, flatness, level dB, onset max, band shape x6]."""
    t = feat["t"]
    dur = t[-1] if len(t) else 0.0
    starts = np.arange(0.0, max(0.0, dur - grain_s) + 1e-9, hop_s)
    rows = []
    for s in starts:
        m = (t >= s) & (t < s + grain_s)
        if not m.any():
            m = np.argmin(np.abs(t - s)) == np.arange(len(t))
        p = 10 ** (feat["rms_db"][m] / 10)
        level = 10 * math.log10(float(np.mean(p)) + 1e-14)
        w = p / (p.sum() or 1.0)
        cent = float(np.sum(w * np.log2(np.maximum(feat["centroid_hz"][m], 20.0))))
        flat = float(np.sum(w * feat["flatness"][m]))
        onset = float(feat["onset"][m].max())
        bands = feat["bands_db"][m].mean(axis=0)
        bands = bands - bands.max()
        rows.append([cent, flat, level, onset, *bands])
    return starts, np.array(rows) if rows else np.zeros((0, 4 + feat["bands_db"].shape[1]))


def contour_features(contour: dict, length: float, hop_s: float, n_bands: int) -> tuple[np.ndarray, np.ndarray]:
    """A drawn target: breakpoint lists spread evenly over `length` seconds, e.g.
    {"centroid": [200, 4000, 300], "flatness": [0.1, 0.8], "level": [-30, -10, -40]}. Centroid moves on a log
    scale. Features not given are not matched (weight 0)."""
    n = max(1, int(length / hop_s))
    x = np.linspace(0, 1, n)
    M = np.zeros((n, 4 + n_bands))
    mask = np.zeros(4 + n_bands, bool)
    for key, col in (("centroid", 0), ("flatness", 1), ("level", 2), ("onset", 3)):
        pts = contour.get(key)
        if pts is None:
            continue
        pts = [float(v) for v in (pts if isinstance(pts, list) else [pts])]
        if key == "centroid":
            if min(pts) <= 0:
                raise CL.ResoundError("contour centroid values are Hz, above 0")
            pts = [math.log2(v) for v in pts]
        xs = np.linspace(0, 1, len(pts)) if len(pts) > 1 else np.array([0.0])
        M[:, col] = np.interp(x, xs, pts) if len(pts) > 1 else pts[0]
        mask[col] = True
    unknown = set(contour) - {"centroid", "flatness", "level", "onset"}
    if unknown:
        raise CL.ResoundError(f"contour keys are centroid, flatness, level, onset; not {sorted(unknown)}")
    if not mask.any():
        raise CL.ResoundError("a contour needs at least one of centroid, flatness, level, onset")
    return M, mask


def match(corpus: list[tuple[Path, str]], out: Path, target: Path | None = None, contour: dict | None = None,
          length: float | None = None, sr: int = 44100, grain_ms: float = 80.0, hop_ms: float = 40.0,
          weights: dict | None = None, jump_cost: float = 0.6, name: str = "match", seed: int = 1,
          target_id: str | None = None) -> dict:
    """Write a cut list that rebuilds `target` (or a contour) from units of the corpus. Returns the cut list."""
    if (target is None) == (contour is None):
        raise CL.ResoundError("give a target sound or a contour, one of them")
    if not corpus:
        raise CL.ResoundError("the corpus is empty")
    grain_s, hop_s = grain_ms / 1000, hop_ms / 1000
    if not 0.005 <= hop_s <= grain_s <= 2.0:
        raise CL.ResoundError("need 5 ms <= hop <= grain <= 2000 ms")
    w = {**DEFAULT_WEIGHTS, **(weights or {})}
    files, units, owner = {}, [], []
    for path, sid in corpus:
        path = Path(path).resolve()
        sha = CL.sha256_file(path)
        files[sha] = str(path)
        x = CL._load_audio(path, sr)
        if len(x) < dsp.N_FFT:
            continue
        starts, M = _unit_matrix(dsp.frame_features(x, sr), sr, grain_s, hop_s)
        for k, s in enumerate(starts):
            if M[k, 2] > -60:                                         # silent units are never chosen
                units.append(M[k])
                owner.append((sha, sid, float(s), k))
    if not units:
        raise CL.ResoundError("the corpus has no unit louder than -60 dBFS")
    U = np.array(units)
    nb = U.shape[1] - 4
    if target is not None:
        tx = CL._load_audio(Path(target), sr)
        _, T = _unit_matrix(dsp.frame_features(tx, sr), sr, grain_s, hop_s)
        mask = np.ones(U.shape[1], bool)
        if length:
            T = T[: max(1, int(length / hop_s))]
    else:
        if not length or length <= 0:
            raise CL.ResoundError("a contour needs --length in seconds")
        T, mask = contour_features(contour, length, hop_s, nb)
    if len(T) == 0:
        raise CL.ResoundError("the target is too short")
    mu, sd = U.mean(axis=0), U.std(axis=0) + 1e-6
    col_w = np.array([w["centroid"], w["flatness"], w["level"], w["onset"]] + [w["bands"] / max(1, nb)] * nb)
    col_w = col_w * mask
    Uz, Tz = (U - mu) / sd, (T - mu) / sd
    cost = np.sqrt(((Tz[:, None, :] - Uz[None, :, :]) ** 2 * col_w).sum(axis=2))   # (target steps, units)
    # Viterbi: staying on the next unit of the same source costs nothing; any other move costs `jump_cost`;
    # repeating the very same unit costs twice that (no stutter unless it is much the best).
    n_t, n_u = cost.shape
    succ = np.array([i + 1 < n_u and owner[i + 1][0] == owner[i][0] and owner[i + 1][3] == owner[i][3] + 1
                     for i in range(n_u)])
    D = cost[0].copy()
    back = np.zeros((n_t, n_u), int)
    for t in range(1, n_t):
        best = int(np.argmin(D))
        jump = D[best] + jump_cost
        cont = np.full(n_u, np.inf)
        cont[1:] = np.where(succ[:-1], D[:-1], np.inf)
        stay = D + 2 * jump_cost
        choose = np.minimum(np.minimum(cont, stay), jump)
        back[t] = np.where(cont <= np.minimum(stay, jump), np.arange(n_u) - 1,
                           np.where(stay <= jump, np.arange(n_u), best))
        D = choose + cost[t]
    path = [int(np.argmin(D))]
    for t in range(n_t - 1, 0, -1):
        path.append(int(back[t][path[-1]]))
    path.reverse()
    total = float(sum(cost[t, j] for t, j in enumerate(path)))
    # Merge runs of consecutive units into slices; place each at its target time with crossfades.
    xf = max(0.002, grain_s - hop_s)
    slices, place, runs = [], [], []
    for t, j in enumerate(path):
        if runs and j == runs[-1]["last"] + 1 and succ[runs[-1]["last"]]:
            runs[-1]["last"] = j
            runs[-1]["steps"].append(t)
        else:
            runs.append({"first": j, "last": j, "t0": t, "steps": [t]})
    for i, r in enumerate(runs, 1):
        sha, sid, s0, _ = owner[r["first"]]
        s1 = owner[r["last"]][2] + grain_s
        gain = 0.0
        if mask[2]:
            want = float(np.mean([T[t, 2] for t in r["steps"]]))
            have = float(np.mean([U[j, 2] for j in range(r["first"], r["last"] + 1)]))
            gain = float(np.clip(want - have, -18, 18))
        nm = f"u{i:03d}"
        slices.append({"name": nm, "id": sid, "sha256": sha, "t": [round(s0, 4), round(s1, 4)], "band": None,
                       "layer": "full", "ops": [{"op": "gain", "db": round(gain, 2)}] if abs(gain) > 0.05 else []})
        place.append({"slice": nm, "at": round(r["t0"] * hop_s, 4), "gain_db": 0.0, "fade": [round(xf, 4), round(xf, 4)]})
    picked = {}
    for r in runs:
        picked[owner[r["first"]][1]] = picked.get(owner[r["first"]][1], 0) + len(r["steps"])
    cl = {"version": 1, "kind": "resound-cutlist", "sr": sr, "seed": seed, "mode": "auto-match", "files": files,
          "slices": slices, "outputs": [{"name": name, "place": place, "peak_db": -1.0}],
          "auto": {"mode": "match", "target": target_id or (str(target) if target is not None else None),
                   "contour": contour, "length": length, "grain_ms": grain_ms, "hop_ms": hop_ms,
                   "weights": w, "jump_cost": jump_cost, "units": int(n_u), "steps": int(n_t),
                   "runs": len(runs), "mean_cost": round(total / n_t, 3), "steps_by_source": picked}}
    CL.validate(cl)
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    CL.relative_files(cl, out.parent)
    import json
    out.write_text(json.dumps(cl, indent=1) + "\n", encoding="utf-8")
    return cl


SORT_PARTS = ("hit", "body", "tail")
SORT_KEYS = {"centroid": "centroid_hz", "flatness": "flatness", "level": "rms_db", "onset": "onset_max"}


def sort(corpus: list[tuple[Path, str]], out: Path, by: str = "centroid", parts=("hit", "body", "tail"),
         descending: bool = False, gap_s: float = 0.05, sr: int = 44100, name: str = "sorted", seed: int = 1,
         limit: int = 64) -> dict:
    """Break every source at its onsets, keep the chosen parts, order them by one feature, lay them end to end."""
    if by not in SORT_KEYS:
        raise CL.ResoundError(f"sort by one of {', '.join(SORT_KEYS)}")
    parts = tuple(parts)
    bad = [p for p in parts if p not in SORT_PARTS]
    if bad or not parts:
        raise CL.ResoundError(f"parts are {', '.join(SORT_PARTS)} (a comma list), not {', '.join(bad) or 'none'}")
    files, pieces = {}, []
    for path, sid in corpus:
        path = Path(path).resolve()
        sha = CL.sha256_file(path)
        files[sha] = str(path)
        x = CL._load_audio(path, sr)
        feat = dsp.frame_features(x, sr)
        for si, s in enumerate(dsp.segment(x, sr, dsp.onsets(feat)), 1):
            for part in parts:
                a, b = s[part]
                if b - a < 0.02:
                    continue
                seg = x[int(a * sr):int(b * sr)]
                f = dsp.summarise(dsp.frame_features(seg, sr)) if len(seg) >= dsp.N_FFT else None
                if not f or f.get(SORT_KEYS[by]) is None:
                    continue
                pieces.append({"sid": sid, "sha": sha, "t": [a, b], "part": part, "seg": si, "value": f[SORT_KEYS[by]]})
    if not pieces:
        raise CL.ResoundError("no piece long enough to measure (20 ms) in the corpus")
    pieces.sort(key=lambda p: p["value"], reverse=descending)
    pieces = pieces[:limit]
    slices, place, at = [], [], 0.0
    for i, p in enumerate(pieces, 1):
        nm = f"p{i:03d}"
        slices.append({"name": nm, "id": p["sid"], "sha256": p["sha"], "t": [round(p["t"][0], 4), round(p["t"][1], 4)],
                       "band": None, "layer": "full", "ops": []})
        place.append({"slice": nm, "at": round(at, 4), "gain_db": 0.0, "fade": [0.003, 0.01]})
        at += p["t"][1] - p["t"][0] + gap_s
    cl = {"version": 1, "kind": "resound-cutlist", "sr": sr, "seed": seed, "mode": "auto-sort", "files": files,
          "slices": slices, "outputs": [{"name": name, "place": place, "peak_db": -1.0}],
          "auto": {"mode": "sort", "by": by, "descending": descending, "parts": list(parts),
                   "order": [{"slice": f"p{i:03d}", "id": p["sid"], "part": p["part"], by: p["value"]}
                             for i, p in enumerate(pieces, 1)]}}
    CL.validate(cl)
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    CL.relative_files(cl, out.parent)
    import json
    out.write_text(json.dumps(cl, indent=1) + "\n", encoding="utf-8")
    return cl
