"""`au repair`: restoration for recorded sound (voice first), written down as a repair chain JSON.

    chain     {"kind": "repair-chain", "version": 1, "preset", "sr", "stages": [eleven stages, in the order below,
               each {"stage": name, "on": bool, ...settings}], "output": {"peak_db", "lufs"}}. Every setting has
              a default; an unknown one is refused.
    stages    1 align       timing and phase: the delay and polarity between channels (GCC-PHAT), corrected to a
                            fraction of a sample; `au repair align` does the same across separate files
              2 declip      clipping: flat-topped runs rebuilt by least-squares AR interpolation, kept at least as
                            high as the clip level; soft distortion is measured and reported, not undone
              3 declick     mouth clicks and short damaged transients: spikes in the AR prediction error, rebuilt
                            by the same interpolation
              4 lowend      wind and pops: a high-pass, then a dynamic cut below pop_hz in the frames where the low
                            band jumps above its own running level (short: a pop; long: wind)
              5 denoise     noise and bleed: a noise profile from the quietest frames (or a named stretch) removed
                            with a decision-directed Wiener gain; bleed from a reference file (the backing that
                            leaked into the mic) removed by its fitted per-band level
              6 dereverb    room and echo: late reverberation suppressed from an RT60 (measured or given), and a
                            discrete echo (slapback) found by autocorrelation and cancelled by an inverse comb
              7 resonance   harshness and resonance: bands of the harmonic envelope that stand above their
                            octave-wide neighbourhood, turned down while they ring
              8 nasal       nasal high notes: the harmonic envelope of the voice's highest notes (from split_midi,
                            by default the 95th percentile of its pitch) minus that of its own lower notes, cut in
                            lo_hz-hi_hz where it stands over_db above, only while the voice is high and by how high;
                            a chain written with the ten earlier stages loads with this one off
              9 deess       sibilance: split-band de-essing at 5-9 kHz (the same processor as `au vocal`)
             10 breath      breaths and silences: unvoiced, noise-like low-level stretches between phrases turned
                            down by breath_db; the room tone between phrases turned down by silence_db; long gaps
                            optionally shortened (which changes timing, so it is off by default)
             11 level       volume leveling: a phrase-aware rider that moves each stretch toward the median level,
                            within max_boost_db / max_cut_db, never lifting the gaps
    checks    for every stage its own measure before and after (noise floor, RT60, clicks, pops, resonance,
              sibilance, clipped runs, nasal excess, breaths, level spread, channel delay), loudness and true peak, and a
              before-and-after spectrogram; `diagnose` runs every measure on a file and says which stages to turn
              on; `--solo` also runs each stage alone on the input and writes what it removed.

The numbers and pictures say what changed. They are not a listening test: say what they show, never that it was
heard. Needs numpy and ffmpeg only. Takes file paths only; touches no network.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
from pathlib import Path

import numpy as np

from . import mixdsp as M
from . import tune as T

KIND = "repair-chain"
SIB = (5000.0, 9000.0)
MAX_SECONDS = 1200.0
HOP_S = 0.01


class RepairError(Exception):
    pass


NUM, INT, BOOL, STR, ANY = "number", "integer", "true/false", "text", "number or text"

STAGES: dict[str, dict] = {
    "align": {"max_ms": (NUM, 10.0, (0.1, 1000)), "polarity": (BOOL, True, None)},
    "declip": {"clip_level": (ANY, "auto", None), "min_run": (INT, 3, (2, 64)), "order": (INT, 32, (8, 400)),
               "max_run": (INT, 400, (4, 4000))},
    "declick": {"sensitivity": (NUM, 0.5, (0, 1)), "max_ms": (NUM, 4.0, (0.2, 20)), "order": (INT, 160, (8, 400))},
    "lowend": {"highpass_hz": (NUM, 70.0, (0, 300)), "pop_hz": (NUM, 180.0, (60, 500)),
               "threshold_db": (NUM, 10.0, (3, 40)), "max_cut_db": (NUM, 18.0, (0, 60))},
    "denoise": {"reduce_db": (NUM, 12.0, (0, 40)), "amount": (NUM, 1.0, (0.2, 3)),
                "profile": (ANY, "auto", None), "bleed_from": (ANY, None, None), "bleed_db": (NUM, 18.0, (0, 40))},
    "dereverb": {"rt60_s": (ANY, "auto", None), "amount": (NUM, 0.7, (0, 1.5)), "reduce_db": (NUM, 10.0, (0, 30)),
                 "echo": (BOOL, True, None), "echo_threshold": (NUM, 0.25, (0.05, 0.95))},
    "resonance": {"lo_hz": (NUM, 1500.0, (100, 12000)), "hi_hz": (NUM, 5500.0, (500, 20000)),
                  "threshold_db": (NUM, 6.0, (0, 24)), "depth": (NUM, 0.5, (0, 1)), "max_cut_db": (NUM, 6.0, (0, 30)),
                  "release_ms": (NUM, 60.0, (5, 1000)), "bells": ("list", [], None)},
    "nasal": {"split_midi": (ANY, "auto", None), "ramp_st": (NUM, 2.5, (0.5, 12)), "lo_hz": (NUM, 1150.0, (300, 8000)),
              "hi_hz": (NUM, 3400.0, (600, 12000)), "over_db": (NUM, 2.5, (0, 12)), "amount": (NUM, 0.6, (0, 1)),
              "max_cut_db": (NUM, 7.0, (0, 24)), "attack_ms": (NUM, 20.0, (1, 500)),
              "release_ms": (NUM, 120.0, (5, 2000))},
    "deess": {"lo_hz": (NUM, SIB[0], (3000, 9000)), "hi_hz": (NUM, SIB[1], (5000, 14000)),
              "threshold_db": (NUM, -14.0, (-40, 0)), "ratio": (NUM, 4.0, (1, 20)), "max_cut_db": (NUM, 8.0, (0, 30))},
    "breath": {"breath_db": (NUM, -9.0, (-80, 0)), "silence_db": (NUM, -6.0, (-80, 0)),
               "min_breath_ms": (NUM, 120.0, (30, 1000)), "max_breath_ms": (NUM, 900.0, (100, 3000)),
               "shorten_over_s": (ANY, None, None)},
    "level": {"amount": (NUM, 0.7, (0, 1)), "max_boost_db": (NUM, 6.0, (0, 24)), "max_cut_db": (NUM, 6.0, (0, 24)),
              "window_ms": (NUM, 400.0, (50, 3000))},
}
ORDER = list(STAGES)
BELL = {"hz": (NUM, 3000.0, (100, 20000)), "db": (NUM, -3.0, (-24, 0)), "q": (NUM, 4.0, (0.5, 30))}
WHAT = {"align": "timing & phase alignment", "declip": "clipping & distortion repair",
        "declick": "mouth clicks & transient repair", "lowend": "low-end wind & pop removal",
        "denoise": "noise & bleed removal", "dereverb": "room & echo removal",
        "resonance": "harshness & resonance taming", "nasal": "nasal high-note taming", "deess": "sibilance control",
        "breath": "breath & silence management", "level": "volume leveling"}
OUTPUT = {"peak_db": (NUM, -1.0, (-12, 0)), "lufs": (ANY, -16.0, None)}

PRESETS = {
    "gentle": {"about": "every stage at a light setting: small cuts, nothing removed outright, timing kept",
               "stages": {}},
    "voice": {"about": "a spoken or sung voice: firmer noise and room reduction, breaths down 12 dB, firmer leveling",
              "stages": {"denoise": {"reduce_db": 15}, "dereverb": {"amount": 0.9, "reduce_db": 12},
                         "breath": {"breath_db": -12, "silence_db": -10}, "level": {"amount": 0.85},
                         "nasal": {"amount": 0.8}}},
    "restore": {"about": "a damaged recording: every repair at full strength (check the pictures for side effects)",
                "stages": {"declick": {"sensitivity": 0.75}, "denoise": {"reduce_db": 20, "amount": 1.4},
                           "dereverb": {"amount": 1.1, "reduce_db": 15}, "resonance": {"depth": 0.8},
                           "nasal": {"amount": 1.0},
                           "lowend": {"highpass_hz": 80, "threshold_db": 8}}},
}


# ── the chain ────────────────────────────────────────────────────────────────

def _check(v, spec, where: str):
    typ, _d, rule = spec
    if typ == NUM:
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise RepairError(f"{where} is a number (got {v!r})")
        if rule and not rule[0] <= v <= rule[1]:
            raise RepairError(f"{where} is between {rule[0]} and {rule[1]} (got {v})")
        return float(v)
    if typ == INT:
        if isinstance(v, bool) or not isinstance(v, int):
            raise RepairError(f"{where} is a whole number (got {v!r})")
        if rule and not rule[0] <= v <= rule[1]:
            raise RepairError(f"{where} is between {rule[0]} and {rule[1]} (got {v})")
        return v
    if typ == BOOL:
        if not isinstance(v, bool):
            raise RepairError(f"{where} is true or false (got {v!r})")
        return v
    return v


def _fill(obj: dict, specs: dict, where: str) -> dict:
    unknown = sorted(set(obj) - set(specs))
    if unknown:
        raise RepairError(f"{where}: unknown setting {unknown[0]!r} (known: {', '.join(specs)})")
    return {k: (_check(obj[k], s, f"{where}.{k}") if k in obj else copy.deepcopy(s[1])) for k, s in specs.items()}


def _num_or(v, word: str, rng: tuple, where: str):
    if v == word:
        return v
    return _check(v, (NUM, None, rng), where)


def validate(chain: dict) -> dict:
    if not isinstance(chain, dict) or chain.get("kind", KIND) != KIND:
        raise RepairError("not a repair chain (kind must be 'repair-chain')")
    if chain.get("version", 1) != 1:
        raise RepairError(f"unsupported chain version {chain.get('version')!r}")
    extra = sorted(set(chain) - {"kind", "version", "preset", "about", "sr", "stages", "output", "note", "diagnosis"})
    if extra:
        raise RepairError(f"unknown chain field {extra[0]!r}")
    out = {"kind": KIND, "version": 1, "preset": chain.get("preset"), "about": chain.get("about"),
           "sr": int(chain.get("sr", 44100))}
    if not 16000 <= out["sr"] <= 96000:
        raise RepairError("sr is 16000 to 96000")
    stages = chain.get("stages")
    names = [s.get("stage") if isinstance(s, dict) else s for s in stages] if isinstance(stages, list) else None
    if names == [n for n in ORDER if n != "nasal"]:          # a chain written before the nasal stage existed
        stages = list(stages)
        stages.insert(ORDER.index("nasal"), {"stage": "nasal", "on": False})
        names = ORDER
    if names != ORDER:
        raise RepairError(f"stages are the {len(ORDER)}, in this order: " + ", ".join(ORDER))
    out["stages"] = []
    for s in stages:
        name = s["stage"]
        on = s.get("on", True)
        if not isinstance(on, bool):
            raise RepairError(f"{name}.on is true or false")
        st = {"stage": name, "on": on, **_fill({k: v for k, v in s.items() if k not in ("stage", "on")},
                                              STAGES[name], name)}
        if name == "declip":
            st["clip_level"] = _num_or(st["clip_level"], "auto", (0.05, 1.0), "declip.clip_level")
        if name == "denoise":
            p = st["profile"]
            if p != "auto" and not (isinstance(p, list) and len(p) == 2 and
                                    all(isinstance(t, (int, float)) and not isinstance(t, bool) for t in p) and
                                    0 <= p[0] < p[1]):
                raise RepairError("denoise.profile is 'auto' or [start_s, end_s] of a stretch with only noise")
            if st["bleed_from"] is not None and not isinstance(st["bleed_from"], str):
                raise RepairError("denoise.bleed_from is null or the path of the sound that bled into the mic")
        if name == "dereverb":
            st["rt60_s"] = _num_or(st["rt60_s"], "auto", (0.05, 5.0), "dereverb.rt60_s")
        if name == "resonance":
            if st["hi_hz"] <= st["lo_hz"]:
                raise RepairError("resonance.hi_hz is above lo_hz")
            if not isinstance(st["bells"], list):
                raise RepairError("resonance.bells is a list of {hz, db, q}")
            st["bells"] = [_fill(b if isinstance(b, dict) else {"?": b}, BELL, f"resonance.bells[{i}]")
                           for i, b in enumerate(st["bells"])]
        if name == "nasal":
            if st["hi_hz"] <= st["lo_hz"]:
                raise RepairError("nasal.hi_hz is above lo_hz")
            st["split_midi"] = _num_or(st["split_midi"], "auto", (30, 100), "nasal.split_midi")
        if name == "deess" and st["hi_hz"] <= st["lo_hz"]:
            raise RepairError("deess.hi_hz is above lo_hz")
        if name == "breath":
            if st["max_breath_ms"] <= st["min_breath_ms"]:
                raise RepairError("breath.max_breath_ms is above min_breath_ms")
            if st["shorten_over_s"] is not None:
                st["shorten_over_s"] = _check(st["shorten_over_s"], (NUM, None, (0.2, 30)), "breath.shorten_over_s")
        out["stages"].append(st)
    o = _fill(chain.get("output") or {}, OUTPUT, "output")
    if o["lufs"] is not None:
        o["lufs"] = _check(o["lufs"], (NUM, None, (-40, -5)), "output.lufs")
    out["output"] = o
    for k in ("note", "diagnosis"):
        if chain.get(k) is not None:
            out[k] = chain[k]
    return out


def preset_chain(name: str = "gentle", sr: int = 44100, only: list[str] | None = None) -> dict:
    if name not in PRESETS:
        raise RepairError(f"unknown preset {name!r}: {', '.join(PRESETS)}")
    p = PRESETS[name]
    stages = []
    for st in ORDER:
        over = copy.deepcopy(p["stages"].get(st, {}))
        on = over.pop("on", True) if only is None else st in only
        stages.append({"stage": st, "on": on, **_fill(over, STAGES[st], st)})
    return validate({"kind": KIND, "version": 1, "preset": name, "about": p["about"], "sr": sr, "stages": stages,
                     "output": {"peak_db": -1.0, "lufs": -16.0}})


def load_chain(path: Path) -> dict:
    try:
        return validate(json.loads(Path(path).read_text(encoding="utf-8")))
    except json.JSONDecodeError as exc:
        raise RepairError(f"{path} is not valid JSON: {exc}") from None


# ── shared tools ─────────────────────────────────────────────────────────────

N_FFT, HOP = 2048, 512


def _win(n: int) -> np.ndarray:
    return np.hanning(n + 1)[:-1]


def stft(x: np.ndarray) -> np.ndarray:
    from .resound import dsp
    return dsp.stft(x, N_FFT, HOP)


def istft(X: np.ndarray, n: int) -> np.ndarray:
    from .resound import dsp
    return dsp.istft(X, n, N_FFT, HOP)


def freqs(sr: int) -> np.ndarray:
    return np.fft.rfftfreq(N_FFT, 1.0 / sr)


def _chans(x: np.ndarray) -> np.ndarray:
    return x[:, None] if x.ndim == 1 else x


def _mono(x: np.ndarray) -> np.ndarray:
    return x.mean(axis=1) if x.ndim == 2 else x


def _like(y: np.ndarray, x: np.ndarray) -> np.ndarray:
    return y[:, 0] if x.ndim == 1 else y


def apply_mask(x: np.ndarray, G: np.ndarray) -> np.ndarray:
    """Multiply every channel's STFT by the same (frames, bins) gain: the channels stay linked."""
    c = _chans(x)
    return _like(np.stack([istft(stft(c[:, i]) * G, c.shape[0]) for i in range(c.shape[1])], axis=1), x)


