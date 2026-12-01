"""Synthetic test material for the repair tests: a sung-like voice with phrases, breaths and sibilants, and the
damage each repair stage is meant to undo, each made the way the real fault arises, so the right answer is known."""
from __future__ import annotations

import math

import numpy as np

SR = 44100
FORMANTS = ((650, 90, 1.0), (1100, 110, 0.5), (2600, 160, 0.25), (3400, 200, 0.15))


def _envelope(f: np.ndarray) -> np.ndarray:
    e = np.zeros_like(f, dtype=float)
    for fc, bw, a in FORMANTS:
        e += a / (1 + ((f - fc) / bw) ** 2)
    return e + 0.01 / (1 + (f / 4000) ** 2)


def note(dur: float, f0: float, sr: int = SR, seed: int = 0, vibrato: float = 0.3) -> np.ndarray:
    """A voiced note: harmonics of f0 (5.5 Hz vibrato of `vibrato` semitones) shaped by fixed formants."""
    rng = np.random.default_rng(seed)
    n = int(dur * sr)
    t = np.arange(n) / sr
    inst = f0 * 2 ** (vibrato / 12 * np.sin(2 * np.pi * 5.5 * t + rng.uniform(0, 6)))
    ph = 2 * np.pi * np.cumsum(inst) / sr
    y = np.zeros(n)
    for h in range(1, int(9000 / f0)):
        y += math.sqrt(_envelope(np.array([h * f0]))[0]) * np.sin(h * ph + rng.uniform(0, 6)) / h ** 0.3
    att = np.minimum(1, t / 0.04) * np.minimum(1, (dur - t) / 0.08)
    return y / np.max(np.abs(y)) * att


def noise_burst(dur: float, lo: float, hi: float, sr: int = SR, seed: int = 1) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = int(dur * sr)
    X = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / sr)
    X[(f < lo) | (f > hi)] = 0
    y = np.fft.irfft(X, n)
    t = np.arange(n) / n
    return y / (np.max(np.abs(y)) + 1e-12) * np.sin(np.pi * t) ** 2


def voice(sr: int = SR, seed: int = 0, levels_db=(0, 0, 0, 0), breaths: bool = True, sibilants: bool = True
          ) -> tuple[np.ndarray, dict]:
    """Four phrases of three notes, a breath before phrases 2-4, an 's' at the end of phrases 1 and 3; 0.25 s of
    silence at the start. Returns the signal (peak about -6 dBFS) and where everything is (seconds)."""
    rng = np.random.default_rng(seed)
    parts, t, where = [np.zeros(int(0.25 * sr))], 0.25, {"phrases": [], "breaths": [], "sibilants": []}
    for p in range(4):
        if breaths and p:
            b = noise_burst(0.35, 700, 3500, sr, seed + 10 + p) * 0.03
            parts += [b, np.zeros(int(0.1 * sr))]
            where["breaths"].append((t, t + 0.35))
            t += 0.45
        start = t
        for k in range(3):
            d = 0.55 + 0.1 * k
            parts.append(note(d, 196 * 2 ** (rng.integers(0, 7) / 12), sr, seed + p * 3 + k) * 0.5 * 10 ** (levels_db[p] / 20))
            t += d
        if sibilants and p in (0, 2):
            parts.append(noise_burst(0.15, 4500, 10000, sr, seed + 30 + p) * 0.12)
            t += 0.15
        where["phrases"].append((start, t))
        parts.append(np.zeros(int(0.5 * sr)))
        t += 0.5
    return np.concatenate(parts), where


def resonate(x: np.ndarray, fc: float, gain_db: float, q: float, sr: int = SR) -> np.ndarray:
    """A narrow peak in the spectrum (a ringing mic or room mode)."""
    n = x.size
    f = np.fft.rfftfreq(n, 1 / sr)
    bw = fc / q
    g = 1 + (10 ** (gain_db / 20) - 1) / (1 + ((f - fc) / (bw / 2)) ** 2)
    return np.fft.irfft(np.fft.rfft(x) * g, n)


def reverb_ir(rt60: float, sr: int = SR, seed: int = 5) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = int(rt60 * 1.2 * sr)
    t = np.arange(n) / sr
    ir = rng.standard_normal(n) * np.exp(-3 * math.log(10) * t / rt60) * 0.25
    ir[0] = 1.0
    return ir
