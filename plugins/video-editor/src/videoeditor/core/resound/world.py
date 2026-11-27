"""WORLD parts for `ve resound` (the vocoder `ve tune` uses; pyworld, optional extra `tune`): a pitched sound split
into its pitch curve, its spectral envelope and its aperiodicity (the noise share per frequency), each one
audible on its own and swappable between sounds."""
from __future__ import annotations

import numpy as np

FRAME_MS = 5.0
INSTALL = "WORLD parts need pyworld: pip install pyworld (or 'videoeditor[tune]')"


class WorldMissing(Exception):
    pass


def _pw():
    try:
        import pyworld
    except ImportError:
        raise WorldMissing(INSTALL) from None
    return pyworld


def analyse(x: np.ndarray, sr: int) -> dict:
    """f0 (Hz, 0 where unvoiced), sp (spectral envelope, power), ap (aperiodicity 0..1), per 5 ms frame."""
    pw = _pw()
    xd = np.ascontiguousarray(x, dtype=np.float64)
    f0, t = pw.harvest(xd, sr, f0_floor=50.0, f0_ceil=1600.0, frame_period=FRAME_MS)
    sp = pw.cheaptrick(xd, f0, t, sr)
    ap = pw.d4c(xd, f0, t, sr)
    return {"f0": f0, "sp": sp, "ap": ap, "sr": sr}


def synth(f0: np.ndarray, sp: np.ndarray, ap: np.ndarray, sr: int, length: int) -> np.ndarray:
    pw = _pw()
    # WORLD takes the log of the envelope: a bin at exactly zero (an envelope minus all of its noise share)
    # gives NaN, so the envelope is floored far below anything audible.
    sp = np.maximum(sp, 1e-16 * max(float(np.max(sp)), 1e-30))
    y = pw.synthesize(np.ascontiguousarray(f0, np.float64), np.ascontiguousarray(sp, np.float64),
                      np.ascontiguousarray(np.clip(ap, 1e-6, 1.0), np.float64), sr, FRAME_MS)
    y = np.nan_to_num(y, nan=0.0, posinf=0.0, neginf=0.0)
    return y[:length] if len(y) >= length else np.concatenate([y, np.zeros(length - len(y))])


def _fit(a: np.ndarray, n: int) -> np.ndarray:
    """Time-scale frame data (1-D or 2-D) to `n` frames by linear interpolation."""
    if len(a) == n:
        return a
    pos = np.linspace(0, len(a) - 1, n)
    k = np.floor(pos).astype(int)
    fr = pos - k
    k2 = np.minimum(k + 1, len(a) - 1)
    if a.ndim == 1:
        return (1 - fr) * a[k] + fr * a[k2]
    return (1 - fr)[:, None] * a[k] + fr[:, None] * a[k2]


def layer(x: np.ndarray, sr: int, which: str, rng=None) -> np.ndarray:
    """One WORLD part as audio:
       pitch     a sine that follows the pitch curve, at the sound's own level frame by frame
       envelope  the spectral envelope sounded on flat noise: the sound's colour, whispered
       harmonic  the periodic part (envelope minus its aperiodic share, voiced)
       noise     the aperiodic part (envelope times aperiodicity, unvoiced)"""
    a = analyse(x, sr)
    f0, sp, ap = a["f0"], a["sp"], a["ap"]
    n = len(x)
    if which == "pitch":
        hop = int(sr * FRAME_MS / 1000)
        fs = np.repeat(f0, hop)[:n]
        fs = np.concatenate([fs, np.full(max(0, n - len(fs)), fs[-1] if len(fs) else 0.0)])
        level = np.sqrt(np.maximum(np.repeat(sp.mean(axis=1), hop)[:n], 0.0))
        level = np.concatenate([level, np.zeros(max(0, n - len(level)))])
        level = level / (level.max() or 1.0)
        ph = 2 * np.pi * np.cumsum(fs) / sr
        return np.where(fs > 0, np.sin(ph), 0.0) * level * 0.5
    if which == "envelope":
        return synth(np.zeros_like(f0), sp, np.ones_like(ap), sr, n)
    if which == "harmonic":
        return synth(f0, sp * (1.0 - ap ** 2), np.full_like(ap, 1e-6), sr, n)
    if which == "noise":
        return synth(np.zeros_like(f0), sp * ap ** 2, np.ones_like(ap), sr, n)
    raise ValueError(f"unknown WORLD part {which!r}: pitch, envelope, harmonic or noise")


def swap(target: np.ndarray, sr: int, f0_from: np.ndarray | None = None, env_from: np.ndarray | None = None,
         ap_from: np.ndarray | None = None, f0_shift: float = 0.0, f0_scale: float = 1.0) -> np.ndarray:
    """Rebuild `target` from parts of other sounds: the pitch curve of one, the spectral envelope of another,
    the aperiodicity of a third (each time-scaled to the target's frames). A donor's unvoiced frames stay
    unvoiced. `f0_shift` (semitones) and `f0_scale` bend the pitch curve that is used."""
    base = analyse(target, sr)
    n = base["f0"].shape[0]
    f0 = _fit(analyse(f0_from, sr)["f0"], n) if f0_from is not None else base["f0"].copy()
    sp = _fit(analyse(env_from, sr)["sp"], n) if env_from is not None else base["sp"]
    ap = _fit(analyse(ap_from, sr)["ap"], n) if ap_from is not None else base["ap"]
    voiced = f0 > 30
    f0 = np.where(voiced, f0 * f0_scale * 2.0 ** (f0_shift / 12.0), 0.0)
    f0 = np.clip(f0, 0.0, sr / 4)
    y = synth(f0, sp, ap, sr, len(target))
    pt, py = np.max(np.abs(target)), np.max(np.abs(y))
    return y * (pt / py) if py > 0 else y


def warp(env: np.ndarray, ratio: float) -> np.ndarray:
    """Move a spectral envelope (frames, bins) along frequency by `ratio`: above 1 the formants rise (smaller,
    chipmunk), below 1 they fall (bigger, demonic). The pitch is untouched. Used by `ve vocal` too."""
    bins = env.shape[1]
    src = np.arange(bins) / ratio
    k = np.clip(np.floor(src).astype(int), 0, bins - 1)
    k2 = np.clip(k + 1, 0, bins - 1)
    fr = np.clip(src - k, 0, 1)
    out = (1 - fr) * env[:, k] + fr * env[:, k2]
    out[:, src > bins - 1] = env[:, -1:]
    return out


def formant(x: np.ndarray, sr: int, ratio: float, semitones: float = 0.0) -> np.ndarray:
    """A formant shift (and an optional pitch shift) through WORLD: the envelope and the aperiodicity are moved
    along frequency by `ratio`, the pitch curve by `semitones`. Unvoiced frames stay unvoiced. The level of the
    source is kept (by RMS)."""
    a = analyse(x, sr)
    f0 = np.where(a["f0"] > 0, a["f0"] * 2.0 ** (semitones / 12.0), 0.0)
    y = synth(np.clip(f0, 0.0, sr / 4), warp(a["sp"], ratio), warp(a["ap"], ratio), sr, len(x))
    r0, r1 = float(np.sqrt(np.mean(x ** 2))), float(np.sqrt(np.mean(y ** 2)))
    return y * (r0 / r1) if r1 > 0 else y