def _smooth_time(g_db: np.ndarray, attack_frames: float, release_frames: float) -> np.ndarray:
    """A one-pole follower along axis 0 on cut amounts (>= 0): rises with attack, falls with release."""
    aa = math.exp(-1.0 / max(attack_frames, 1e-3))
    ar = math.exp(-1.0 / max(release_frames, 1e-3))
    out = np.empty_like(g_db)
    acc = np.zeros(g_db.shape[1:]) if g_db.ndim > 1 else 0.0
    for i in range(g_db.shape[0]):
        v = g_db[i]
        coef = np.where(v > acc, aa, ar)
        acc = coef * acc + (1 - coef) * v
        out[i] = acc
    return out


def smooth_oct(P: np.ndarray, f: np.ndarray, width_oct: float) -> np.ndarray:
    """Average each bin over [f / 2^(w/2), f * 2^(w/2)] along the last axis: a log-frequency smoother."""
    lo = np.searchsorted(f, f / 2 ** (width_oct / 2), side="left")
    hi = np.searchsorted(f, f * 2 ** (width_oct / 2), side="right")
    hi = np.maximum(hi, lo + 1)
    cs = np.concatenate([np.zeros(P.shape[:-1] + (1,)), np.cumsum(P, axis=-1)], axis=-1)
    return (cs[..., hi] - cs[..., lo]) / (hi - lo)


def frame_levels(x: np.ndarray, sr: int, hop_s: float = HOP_S) -> np.ndarray:
    """dBFS RMS per hop_s frame of the mono mix."""
    m = _mono(np.asarray(x, float))
    hop = max(1, int(round(hop_s * sr)))
    k = m.size // hop
    if k == 0:
        return np.zeros(0)
    return 10 * np.log10(np.maximum((m[: k * hop].reshape(k, hop) ** 2).mean(axis=1), 1e-14))


def noise_floor_db(lv: np.ndarray) -> float | None:
    return round(float(np.percentile(lv, 10)), 2) if lv.size else None


def active_db(lv: np.ndarray, below: float = 30.0) -> float | None:
    if lv.size == 0:
        return None
    keep = lv > lv.max() - below
    return round(10 * math.log10(float(np.mean(10 ** (lv[keep] / 10)))), 2)


def runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """[start, end) of each run of True."""
    m = np.concatenate([[False], np.asarray(mask, bool), [False]])
    d = np.diff(m.astype(np.int8))
    return list(zip(np.flatnonzero(d == 1).tolist(), np.flatnonzero(d == -1).tolist()))


def levinson(r: np.ndarray, order: int) -> np.ndarray:
    """AR coefficients a (x[n] ~ sum_k a[k] x[n-1-k]) from an autocorrelation r[0..order]."""
    a = np.zeros(order)
    e = float(r[0]) * (1 + 1e-9) + 1e-18
    for i in range(order):
        acc = float(r[i + 1]) - float(np.dot(a[:i], r[i:0:-1]))
        k = acc / e
        a_new = a.copy()
        a_new[i] = k
        a_new[:i] = a[:i] - k * a[:i][::-1]
        a = a_new
        e *= (1 - k * k)
        if e <= 0:
            break
    return a


def ar_fit(x: np.ndarray, order: int) -> np.ndarray:
    x = np.asarray(x, float)
    w = x * np.hanning(x.size)
    n = 1 << (2 * w.size - 1).bit_length()
    F = np.fft.rfft(w, n)
    r = np.fft.irfft(np.abs(F) ** 2, n)[: order + 1]
    return levinson(r, order)


def ar_cov(x: np.ndarray, known: np.ndarray, order: int) -> np.ndarray:
    """AR coefficients by least squares over every row whose sample and its `order` predecessors are all known
    (the covariance method: unbiased on the short stretches around a gap, where a windowed autocorrelation is
    not). Falls back to the autocorrelation fit when too few rows are known."""
    x = np.asarray(x, float)
    bad = np.convolve((~known).astype(float), np.ones(order + 1))[: x.size] > 0
    rows = np.flatnonzero(~bad[order:]) + order
    if rows.size < 2 * order:
        return ar_fit(x[known], order)
    A = x[rows[:, None] - 1 - np.arange(order)[None, :]]
    lam = 1e-6 * float(np.mean(A ** 2) + 1e-20) * rows.size
    a = np.linalg.solve(A.T @ A + lam * np.eye(order), A.T @ x[rows])
    return a


def interpolate(x: np.ndarray, missing: np.ndarray, order: int) -> np.ndarray:
    """Least-squares AR interpolation (Janssen et al. 1986): the samples flagged `missing` (inside x, with known
    samples around them) chosen to minimise the AR prediction error over the whole stretch. Only the prediction
    errors that touch a missing sample depend on the unknowns, so only those rows are solved. The order has to
    reach past a pitch period for a held note to carry across the gap."""
    known = ~missing
    p = min(order, max(2, int(known.sum()) // 3))
    a = ar_cov(x, known, p)
    c = np.concatenate([[1.0], -a])                    # e[n] = sum_j c[j] x[n-j]
    n = x.size
    miss = np.flatnonzero(missing)
    lo, hi = max(p, int(miss[0])), min(n, int(miss[-1]) + p + 1)
    rows = np.arange(lo, hi)
    xk = np.where(missing, 0.0, x)
    ek = np.convolve(xk, c)[:n][rows]                  # the error from the known samples alone
    lag = rows[:, None] - miss[None, :]
    Am = np.where((lag >= 0) & (lag <= p), c[np.clip(lag, 0, p)], 0.0)
    sol, *_ = np.linalg.lstsq(Am, -ek, rcond=None)
    y = x.copy()
    y[miss] = sol
    return y


def _period(x: np.ndarray, lo: int = 40, hi: int = 900) -> int | None:
    """The strongest repeat in samples (a pitch period), or None when nothing repeats clearly."""
    if x.size < 2 * hi or not np.any(x):
        return None
    x = x - x.mean()
    n = 1 << (2 * x.size - 1).bit_length()
    r = np.fft.irfft(np.abs(np.fft.rfft(x, n)) ** 2, n)[: hi + 1]
    r = r / (r[0] + 1e-20) / (1 - np.arange(hi + 1) / x.size)
    k = lo + int(np.argmax(r[lo:hi + 1]))
    return k if r[k] > 0.5 else None


def _fix_runs(x: np.ndarray, bad: list[tuple[int, int]], order: int, ctx_mult: int = 6,
              quieter: bool = False, follow_pitch: bool = True) -> tuple[np.ndarray, int]:
    """Rebuild each run from its surroundings, with a predictor at least `order` long and longer than the pitch
    period just before the run (so a held note carries across). With `quieter` (clicks: something was added on top), a rebuild
    louder than what it replaces is not kept. Returns the result and how many runs were rebuilt."""
    y = x.copy()
    done = 0
    for a, b in bad:
        p = _period(x[max(0, a - 2048):a]) if follow_pitch else None
        order_here = max(order, min(int(1.3 * p), 600)) if p else order
        L = (b - a) + ctx_mult * order_here
        s, e = max(0, a - L), min(y.size, b + L)
        seg = y[s:e]
        miss = np.zeros(seg.size, bool)
        miss[a - s:b - s] = True
        if miss.all() or (~miss).sum() < 2 * order // 3 + 4:
            continue
        z = interpolate(seg, miss, order_here)
        if quieter and float(np.sum(z[miss] ** 2)) > float(np.sum(seg[miss] ** 2)):
            continue
        y[s:e] = z
        done += 1
    return y, done


# ── 1 align: timing and phase ────────────────────────────────────────────────

def _fade(x: np.ndarray, k: int) -> np.ndarray:
    k = min(k, x.size // 2)
    if k < 2:
        return x
    w = np.ones(x.size)
    ramp = 0.5 - 0.5 * np.cos(np.pi * np.arange(k) / k)
    w[:k], w[-k:] = ramp, ramp[::-1]
    return x * w


def gcc_phat(ref: np.ndarray, sig: np.ndarray, sr: int, max_s: float) -> tuple[float, float, float]:
    """The delay of `sig` against `ref` in samples (fractional; positive = sig is late), the polarity (+1/-1) and
    the peak's height (0..1, how clearly the two share a signal)."""
    n = 1 << (ref.size + sig.size).bit_length()
    R = np.fft.rfft(_fade(ref, int(0.02 * sr)), n)   # an abrupt end shared by both files would be a false peak at 0
    S = np.fft.rfft(_fade(sig, int(0.02 * sr)), n)
    cross = S * np.conj(R)
    mag = np.abs(cross)
    # PHAT whitening, but bins far below the typical cross power (where neither file has anything, only
    # rounding noise) are not lifted to full weight
    cc = np.fft.irfft(cross / np.maximum(mag, 1e-3 * float(np.median(mag[mag > 0])) if np.any(mag > 0) else 1e-12), n)
    m = max(1, int(max_s * sr))
    cc = np.concatenate([cc[-m:], cc[: m + 1]])
    k = int(np.argmax(np.abs(cc)))
    pol = 1.0 if cc[k] >= 0 else -1.0
    frac = 0.0
    if 0 < k < cc.size - 1:
        y0, y1, y2 = np.abs(cc[k - 1]), np.abs(cc[k]), np.abs(cc[k + 1])
        den = y0 - 2 * y1 + y2
        frac = 0.5 * (y0 - y2) / den if den != 0 else 0.0
    return k - m + frac, pol, float(np.abs(cc[k]))


def shift(x: np.ndarray, samples: float) -> np.ndarray:
    """Delay x by a (fractional) number of samples; negative moves it earlier. Zero-padded, same length."""
    n = x.size
    nfft = 1 << (n + int(abs(samples)) + 64).bit_length()
    f = np.fft.rfftfreq(nfft)
    return np.fft.irfft(np.fft.rfft(x, nfft) * np.exp(-2j * np.pi * f * samples), nfft)[:n]


def measure_align(x: np.ndarray, sr: int, max_ms: float = 10.0) -> dict:
    if x.ndim == 1 or x.shape[1] < 2:
        return {"channels": 1, "delay_ms": None, "polarity": None, "correlation": None}
    seg = slice(0, min(x.shape[0], 60 * sr))
    d, pol, h = gcc_phat(x[seg, 0], x[seg, 1], sr, max_ms / 1000)
    before = M.correlation(x[seg, :2])
    moved = M.correlation(np.stack([x[seg, 0], pol * shift(x[seg, 1], -d)], axis=1))
    return {"channels": int(x.shape[1]), "delay_ms": round(d / sr * 1000, 3), "polarity": int(pol),
            "match": round(h, 3), "correlation": before, "correlation_if_aligned": moved}


def st_align(x, s, sr, ctx):
    if x.ndim == 1 or x.shape[1] < 2:
        return x, {"skipped": "one channel: nothing to align (use au repair align for separate files)"}
    y = x.copy()
    rows = []
    seg = slice(0, min(x.shape[0], 60 * sr))
    for c in range(1, x.shape[1]):
        d, pol, h = gcc_phat(x[seg, 0], x[seg, c], sr, s["max_ms"] / 1000)
        flip = s["polarity"] and pol < 0
        cand = shift(x[:, c], -d) * (-1.0 if flip else 1.0)
        before = M.correlation(np.stack([x[seg, 0], x[seg, c]], axis=1))
        after = M.correlation(np.stack([x[seg, 0], cand[seg]], axis=1))
        # two mics a few centimetres apart are rightly a fraction of a millisecond apart; a move is kept only when
        # it makes the channels agree better (otherwise it is the room, not a fault)
        keep = after > before + 0.005
        if keep:
            y[:, c] = cand
        rows.append({"channel": c, "moved_ms": round(-d / sr * 1000, 3) if keep else 0.0,
                     "found_ms": round(d / sr * 1000, 3), "polarity_flipped": bool(flip and keep),
                     "match": round(h, 3), "correlation_before": before, "correlation_after": after if keep else before,
                     **({} if keep else {"kept_as_is": "moving it would not make the channels agree better"})})
    return y, {"channels": rows}


def align_files(paths: list[Path], out_dir: Path, sr: int = 44100, max_ms: float = 500.0,
                polarity: bool = True) -> dict:
    """Align every file to the first: move each by its GCC-PHAT delay (and flip it if inverted), trim or pad to
    the first file's length, write <name>.aligned.wav into out_dir, and report the moves."""
    if len(paths) < 2:
        raise RepairError("give two or more files: the first is the reference")
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    ref = _load(paths[0], sr)
    rm = _mono(ref)
    rows = [{"file": str(paths[0]), "reference": True}]
    T.save_wav(np.clip(ref, -1, 1), sr, out_dir / f"{Path(paths[0]).stem}.aligned.wav", ref.shape[1])
    for p in paths[1:]:
        x = _load(p, sr)
        xm = _mono(x)
        n = min(rm.size, xm.size, 120 * sr)
        d, pol, h = gcc_phat(rm[:n], xm[:n], sr, max_ms / 1000)
        flip = polarity and pol < 0
        y = np.stack([shift(np.pad(x[:, c], (0, max(0, ref.shape[0] - x.shape[0])))[: max(ref.shape[0], x.shape[0])],
                            -d) for c in range(x.shape[1])], axis=1)[: ref.shape[0]]
        if flip:
            y = -y
        dst = out_dir / f"{Path(p).stem}.aligned.wav"
        T.save_wav(np.clip(y, -1, 1), sr, dst, y.shape[1])
        rows.append({"file": str(p), "moved_ms": round(-d / sr * 1000, 3), "polarity_flipped": bool(flip),
                     "match": round(h, 3), "out": str(dst)})
    rep = {"reference": str(paths[0]), "max_ms": max_ms, "files": rows}
    (out_dir / "align.json").write_text(json.dumps(rep, indent=1) + "\n", encoding="utf-8")
    return rep


# ── 2 declip: clipping ───────────────────────────────────────────────────────

def clip_runs(x: np.ndarray, level: float | None = None, min_run: int = 3) -> tuple[list[tuple[int, int]], float]:
    """Runs of >= min_run samples at or beyond the clip level (auto: 99.5 % of the peak, if such runs exist)."""
    a = np.abs(x)
    pk = float(a.max()) if a.size else 0.0
    if pk <= 0:
        return [], 0.0
    lvl = pk * 0.995 if level is None else level
    r = [(s, e) for s, e in runs(a >= lvl) if e - s >= min_run]
    return r, lvl


def measure_clip(x: np.ndarray, sr: int, min_run: int = 3) -> dict:
    c = _chans(x)
    total, longest, lvl = 0, 0, 0.0
    for i in range(c.shape[1]):
        r, lvl = clip_runs(c[:, i], None, min_run)
        total += len(r)
        longest = max([longest] + [e - s for s, e in r])
    # soft distortion hint: odd-harmonic energy is not measurable without a reference; report the crest factor,
    # which drops when a signal is squashed or clipped
    m = _mono(x)
    crest = M.db(float(np.max(np.abs(m))) / max(float(np.sqrt(np.mean(m ** 2))), 1e-12))
    return {"clipped_runs": total, "longest_run": longest, "clip_level_db": M.db(lvl) if total else None,
            "crest_db": crest}


def st_declip(x, s, sr, ctx):
    c = _chans(x).copy()
    rows = []
    for i in range(c.shape[1]):
        lvl = None if s["clip_level"] == "auto" else s["clip_level"]
        r, l = clip_runs(c[:, i], lvl, s["min_run"])
        r = [(a, b) for a, b in r if b - a <= s["max_run"]]
        if not r:
            rows.append({"channel": i, "runs": 0})
            continue
        sign = np.sign(c[:, i])
        y, _ = _fix_runs(c[:, i], [(max(0, a - 1), min(c.shape[0], b + 1)) for a, b in r], s["order"],
                         follow_pitch=False)     # clipped runs come every half period: too few clean rows
        for a, b in r:                                   # a clipped sample was at least as loud as the clip
            seg = slice(a, b)
            y[seg] = sign[seg] * np.maximum(np.abs(y[seg]) * (np.sign(y[seg]) == sign[seg]), l)
        rows.append({"channel": i, "runs": len(r), "new_peak_db": M.db(float(np.max(np.abs(y))))})
        c[:, i] = y
    return _like(c, x), {"channels": rows, "note": "soft distortion (overdrive) is measured, not undone"}


# ── 3 declick: mouth clicks and short transients ─────────────────────────────

def ar_residual(x: np.ndarray, order: int, blk: int = 2048) -> np.ndarray:
    """The prediction error of an AR(order) model fitted block by block (the model sees the block itself)."""
    e = np.zeros(x.size)
    for s in range(0, x.size, blk):
        lo = max(0, s - order)
        seg = x[lo: s + blk]
        if seg.size <= order * 3 or not np.any(seg):
            continue
        a = ar_fit(seg, order)
        pred = np.convolve(seg, np.concatenate([[0.0], a]), mode="full")[: seg.size]
        r = seg - pred
        e[s: s + blk] = r[s - lo: s - lo + min(blk, x.size - s)]
    e[:order] = 0.0
    return e


def find_clicks(x: np.ndarray, sr: int, sensitivity: float = 0.5, max_ms: float = 4.0, order: int = 24
                ) -> list[tuple[int, int]]:  # order: the detector's own short predictor, not the repair's
    """Short spikes in the AR prediction error. The error's local scale is the median of |error| over 20 ms
    (so the spike does not hide itself); a sample k scales out (k = 14 at sensitivity 0, 6 at 1) is flagged,
    and flags within 3 ms are one event. An event is a click if it is no longer than max_ms, carries at least
    6 times the error energy of the 3 ms on either side (a note's start goes on; a click stops), has no other
    event within 15 ms (a row of spikes a pitch period apart is the voice), and its 4 ms are not mostly below
    2 kHz, and the sound 5-15 ms after it is not 20 dB louder than before it (that is a note starting).
    A spike more than 46 dB under the take's peak is left alone, and so is one a quarter as strong as a
    neighbour within 15 ms."""
    k = 14.0 - 8.0 * sensitivity
    e = ar_residual(x, order)
    a = np.abs(e)
    hop, win = max(1, int(0.005 * sr)), int(0.02 * sr)
    n = a.size
    centres = np.arange(0, n, hop)
    med = np.array([np.median(a[max(0, c - win // 2): c + win // 2]) for c in centres])
    floor = max(float(np.median(a[a > 0])) if np.any(a > 0) else 0.0, 1e-9) * 0.05
    scale = np.maximum(np.interp(np.arange(n), centres, med) / 0.6745, floor)
    flag = a > k * scale
    ev = []
    for s0, s1 in runs(flag):
        if ev and s0 - ev[-1][1] < 0.003 * sr:
            ev[-1] = (ev[-1][0], s1)
        else:
            ev.append((s0, s1))
    pre, post = max(1, int(0.001 * sr)), max(1, int(0.0005 * sr))   # a click's soft start is under the threshold
    # the prediction error of a spike goes on for `order` samples after it (the predictor still sees it)
    ev = [(max(0, s0 - pre), min(n, max(s0 + 1, s1 - order) + post)) for s0, s1 in ev]
    side, iso, w = int(0.003 * sr), int(0.015 * sr), int(0.002 * sr)
    starts = np.array([s0 for s0, _ in ev])
    peaks = np.array([float(a[s0:s1].max()) for s0, s1 in ev]) if ev else np.zeros(0)
    audible = 10 ** (-46 / 20) * float(np.max(np.abs(x))) if x.size else 0.0
    out = []
    for j, (s0, s1) in enumerate(ev):
        if (s1 - s0) > max_ms / 1000 * sr or peaks[j] < audible:   # too long, or 46 dB under the take's peak
            continue
        near = (np.abs(starts - s0) < iso) & (np.arange(len(ev)) != j)
        if np.any(near & (peaks > 0.25 * peaks[j])):     # a row of like spikes (the voice), or this is a satellite
            continue
        before = x[max(0, s0 - int(0.015 * sr)): max(0, s0 - int(0.005 * sr))]
        after = x[s1 + int(0.005 * sr): s1 + int(0.015 * sr)]
        if after.size and float(np.mean(after ** 2)) > 100.0 * (float(np.mean(before ** 2)) if before.size else 0.0) + 1e-12:
            continue                                      # the sound starts here and goes on: a note, not a click
        inner = float(np.mean(e[s0:s1] ** 2))
        around = np.concatenate([e[max(0, s0 - side):s0], e[s1:s1 + side]])
        if around.size and inner < 6.0 * float(np.mean(around ** 2)):
            continue
        seg = x[max(0, s0 - w): s1 + w]
        if seg.size < 16 or s0 - w - seg.size < 0:
            continue
        ref = x[s0 - w - seg.size: s0 - w]               # the same length just before: what the click adds to
        hann = np.hanning(seg.size)
        S = np.maximum(np.abs(np.fft.rfft(seg * hann)) ** 2 - np.abs(np.fft.rfft(ref * hann)) ** 2, 0.0)
        f = np.fft.rfftfreq(seg.size, 1 / sr)
        if S[f >= 2000].sum() < 0.5 * S[f < 2000].sum():
            continue
        out.append((s0, s1))
    return out


def measure_clicks(x: np.ndarray, sr: int, sensitivity: float = 0.5) -> dict:
    m = _mono(x)
    c = find_clicks(m, sr, sensitivity)
    mins = max(m.size / sr / 60, 1e-9)
    return {"clicks": len(c), "per_minute": round(len(c) / mins, 1),
            "times_s": [round(a / sr, 3) for a, _ in c[:30]]}


def st_declick(x, s, sr, ctx):
    c = _chans(x).copy()
    rows = []
    for i in range(c.shape[1]):
        r = find_clicks(c[:, i], sr, s["sensitivity"], s["max_ms"])
        c[:, i], done = _fix_runs(c[:, i], r, s["order"], quieter=True)
        rows.append({"channel": i, "found": len(r), "repaired": done,
                     "times_s": [round(a / sr, 3) for a, _ in r[:20]]})
    return _like(c, x), {"channels": rows}


# ── 4 lowend: wind and pops ──────────────────────────────────────────────────

def _low_excess(m: np.ndarray, sr: int, pop_hz: float) -> tuple[np.ndarray, np.ndarray]:
    X = stft(m)
    f = freqs(sr)
    P = np.abs(X) ** 2
    low = 10 * np.log10(np.maximum(P[:, (f > 20) & (f < min(pop_hz, 100.0))].sum(axis=1), 1e-20))
    mid = 10 * np.log10(np.maximum(P[:, (f >= 300) & (f < 3000)].sum(axis=1), 1e-20))
    # the low band's expected level: its own running 30th percentile over 1 s (a pop is short), capped at the
    # take's median low level + 6 dB (so a gust lasting longer than that second does not become the norm), and
    # never below the mid band minus 20 dB (a low voice's own fundamental reaches down there)
    w = max(3, int(sr / HOP))
    padded = np.pad(low, (w // 2, w // 2), mode="edge")
    from numpy.lib.stride_tricks import sliding_window_view
    base = np.percentile(sliding_window_view(padded, w), 30, axis=1)[: low.size]
    base = np.minimum(base, float(np.median(low)) + 6.0)
    expect = np.maximum(base, mid - 20)
    # and nothing 45 dB under the voice at its loud moments counts: a "pop" in near-silence is not heard
    expect = np.maximum(expect, float(np.percentile(mid, 95)) - 45)
    return low - expect, X


def measure_lowend(x: np.ndarray, sr: int, pop_hz: float = 180.0, threshold_db: float = 10.0) -> dict:
    m = _mono(x)
    ex, X = _low_excess(m, sr, pop_hz)
    hit = ex > threshold_db
    fr_s = HOP / sr
    ev: list[tuple[int, int]] = []
    for a, b in runs(hit):                             # a gust dips and comes back: gaps under 0.1 s are one event
        if ev and (a - ev[-1][1]) * fr_s < 0.1:
            ev[-1] = (ev[-1][0], b)
        else:
            ev.append((a, b))
    pops = [r for r in ev if (r[1] - r[0]) * fr_s <= 0.15]
    wind = sum(r[1] - r[0] for r in ev if (r[1] - r[0]) * fr_s > 0.15) * fr_s
    f = freqs(sr)
    P = np.abs(X) ** 2
    share = 10 * math.log10(max(P[:, f < 80].sum(), 1e-30) / max(P.sum(), 1e-30))
    return {"pops": len(pops), "pop_times_s": [round(a * fr_s, 2) for a, _ in pops[:20]],
            "wind_s": round(wind, 2), "below_80hz_share_db": round(share, 2)}


def st_lowend(x, s, sr, ctx):
    y = M.apply_curve(x, sr, M.highpass_curve(s["highpass_hz"], 4)) if s["highpass_hz"] > 0 else x.copy()
    ex, _ = _low_excess(_mono(y), sr, s["pop_hz"])
    cut = np.clip(ex - s["threshold_db"] * 0.5, 0, s["max_cut_db"]) * (ex > s["threshold_db"])
    cut = _smooth_time(cut, 0.5, 0.08 * sr / HOP)
    f = freqs(sr)
    shape = 1.0 / (1.0 + (f / s["pop_hz"]) ** 6)      # the cut reaches full depth below pop_hz, gone an octave up
    G = M.undb(-cut[:, None] * shape[None, :])
    y = apply_mask(y, G)
    fr_s = HOP / sr
    hit = cut > 1.0
    return y, {"frames_cut_share": round(float(hit.mean()), 3), "max_cut_db": round(float(cut.max()), 2),
               "events": len(runs(hit)), "event_times_s": [round(a * fr_s, 2) for a, _ in runs(hit)[:20]]}


# ── 5 denoise: noise and bleed ───────────────────────────────────────────────

def noise_profile(P: np.ndarray, sr: int, profile) -> np.ndarray:
    if profile != "auto":
        a, b = int(profile[0] * sr / HOP), int(profile[1] * sr / HOP)
        seg = P[a:max(a + 1, b)]
        if seg.shape[0] < 3:
            raise RepairError("denoise.profile names a stretch shorter than three frames")
        return seg.mean(axis=0)
    e = P.sum(axis=1)
    q = np.percentile(e, 10)
    quiet = P[e <= q]
    return quiet.mean(axis=0) if quiet.shape[0] else np.percentile(P, 10, axis=0)


def wiener(P: np.ndarray, N: np.ndarray, amount: float, floor_db: float) -> np.ndarray:
    """Decision-directed a-priori SNR (Ephraim & Malah 1984) and a Wiener gain, floored at -floor_db."""
    alpha = 0.98
    G = np.empty_like(P)
    prev = np.ones(P.shape[1])
    floor = M.undb(-floor_db)
    Nn = np.maximum(N * amount, 1e-20)
    for t in range(P.shape[0]):
        post = P[t] / Nn
        prio = alpha * prev ** 2 * (P[t - 1] / Nn if t else post) + (1 - alpha) * np.maximum(post - 1, 0)
        g = prio / (1 + prio)
        g = np.maximum(g, floor)
        G[t] = g
        prev = g
    return G


def measure_noise(x: np.ndarray, sr: int) -> dict:
    lv = frame_levels(x, sr)
    nf, act = noise_floor_db(lv), active_db(lv)
    return {"noise_floor_db": nf, "active_db": act,
            "snr_db": round(act - nf, 2) if nf is not None and act is not None else None}


def remove_bleed(x: np.ndarray, ref: np.ndarray, sr: int, floor_db: float) -> tuple[np.ndarray, dict]:
    """Take out what a known source (the backing that leaked into the mic) put into x. The reference is lined up
    by GCC-PHAT, then each channel's leak path is fitted per frequency as one complex gain (least squares over the
    frames where the reference plays; the voice is unrelated to it, so it averages out) and subtracted. No bin is
    taken down more than floor_db, which bounds the damage where the fit is wrong."""
    c = _chans(x)
    m = _mono(x)
    ref = np.pad(ref, (0, max(0, m.size - ref.size)))[: m.size]
    d, _pol, h = gcc_phat(ref[: 60 * sr], m[: 60 * sr], sr, 0.5)
    Rr = stft(shift(ref, d))
    pw = (np.abs(Rr) ** 2).sum(axis=1)
    plays = pw > pw.max() * 1e-4
    floor = M.undb(-floor_db)
    out, cut = [], []
    for i in range(c.shape[1]):
        X = stft(c[:, i])
        H = (X[plays] * np.conj(Rr[plays])).sum(axis=0) / np.maximum((np.abs(Rr[plays]) ** 2).sum(axis=0), 1e-30)
        Y = X - H[None, :] * Rr
        ax, ay = np.abs(X), np.abs(Y)
        Y = np.where(ay < floor * ax, Y / np.maximum(ay, 1e-20) * floor * ax, Y)
        cut.append(float(np.sum(np.abs(Y) ** 2) / max(float(np.sum(ax ** 2)), 1e-30)))
        out.append(istft(Y, c.shape[0]))
    rep = {"delay_ms": round(d / sr * 1000, 2), "match": round(h, 3),
           "energy_removed_db": round(-10 * math.log10(max(float(np.mean(cut)), 1e-30)), 2)}
    return _like(np.stack(out, axis=1), x), rep


def st_denoise(x, s, sr, ctx):
    rep = {}
    if s["bleed_from"]:
        x, b = remove_bleed(x, _mono(_load(Path(s["bleed_from"]), sr)), sr, s["bleed_db"])
        rep["bleed"] = {"from": s["bleed_from"], **b}
    m = _mono(x)
    X = stft(m)
    P = np.abs(X) ** 2
    G = np.ones_like(P)
    if s["reduce_db"] > 0:
        N = noise_profile(P, sr, s["profile"])
        G = wiener(P, N, s["amount"], s["reduce_db"])
        G = (np.roll(G, 1, 0) + G + np.roll(G, -1, 0)) / 3
        rep["noise_profile"] = "quietest 10% of frames" if s["profile"] == "auto" else f"{s['profile']} s"
        x = apply_mask(x, G)
    rep["mean_cut_db"] = round(float(-20 * np.log10(np.maximum(G, 1e-6)).mean()), 2)
    return x, rep


# ── 6 dereverb: room and echo ────────────────────────────────────────────────

def estimate_rt60(x: np.ndarray, sr: int) -> float | None:
    """From the free decays after phrase ends: the 10 ms level falling from 5 to 25 dB below where it was, over at
    most 0.6 s, fitted with a line; RT60 = 60 dB / slope. The median of every decay that falls at least 20 dB
    before the noise floor. None if no such decay."""
    lv = frame_levels(x, sr)
    if lv.size < 50:
        return None
    nf = np.percentile(lv, 10)
    sm = np.convolve(lv, np.ones(3) / 3, mode="same")
    out = []
    i = 5
    n = sm.size
    while i < n - 10:
        top = sm[i - 5:i + 1].max()
        if top > nf + 30 and sm[i] > sm[i + 1] + 1.5:
            j0 = i
            while j0 < n - 1 and sm[j0] > top - 5:
                j0 += 1
            j1 = j0
            while j1 < min(n - 1, j0 + 60) and sm[j1] > top - 25 and sm[j1] > nf + 3:
                j1 += 1
            if sm[j1] <= top - 20 and j1 - j0 >= 3:
                t = np.arange(j0, j1 + 1) * HOP_S
                slope = np.polyfit(t, sm[j0:j1 + 1], 1)[0]
                if slope < -10:
                    out.append(60.0 / -slope)
                i = j1 + 10
                continue
        i += 1
    return round(float(np.median(out)), 3) if out else None


def find_echo(m: np.ndarray, sr: int, threshold: float, lo_s: float = 0.03, hi_s: float = 0.5
              ) -> tuple[float, float] | None:
    """A discrete echo: the strongest normalised autocorrelation peak between lo_s and hi_s of the signal's
    pre-whitened (LPC residual) form, if it beats `threshold`. Returns (delay_s, gain)."""
    seg = m[: min(m.size, 30 * sr)]
    a = ar_fit(seg, 16)
    e = seg[16:] - np.convolve(seg, np.concatenate([[0.0], a]), mode="full")[16: seg.size]
    n = 1 << (2 * e.size).bit_length()
    F = np.fft.rfft(e, n)
    ac = np.fft.irfft(np.abs(F) ** 2, n)[: int(hi_s * sr) + 1]
    ac = ac / max(ac[0], 1e-20)
    lo = int(lo_s * sr)
    k = lo + int(np.argmax(ac[lo:]))
    r = float(ac[k])
    if r < threshold:
        return None
    # an echo is one sharp peak; a held note's periodicity is a row of them, one pitch period apart
    near = np.concatenate([ac[max(0, k - int(0.015 * sr)): max(0, k - int(0.002 * sr))],
                           ac[k + int(0.002 * sr): k + int(0.015 * sr)]])
    if near.size and r < 2.0 * float(np.max(np.abs(near))):
        return None
    g = (1 - math.sqrt(max(1 - 4 * r * r, 0))) / (2 * r) if r < 0.5 else 0.95
    return k / sr, round(min(g, 0.95), 3)


def measure_reverb(x: np.ndarray, sr: int, threshold: float = 0.25) -> dict:
    m = _mono(x)
    e = find_echo(m, sr, threshold)
    return {"rt60_s": estimate_rt60(x, sr),
            "echo": None if e is None else {"delay_ms": round(e[0] * 1000, 1), "gain": e[1]}}


def st_dereverb(x, s, sr, ctx):
    rep = {}
    y = x.copy()
    if s["echo"]:
        e = find_echo(_mono(x), sr, s["echo_threshold"])
        if e is not None:
            d = int(round(e[0] * sr))
            c = _chans(y)
            for i in range(c.shape[1]):                   # inverse comb: s[n] = x[n] - g s[n-d]
                v = c[:, i].copy()
                for start in range(d, v.size, d):
                    v[start:start + d] -= e[1] * v[start - d:start - d + min(d, v.size - start)]
                c[:, i] = v
            y = _like(c, x)
            rep["echo_removed"] = {"delay_ms": round(e[0] * 1000, 1), "gain": e[1]}
    rt = s["rt60_s"] if s["rt60_s"] != "auto" else (estimate_rt60(y, sr) or 0.3)
    rt = float(min(max(rt, 0.1), 3.0))
    rep["rt60_used_s"] = round(rt, 3)
    if s["amount"] > 0 and s["reduce_db"] > 0:
        X = stft(_mono(y))
        P = np.abs(X) ** 2
        Ps = np.copy(P)
        for t in range(1, P.shape[0]):                    # smoothed power for the late-reverb model
            Ps[t] = 0.6 * Ps[t - 1] + 0.4 * P[t]
        td = max(1, int(round(0.05 * sr / HOP)))          # late reverb starts ~50 ms after the direct sound
        delta = 3 * math.log(10) / rt
        late = np.zeros_like(P)
        late[td:] = math.exp(-2 * delta * td * HOP / sr) * Ps[:-td]
        g = np.sqrt(np.maximum(1 - s["amount"] * late / np.maximum(P, 1e-20), 0.0))   # power to amplitude gain
        g = np.maximum(g, M.undb(-s["reduce_db"]))        # reduce_db bounds the amplitude cut
        g = (np.roll(g, 1, 0) + 2 * g + np.roll(g, -1, 0)) / 4
        y = apply_mask(y, g)
        rep["mean_cut_db"] = round(float(-20 * np.log10(np.maximum(g, 1e-6)).mean()), 2)
    return y, rep


# ── 7 resonance: harshness ───────────────────────────────────────────────────

def _shapes(P: np.ndarray, f: np.ndarray) -> np.ndarray:
    """Each frame's spectral shape: the envelope over its harmonics (a 300 Hz running maximum, so the gaps
    between harmonics do not count), 1/6-octave power average, in dB relative to the frame's total, and floored
    60 dB under the frame's peak (a codec's empty bands are not a shape)."""
    from numpy.lib.stride_tricks import sliding_window_view
    w = 13
    up = sliding_window_view(np.pad(P, ((0, 0), (w // 2, w // 2)), mode="edge"), w, axis=1).max(axis=2)
    sm = smooth_oct(up, np.maximum(f, 1.0), 1 / 6)
    d = 10 * np.log10(np.maximum(sm, 1e-30) / np.maximum(P.sum(axis=1, keepdims=True), 1e-30))
    return np.maximum(d, d.max(axis=1, keepdims=True) - 60)


def poke(P: np.ndarray, f: np.ndarray, live: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """How far each frame's shape stands above the take's usual shape (the median over its live frames), in dB:
    a band that rings or turns harsh in a moment pokes out; the voice's usual colour does not."""
    sh = _shapes(P, f)
    usual = np.median(sh[live], axis=0) if live.any() else np.median(sh, axis=0)
    return sh - usual[None, :], usual


def candidates(P: np.ndarray, f: np.ndarray, live: np.ndarray, lo: float, hi: float, thr: float = 5.0) -> list[dict]:
    """Fixed peaks of the take's long-term spectrum that stand thr dB above the line through the points a quarter
    octave either side. Candidates only: a voice's own formants can show the same way; check before cutting."""
    lt = P[live].mean(axis=0) if live.any() else P.mean(axis=0)
    ff = np.maximum(f, 1.0)
    Ln = 10 * np.log10(np.maximum(smooth_oct(lt, ff, 1 / 12), 1e-30))
    top = min(hi * 1.5, f[-1] * 0.98)
    g = np.geomspace(max(lo / 1.5, 20.0), top, max(16, int(48 * math.log2(top / max(lo / 1.5, 20.0)))))
    Lg = np.interp(g, f, Ln)
    Lg = np.maximum(Lg, Lg.max() - 60)
    k = 12
    pad = np.pad(Lg, (k, k), mode="edge")
    ex = Lg - (pad[:-2 * k] + pad[2 * k:]) / 2
    out = [{"hz": round(float(g[i])), "db": round(float(ex[i]), 1)} for i in range(1, g.size - 1)
           if lo <= g[i] <= hi and ex[i] >= ex[i - 1] and ex[i] >= ex[i + 1] and ex[i] > thr]
    return sorted(out, key=lambda r: -r["db"])[:4]


def _live(P: np.ndarray, f: np.ndarray | None = None) -> np.ndarray:
    """Frames within 30 dB of the loudest, and (given f) not sibilant: more energy below 4.5 kHz than above.
    Harshness lives in the sung sound; sibilants are the de-esser's."""
    e = P.sum(axis=1)
    live = e > e.max() * 10 ** (-3.0)
    if f is not None:
        live &= P[:, f < 4500].sum(axis=1) > P[:, f >= 4500].sum(axis=1)
    return live


def measure_resonance(x: np.ndarray, sr: int, lo: float = 1500.0, hi: float = 5500.0, thr: float = 6.0) -> dict:
    P = np.abs(stft(_mono(x))) ** 2
    f = freqs(sr)
    live = _live(P, f)
    if not live.any():
        return {"poke_db": None, "ringing_share": None, "worst_hz": None, "candidates": []}
    pk, _ = poke(P, f, live)
    band = (f >= lo) & (f <= hi)
    top = pk[live][:, band].max(axis=1)
    hot = pk[live][:, band]
    worst = f[band][int(np.argmax((hot > thr).sum(axis=0)))]
    harsh = 10 * math.log10(max(P[live][:, (f >= 2000) & (f < 5000)].sum(), 1e-30) /
                            max(P[live][:, (f >= 200) & (f < 2000)].sum(), 1e-30))
    return {"poke_db": round(float(np.percentile(top, 95)), 2), "ringing_share": round(float((top > thr).mean()), 3),
            "worst_hz": round(float(worst)), "bright_db": round(harsh, 2), "candidates": candidates(P, f, live, lo, hi)}


def st_resonance(x, s, sr, ctx):
    P = np.abs(stft(_mono(x))) ** 2
    f = freqs(sr)
    live = _live(P, f)
    band = (f >= s["lo_hz"]) & (f <= s["hi_hz"])
    pk, _ = poke(P, f, live)
    # the threshold decides where to act; once acting, the cut is depth x how far the band stands out beyond
    # half the threshold (so a band just over the line is cut a little, not by the whole threshold)
    cut = np.where(pk > s["threshold_db"], np.clip((pk - s["threshold_db"] / 2) * s["depth"], 0, s["max_cut_db"]),
                   0.0) * band[None, :] * live[:, None]
    cut = _smooth_time(cut, 0.5, s["release_ms"] / 1000 * sr / HOP)
    cut = smooth_oct(cut, np.maximum(f, 1.0), 1 / 6)
    for b in s["bells"]:                                  # fixed cuts the author confirmed
        cut = cut + (-b["db"]) / (1 + ((f - b["hz"]) / (b["hz"] / b["q"] / 2)) ** 2)[None, :]
    y = apply_mask(x, M.undb(-cut))
    return y, {"max_cut_db": round(float(cut.max()), 2), "mean_cut_in_band_db": round(float(cut[:, band].mean()), 2),
               "cut_share": round(float((cut[:, band].max(axis=1) > 1).mean()), 3), "bells": len(s["bells"])}


# ── 8 nasal ──────────────────────────────────────────────────────────────────
# What a voice's high notes have in a band beyond the same voice's lower notes, measured on the envelope traced
# through the harmonics (third-octave bands mislead on high notes: their harmonics are so far apart that the
# bands alternate between catching one and catching none). The cut is that excess, and only while the voice is
# high. The first formant rising with pitch (near 600 Hz) is natural, so the default band starts above it.

NASAL_GRID = np.geomspace(150.0, 9000.0, 72)
NASAL_MIN_S = 0.3


def voice_pitch(m: np.ndarray, sr: int) -> np.ndarray:
    """MIDI pitch every T.HOP_S seconds; NaN where unvoiced or aperiodic."""
    f0, ap = T.yin(m, sr)
    f0 = T.fix_octave_jumps(f0)
    return np.where((f0 > 0) & (ap < 0.25), T.hz_to_midi(np.maximum(f0, 1.0)), np.nan)


def harmonic_envelope(m: np.ndarray, sr: int, midi: np.ndarray, sel: np.ndarray, max_frames: int = 400
                      ) -> np.ndarray | None:
    """Median over the selected frames of the harmonic amplitudes (dB against the strongest), on NASAL_GRID."""
    hop, n = int(round(T.HOP_S * sr)), 4096
    w = np.hanning(n)
    idx = np.where(sel & ~np.isnan(midi))[0]
    if idx.size > max_frames:
        idx = idx[np.linspace(0, idx.size - 1, max_frames).astype(int)]
    rows = []
    for i in idx:
        a = i * hop - n // 2
        if a < 0 or a + n > m.size:
            continue
        X = 20 * np.log10(np.abs(np.fft.rfft(m[a:a + n] * w)) + 1e-9)
        f0 = 440.0 * 2 ** ((midi[i] - 69) / 12)
        hs, amps = [], []
        for k in range(1, int(min(NASAL_GRID[-1], 0.45 * sr) / f0) + 1):
            j, ww = int(round(k * f0 * n / sr)), max(2, int(0.1 * f0 * n / sr))
            hs.append(k * f0)
            amps.append(X[max(0, j - ww):j + ww + 1].max())
        if len(hs) < 2:
            continue
        amps = np.array(amps) - max(amps)
        rows.append(np.interp(np.log(NASAL_GRID), np.log(hs), amps, left=np.nan, right=np.nan))
    if not rows:
        return None
    with np.errstate(all="ignore"):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            return np.nanmedian(np.array(rows), axis=0)


def _nasal(m: np.ndarray, sr: int, s: dict) -> dict:
    midi = voice_pitch(m, sr)
    v = midi[~np.isnan(midi)]
    out = {"midi": midi, "split": None, "diff": None, "high_s": 0.0, "low_s": 0.0}
    if v.size < 2 * NASAL_MIN_S / T.HOP_S:
        return out
    split = float(np.percentile(v, 95)) if s["split_midi"] == "auto" else float(s["split_midi"])
    high = midi >= split - 0.5
    low = (midi >= np.percentile(v, 15)) & (midi < split - s["ramp_st"])
    out.update(split=split, high_s=float(high.sum() * T.HOP_S), low_s=float(low.sum() * T.HOP_S))
    if out["high_s"] < NASAL_MIN_S or out["low_s"] < NASAL_MIN_S:
        return out
    eh, el = harmonic_envelope(m, sr, midi, high), harmonic_envelope(m, sr, midi, low)
    if eh is None or el is None:
        return out
    d = np.convolve(np.nan_to_num(eh - el), np.ones(3) / 3, mode="same")
    d[np.isnan(eh - el)] = 0.0
    out["diff"] = d
    return out


def measure_nasal(x: np.ndarray, sr: int, s: dict | None = None) -> dict:
    s = {**{k: v[1] for k, v in STAGES["nasal"].items()}, **(s or {})}
    r = _nasal(_mono(x), sr, s)
    res = {"split_midi": None if r["split"] is None else round(r["split"], 2), "high_notes_s": round(r["high_s"], 2),
           "excess_db": None, "excess_hz": None}
    if r["diff"] is not None:
        band = (NASAL_GRID >= s["lo_hz"]) & (NASAL_GRID <= s["hi_hz"])
        i = int(np.argmax(np.where(band, r["diff"], -np.inf)))
        res["excess_db"] = round(float(r["diff"][i]), 2)
        res["excess_hz"] = round(float(NASAL_GRID[i]))
    return res


def st_nasal(x, s, sr, ctx):
    m = _mono(x)
    r = _nasal(m, sr, s)
    if r["diff"] is None:
        return x, {"max_cut_db": 0.0, "note": "too few high or low notes to compare"}
    band = (NASAL_GRID >= s["lo_hz"]) & (NASAL_GRID <= s["hi_hz"])
    cut_grid = np.where(band, np.clip(s["amount"] * (r["diff"] - s["over_db"]), 0, s["max_cut_db"]), 0.0)
    f = freqs(sr)
    cut_f = np.interp(np.log(np.maximum(f, 1.0)), np.log(NASAL_GRID), cut_grid, left=0.0, right=0.0)
    n_frames = stft(m).shape[0]
    t = np.arange(n_frames) * HOP / sr                     # frame k is centred on sample k * HOP
    pm = np.interp(t, np.arange(r["midi"].size) * T.HOP_S, np.nan_to_num(r["midi"], nan=0.0))
    ctl = np.clip((pm - (r["split"] - s["ramp_st"])) / s["ramp_st"], 0.0, 1.0)
    ctl = _smooth_time(ctl[:, None], s["attack_ms"] / 1000 * sr / HOP, s["release_ms"] / 1000 * sr / HOP)[:, 0]
    cut = ctl[:, None] * cut_f[None, :]
    y = apply_mask(x, M.undb(-cut))
    i = int(np.argmax(cut_grid))
    return y, {"max_cut_db": round(float(cut_grid.max()), 2), "at_hz": round(float(NASAL_GRID[i])),
               "split_midi": round(r["split"], 2), "cut_s": round(float((ctl > 0.5).sum() * HOP / sr), 2)}


# ── 9 deess ──────────────────────────────────────────────────────────────────

def measure_sibilance(x: np.ndarray, sr: int, lo: float = SIB[0], hi: float = SIB[1]) -> dict:
    b = M.band_level(x, sr, lo, hi)
    return {"loudest_db": b["loudest_db"], "share_db": b["share_db"]}


def st_deess(x, s, sr, ctx):
    from . import vocal as V

    class _C:
        pass
    c = _C()
    c.sr = sr
    m = _mono(x)
    ym, rep = V.st_deess(m, s, c)
    X = stft(m)
    Y = stft(ym)
    G = np.clip(np.abs(Y) / np.maximum(np.abs(X), 1e-12), 0, 1)
    return apply_mask(x, G), rep


# ── 10 breath and silence ─────────────────────────────────────────────────────

def find_breaths(x: np.ndarray, sr: int, min_ms: float = 120.0, max_ms: float = 900.0) -> dict:
    """Breaths: stretches of 10 ms frames that are unvoiced (YIN), above the noise floor by 6 dB, at least 12 dB
    under the voice's level, with their spectral centroid between 600 Hz and 4.5 kHz (a sibilant sits higher),
    lasting min_ms..max_ms. Silences: frames within 4 dB of the noise floor. Phrases: everything else."""
    m = _mono(x)
    lv = frame_levels(m, sr)
    nf = float(np.percentile(lv, 10))
    act = active_db(lv) or 0.0
    f0, _ap = T.yin(m, sr, hop_s=HOP_S)
    voiced = np.zeros(lv.size, bool)
    voiced[: min(lv.size, f0.size)] = f0[: lv.size] > 0
    hop = int(round(HOP_S * sr))
    k = lv.size
    fr = m[: k * hop].reshape(k, hop) * np.hanning(hop)
    S = np.abs(np.fft.rfft(fr, axis=1)) ** 2
    fq = np.fft.rfftfreq(hop, 1 / sr)
    cen = (S * fq).sum(axis=1) / np.maximum(S.sum(axis=1), 1e-20)
    cand = (~voiced) & (lv > nf + 6) & (lv < act - 12) & (cen > 600) & (cen < 4500)
    cand = np.convolve(cand.astype(float), np.ones(5) / 5, mode="same") > 0.5     # bridge 1-2 frame gaps
    br = [(a, b) for a, b in runs(cand) if min_ms <= (b - a) * HOP_S * 1000 <= max_ms]
    sil = lv < nf + 4
    return {"breaths": br, "silence": sil, "levels": lv, "noise_floor": nf, "active": act}


def measure_breath(x: np.ndarray, sr: int) -> dict:
    d = find_breaths(x, sr)
    lv = d["levels"]
    lvl = [round(float(10 * np.log10(np.mean(10 ** (lv[a:b] / 10)))) - d["active"], 1) for a, b in d["breaths"]]
    return {"breaths": len(d["breaths"]), "breath_times_s": [round(a * HOP_S, 2) for a, _ in d["breaths"][:30]],
            "breath_level_vs_voice_db": round(float(np.median(lvl)), 1) if lvl else None,
            "silence_share": round(float(d["silence"].mean()), 3), "room_tone_db": round(d["noise_floor"], 1)}


def st_breath(x, s, sr, ctx):
    d = find_breaths(x, sr, s["min_breath_ms"], s["max_breath_ms"])
    k = d["levels"].size
    g_db = np.zeros(k)
    for a, b in d["breaths"]:
        g_db[a:b] = s["breath_db"]
    sil = d["silence"].copy()
    for a, b in runs(sil):                                # a silence shorter than 150 ms is a gap inside a word
        if (b - a) * HOP_S < 0.15:
            sil[a:b] = False
    g_db = np.where(sil & (g_db == 0), s["silence_db"], g_db)
    # 15 ms ramps both ways
    w = 3
    g = M.undb(np.convolve(np.pad(g_db, (w, w), mode="edge"), np.ones(2 * w + 1) / (2 * w + 1), mode="same")[w:-w])
    hop = int(round(HOP_S * sr))
    gs = np.interp(np.arange(x.shape[0]), (np.arange(k) + 0.5) * hop, g, left=g[0] if k else 1, right=g[-1] if k else 1)
    y = x * (gs[:, None] if x.ndim == 2 else gs)
    rep = {"breaths": len(d["breaths"]), "breath_times_s": [round(a * HOP_S, 2) for a, _ in d["breaths"][:30]],
           "silence_share": round(float(sil.mean()), 3)}
    if s["shorten_over_s"]:
        keep = np.ones(x.shape[0], bool)
        cut_s = 0.0
        for a, b in runs(sil):
            dur = (b - a) * HOP_S
            if dur > s["shorten_over_s"]:
                half = s["shorten_over_s"] / 2 * sr
                lo, hi = int(a * hop + half), int(b * hop - half)
                if hi > lo:
                    keep[lo:hi] = False
                    cut_s += (hi - lo) / sr
        y = y[keep]
        rep["shortened_s"] = round(cut_s, 2)
    return y, rep


# ── 11 level ─────────────────────────────────────────────────────────────────

def _short_levels(x: np.ndarray, sr: int, window_ms: float) -> tuple[np.ndarray, np.ndarray]:
    """K-weighted mean-square level per 10 ms frame, averaged over window_ms; and which frames are the voice."""
    k = M.apply_curve(_mono(x), sr, M.k_weight_curve)
    lv = frame_levels(k, sr)
    w = max(1, int(window_ms / 1000 / HOP_S))
    p = 10 ** (lv / 10)
    sm = 10 * np.log10(np.maximum(np.convolve(p, np.ones(w) / w, mode="same"), 1e-14))
    act = lv > max(lv.max() - 30, np.percentile(lv, 10) + 10)
    return sm, act


def measure_level(x: np.ndarray, sr: int, window_ms: float = 400.0) -> dict:
    sm, act = _short_levels(x, sr, window_ms)
    if act.sum() < 10:
        return {"spread_db": None, "range_db": None}
    v = sm[act]
    # spread: half the 16th-84th percentile distance (a standard deviation that a few phrase edges cannot inflate)
    return {"spread_db": round(float(np.percentile(v, 84) - np.percentile(v, 16)) / 2, 2),
            "range_db": round(float(np.percentile(v, 95) - np.percentile(v, 10)), 2),
            "lufs": M.loudness(x, sr)}


def st_level(x, s, sr, ctx):
    sm, act = _short_levels(x, sr, s["window_ms"])
    if act.sum() < 10:
        return x, {"skipped": "too little voice to level"}
    target = float(np.median(sm[act]))
    g = np.clip((target - sm) * s["amount"], -s["max_cut_db"], s["max_boost_db"])
    g = np.where(act, g, np.minimum(g, 0.0))              # never lift the gaps
    # hold the last voiced gain through short gaps, then smooth (150 ms)
    w = max(1, int(0.15 / HOP_S))
    g = np.convolve(np.pad(g, (w, w), mode="edge"), np.ones(2 * w + 1) / (2 * w + 1), mode="same")[w:-w]
    hop = int(round(HOP_S * sr))
    gs = M.undb(np.interp(np.arange(x.shape[0]), (np.arange(g.size) + 0.5) * hop, g))
    y = x * (gs[:, None] if x.ndim == 2 else gs)
    return y, {"target_db": round(target, 2), "max_boost_db": round(float(g.max()), 2),
               "max_cut_db": round(float(-g.min()), 2)}


# ── measures, diagnosis, running ─────────────────────────────────────────────

RUN = {"align": st_align, "declip": st_declip, "declick": st_declick, "lowend": st_lowend, "denoise": st_denoise,
       "dereverb": st_dereverb, "resonance": st_resonance, "nasal": st_nasal, "deess": st_deess, "breath": st_breath,
       "level": st_level}


def measure(stage: str, x: np.ndarray, sr: int, s: dict | None = None) -> dict:
    s = s or {}
    if stage == "align":
        return measure_align(x, sr, s.get("max_ms", 10.0))
    if stage == "declip":
        return measure_clip(x, sr, s.get("min_run", 3))
    if stage == "declick":
        return measure_clicks(x, sr, s.get("sensitivity", 0.5))
    if stage == "lowend":
        return measure_lowend(x, sr, s.get("pop_hz", 180.0), s.get("threshold_db", 10.0))
    if stage == "denoise":
        return measure_noise(x, sr)
    if stage == "dereverb":
        return measure_reverb(x, sr, s.get("echo_threshold", 0.25))
    if stage == "resonance":
        return measure_resonance(x, sr, s.get("lo_hz", 1500.0), s.get("hi_hz", 5500.0), s.get("threshold_db", 6.0))
    if stage == "nasal":
        return measure_nasal(x, sr, s)
    if stage == "deess":
        return measure_sibilance(x, sr, s.get("lo_hz", SIB[0]), s.get("hi_hz", SIB[1]))
    if stage == "breath":
        return measure_breath(x, sr)
    if stage == "level":
        return measure_level(x, sr, s.get("window_ms", 400.0))
    raise RepairError(f"unknown stage {stage!r}")


def recommend(stage: str, m: dict) -> tuple[bool, str]:
    """Whether a measure shows the problem, and why (the thresholds are rules of thumb, not standards)."""
    if stage == "align":
        if m["channels"] < 2:
            return False, "one channel"
        gain = m["correlation_if_aligned"] - m["correlation"]
        bad = (abs(m["delay_ms"]) > 0.05 or m["polarity"] < 0) and gain > 0.005
        return bad, (f"channel 2 is {m['delay_ms']} ms off, polarity {'inverted' if m['polarity'] < 0 else 'same'}; "
                     f"lining it up would take the channels' correlation from {m['correlation']} to "
                     f"{m['correlation_if_aligned']}" + ("" if bad else " (no better: likely mic spacing, leave it)"))
    if stage == "declip":
        return m["clipped_runs"] > 0, f"{m['clipped_runs']} clipped runs (longest {m['longest_run']} samples)"
    if stage == "declick":
        return m["per_minute"] >= 2, f"{m['clicks']} clicks ({m['per_minute']} a minute)"
    if stage == "lowend":
        return m["pops"] > 0 or m["wind_s"] > 0.5, f"{m['pops']} pops, {m['wind_s']} s of wind-like low end"
    if stage == "denoise":
        snr = m["snr_db"]
        return snr is not None and snr < 45, f"noise floor {m['noise_floor_db']} dBFS, {snr} dB under the voice"
    if stage == "dereverb":
        rt, e = m["rt60_s"], m["echo"]
        return (rt is not None and rt > 0.35) or e is not None, (
            f"decay RT60 ~{rt} s" + (f", an echo at {e['delay_ms']} ms" if e else ", no discrete echo"))
    if stage == "resonance":
        cand = ", ".join(f"{c['hz']} Hz (+{c['db']} dB)" for c in m["candidates"]) or "none"
        bright = m.get("bright_db")
        on = (m["ringing_share"] or 0) > 0.05 and bright is not None and bright > -15
        return on, (f"{round(100 * (m['ringing_share'] or 0))}% of sung frames have a band poking out (most often "
                    f"near {m['worst_hz']} Hz); 2-5 kHz sits {bright} dB against 200-2000 Hz"
                    f"{' (not bright: the poke-outs may be vowel changes; compare its solo file)' if bright is not None and bright <= -15 else ''}"
                    f"; fixed-peak candidates to check: {cand}")
    if stage == "nasal":
        if m["excess_db"] is None:
            return False, "too few high or low notes to compare"
        return (m["excess_db"] > 6 and m["high_notes_s"] >= 1.0), (
            f"the high notes (from MIDI {m['split_midi']}, {m['high_notes_s']} s) have {m['excess_db']} dB more near "
            f"{m['excess_hz']} Hz than the same voice's lower notes")
    if stage == "deess":
        return (m["share_db"] or -99) > -28, f"5-9 kHz is {m['share_db']} dB of the energy"
    if stage == "breath":
        return m["breaths"] > 0, f"{m['breaths']} breaths, median {m['breath_level_vs_voice_db']} dB under the voice"
    if stage == "level":
        return (m["spread_db"] or 0) > 3, f"phrase level spread {m['spread_db']} dB (range {m['range_db']} dB)"
    return False, ""


def _load(path: Path, sr: int) -> np.ndarray:
    try:
        return T.load_channels(Path(path), sr)
    except T.TuneError as exc:
        raise RepairError(str(exc)) from None


def diagnose(path: Path, sr: int = 44100) -> dict:
    x = _load(path, sr)
    if x.shape[1] == 1:
        x = x[:, 0]
    rows = []
    for st in ORDER:
        m = measure(st, x, sr, {k: v[1] for k, v in STAGES[st].items()})
        on, why = recommend(st, m)
        rows.append({"stage": st, "what": WHAT[st], "recommend": on, "why": why, "measure": m})
    return {"file": str(path), "sr": sr, "seconds": round(x.shape[0] / sr, 3), "channels": 1 if x.ndim == 1 else x.shape[1],
            "lufs": M.loudness(x, sr), "true_peak_db": M.true_peak(x), "stages": rows}


def chain_from_diagnosis(dg: dict, preset: str = "gentle") -> dict:
    ch = preset_chain(preset, dg["sr"], only=[r["stage"] for r in dg["stages"] if r["recommend"]])
    ch["diagnosis"] = {r["stage"]: r["why"] for r in dg["stages"]}
    ch["note"] = f"stages turned on where the diagnosis of {dg['file']} found the problem; edit freely"
    return ch


def _lines(name: str, before: dict, after: dict, rep: dict) -> list[str]:
    out = [f"{name}: {WHAT[name]}"]
    for k in before:
        b, a = before[k], after.get(k)
        if isinstance(b, (int, float)) or isinstance(a, (int, float)):
            out.append(f"{k}: {b} -> {a}")
    for k, v in rep.items():
        if isinstance(v, (int, float, str)):
            out.append(f"{k}: {v}")
    return out[:22]


def run(take: Path, out_dir: Path, chain: dict, pictures: bool = True, solo: bool = False) -> dict:
    """Run a chain over a file. Writes into out_dir: repaired.wav, chain.json, checks.json,
    stages/NN-<stage>.png; with solo, solo/NN-<stage>.wav (that stage alone on the input) and
    removed/NN-<stage>.wav (input minus that solo: what the stage took out)."""
    take, out_dir = Path(take).resolve(), Path(out_dir).resolve()
    chain = validate(copy.deepcopy(chain))
    sr = chain["sr"]
    if take.parent in (out_dir, out_dir / "solo", out_dir / "removed", out_dir / "stages"):
        raise RepairError("the output folder holds the input; choose another -o")
    x = _load(take, sr)
    if x.shape[1] == 1:
        x = x[:, 0]
    if x.shape[0] / sr > MAX_SECONDS:
        raise RepairError(f"the file is longer than {MAX_SECONDS:g} s")
    if not np.any(x):
        raise RepairError("the file is silent")
    out_dir.mkdir(parents=True, exist_ok=True)
    checks = {"take": str(take), "take_sha256": hashlib.sha256(take.read_bytes()).hexdigest(), "sr": sr,
              "preset": chain["preset"], "input": M.meters(x, sr), "stages": []}
    y = x
    for i, st in enumerate(chain["stages"], 1):
        row = {"n": i, "stage": st["stage"], "what": WHAT[st["stage"]], "on": st["on"]}
        if not st["on"]:
            checks["stages"].append(row)
            continue
        before_m = measure(st["stage"], y, sr, st)
        before = y
        y, rep = RUN[st["stage"]](y, st, sr, None)
        if not np.all(np.isfinite(y)):
            raise RepairError(f"stage {st['stage']} produced non-finite samples")
        after_m = measure(st["stage"], y, sr, st)
        row.update({"report": rep, "before": before_m, "after": after_m, "meters": M.meters(y, sr)})
        if pictures:
            from . import vocal as V
            png = out_dir / "stages" / f"{i:02d}-{st['stage']}.png"
            V.stage_picture(before, y, sr, png, f"{i}. {st['stage']} ({WHAT[st['stage']]})",
                            _lines(st["stage"], before_m, after_m, rep))
            row["picture"] = str(png)
        if solo:
            ys, srep = RUN[st["stage"]](x, st, sr, None)
            sp = out_dir / "solo" / f"{i:02d}-{st['stage']}.wav"
            _save(ys, sr, sp)
            row["solo"] = {"wav": str(sp), "report": srep, "before": measure(st["stage"], x, sr, st),
                           "after": measure(st["stage"], ys, sr, st)}
            if ys.shape[0] == x.shape[0]:
                rp = out_dir / "removed" / f"{i:02d}-{st['stage']}.wav"
                _save(x - ys, sr, rp)
                row["solo"]["removed_wav"] = str(rp)
                row["solo"]["removed_db_vs_input"] = M.db(
                    float(np.sqrt(np.mean((x - ys) ** 2))) / max(float(np.sqrt(np.mean(x ** 2))), 1e-12))
        checks["stages"].append(row)
    o = chain["output"]
    if o["lufs"] is not None:
        cur = M.loudness(y, sr)
        if cur is not None:
            y = y * M.undb(o["lufs"] - cur)
    y2 = y if y.ndim == 2 else y[:, None]
    y2, lim = M.limit(y2, sr, o["peak_db"])
    y = y2 if x.ndim == 2 else y2[:, 0]
    _save(y, sr, out_dir / "repaired.wav")
    checks["output"] = M.meters(_load(out_dir / "repaired.wav", sr), sr)
    checks["limiter"] = lim
    checks["files"] = {"repaired": str(out_dir / "repaired.wav")}
    (out_dir / "chain.json").write_text(json.dumps(chain, indent=1) + "\n", encoding="utf-8")
    (out_dir / "checks.json").write_text(json.dumps(checks, indent=1, default=_json) + "\n", encoding="utf-8")
    return checks


def _save(y: np.ndarray, sr: int, path: Path) -> None:
    T.save_wav(np.clip(y, -1, 1), sr, path, 1 if y.ndim == 1 else y.shape[1])


def _json(o):
    if isinstance(o, (np.floating, np.integer)):
        return o.item()
    if isinstance(o, (tuple, np.ndarray)):
        return list(o)
    if isinstance(o, np.bool_):
        return bool(o)
    raise TypeError(type(o))


def _short(m: dict) -> str:
    return ", ".join(f"{k} {v}" for k, v in m.items() if isinstance(v, (int, float)) or v is None)[:150]


def render_diagnosis(d: dict) -> str:
    L = [f"au repair diagnose: {d['file']}",
         f"{d['seconds']} s, {d['channels']} ch, {d['lufs']} LUFS, true peak {d['true_peak_db']} dBTP"]
    for r in d["stages"]:
        L.append(f"  {'ON ' if r['recommend'] else 'off'}  {r['stage']:<9} {r['what']}: {r['why']}")
    L.append("These are measurements, not a listening test; ON means the measure crossed a rule-of-thumb line.")
    return "\n".join(L)


def render_report(c: dict) -> str:
    L = [f"au repair: {c['take']} ({c['preset'] or 'custom chain'}) -> {Path(c['files']['repaired']).parent}"]
    for r in c["stages"]:
        if not r["on"]:
            L.append(f"  {r['n']:>2}. {r['stage']:<9} off")
            continue
        L.append(f"  {r['n']:>2}. {r['stage']:<9} before: {_short(r['before'])}")
        L.append(f"      {'':<9} after:  {_short(r['after'])}")
        if r.get("solo", {}).get("removed_db_vs_input") is not None:
            L.append(f"      {'':<9} alone, it removes {r['solo']['removed_db_vs_input']} dB relative to the input")
    o = c["output"]
    L.append(f"  result: {o['lufs']} LUFS, true peak {o['true_peak_db']} dBTP, clipped {o['clipped']}")
    L.append("  These are measurements and pictures, not a listening test.")
    return "\n".join(L)
