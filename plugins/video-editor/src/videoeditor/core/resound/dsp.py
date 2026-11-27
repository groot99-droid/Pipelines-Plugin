"""The signal processing behind `ve resound`, in numpy: STFT, features, onsets, HPSS, band masks, and the stress
operations (stretch, freeze, pitch, crush, reverse, granulate, cross-synthesis). Everything that draws random
numbers takes a numpy Generator, so a render is the same every time."""
from __future__ import annotations

import math

import numpy as np

N_FFT = 2048
HOP = 512
BANDS_HZ = (20, 150, 400, 1000, 2500, 6000)        # the edges of the fixed feature bands (the last runs to Nyquist)


class DSPError(Exception):
    pass


# ── the short-time Fourier transform ─────────────────────────────────────────

def _win(n: int) -> np.ndarray:
    return np.hanning(n + 1)[:-1]                   # periodic Hann: sums to a constant at 75 % overlap


def stft(x: np.ndarray, n_fft: int = N_FFT, hop: int = HOP) -> np.ndarray:
    """(frames, bins) complex spectrum. The signal is padded by n_fft/2 on each side, so frame k is centred on
    sample k*hop."""
    x = np.asarray(x, dtype=float)
    pad = n_fft // 2
    xp = np.concatenate([np.zeros(pad), x, np.zeros(pad + n_fft)])
    n_frames = 1 + max(0, (len(x) + pad * 2 - n_fft) // hop) + 1
    idx = np.arange(n_fft)[None, :] + hop * np.arange(n_frames)[:, None]
    return np.fft.rfft(xp[idx] * _win(n_fft)[None, :], axis=1)


def istft(X: np.ndarray, length: int | None = None, n_fft: int = N_FFT, hop: int = HOP) -> np.ndarray:
    """Weighted overlap-add, the inverse of stft() to rounding error."""
    frames = np.fft.irfft(X, n_fft, axis=1) * _win(n_fft)[None, :]
    n = hop * (X.shape[0] - 1) + n_fft
    y = np.zeros(n)
    wsum = np.zeros(n)
    w2 = _win(n_fft) ** 2
    for k in range(X.shape[0]):
        y[k * hop:k * hop + n_fft] += frames[k]
        wsum[k * hop:k * hop + n_fft] += w2
    y = y / np.maximum(wsum, 1e-8 * w2.max())
    pad = n_fft // 2
    y = y[pad:]
    if length is not None:
        y = y[:length] if len(y) >= length else np.concatenate([y, np.zeros(length - len(y))])
    return y


def freqs(sr: int, n_fft: int = N_FFT) -> np.ndarray:
    return np.fft.rfftfreq(n_fft, 1.0 / sr)


# ── features ─────────────────────────────────────────────────────────────────

def frame_features(x: np.ndarray, sr: int, hop: int = HOP) -> dict[str, np.ndarray]:
    """Per frame: rms (dBFS), spectral centroid (Hz: brightness), flatness (0 tonal .. 1 noise), onset strength
    (half-wave rectified spectral flux, normalised to the sound's own maximum) and the energy (dB) in each of
    the fixed bands. Frame k is centred on k*hop/sr seconds."""
    X = stft(x, hop=hop)
    P = np.abs(X) ** 2
    f = freqs(sr)
    tot = P.sum(axis=1)
    pad = N_FFT // 2
    xp = np.concatenate([np.zeros(pad), np.asarray(x, float), np.zeros(pad + N_FFT)])
    idx = np.arange(N_FFT)[None, :] + hop * np.arange(X.shape[0])[:, None]
    w = _win(N_FFT)
    rms = np.sqrt(np.mean((xp[idx] * w) ** 2, axis=1) / np.mean(w ** 2))
    with np.errstate(divide="ignore", invalid="ignore"):
        centroid = np.where(tot > 1e-12, (P * f[None, :]).sum(axis=1) / tot, 0.0)
        flat = np.where(tot > 1e-12,
                        np.exp(np.mean(np.log(P + 1e-12), axis=1)) / (np.mean(P, axis=1) + 1e-12), 0.0)
    mag = np.log1p(100.0 * np.abs(X))
    flux = np.concatenate([[0.0], np.maximum(mag[1:] - mag[:-1], 0.0).sum(axis=1)])
    flux = flux / (flux.max() or 1.0)
    edges = list(BANDS_HZ) + [sr / 2 + 1]
    bands = np.stack([10 * np.log10(P[:, (f >= lo) & (f < hi)].sum(axis=1) + 1e-12)
                      for lo, hi in zip(edges, edges[1:])], axis=1)
    return {"t": np.arange(X.shape[0]) * hop / sr, "rms_db": 20 * np.log10(np.maximum(rms, 1e-9)),
            "centroid_hz": centroid, "flatness": np.clip(flat, 0, 1), "onset": flux, "bands_db": bands}


def summarise(feat: dict) -> dict:
    """The mean features of a stretch of sound, over its frames louder than 40 dB below its peak."""
    loud = feat["rms_db"] > feat["rms_db"].max() - 40 if feat["rms_db"].size else np.array([], bool)
    if not loud.any():
        return {"rms_db": None, "centroid_hz": None, "flatness": None, "onset_max": None}
    return {"rms_db": round(float(20 * np.log10(np.sqrt(np.mean(10 ** (feat["rms_db"][loud] / 10))))), 1),
            "centroid_hz": round(float(np.median(feat["centroid_hz"][loud]))),
            "flatness": float(f"{float(np.median(feat['flatness'][loud])):.3g}"),
            "onset_max": round(float(feat["onset"].max()), 3),
            "bands_db": [round(float(v), 1) for v in np.median(feat["bands_db"][loud], axis=0)]}


def onsets(feat: dict, threshold: float = 0.3, gap_s: float = 0.08, limit: int = 40) -> list[float]:
    """Peaks of the onset strength above `threshold` (of the maximum), at least `gap_s` apart. Used when no
    onsets are handed in from elsewhere."""
    o, t = feat["onset"], feat["t"]
    found = []
    for k in range(1, len(o) - 1):
        if o[k] >= threshold and o[k] >= o[k - 1] and o[k] > o[k + 1] and feat["rms_db"][k] > -60:
            if not found or t[k] - found[-1] >= gap_s:
                found.append(round(float(t[k]), 3))
                if len(found) >= limit:
                    break
    return found


def level_curve(x: np.ndarray, sr: int, hop_s: float = 0.005) -> tuple[np.ndarray, float]:
    """RMS level in dBFS every `hop_s` seconds over 10 ms windows."""
    hop = max(1, int(sr * hop_s))
    win = max(hop, int(sr * 0.01))
    n = max(1, 1 + (len(x) - win) // hop)
    sq = np.concatenate([[0.0], np.cumsum(x.astype(float) ** 2)])
    starts = np.arange(n) * hop
    ends = np.minimum(starts + win, len(x))
    ms = (sq[ends] - sq[starts]) / np.maximum(ends - starts, 1)
    return 10 * np.log10(np.maximum(ms, 1e-14)), hop / sr


def segment(x: np.ndarray, sr: int, onset_times: list[float], floor_db: float = -60.0,
            limit: int = 12) -> list[dict]:
    """Hit, body and tail for each onset. The hit runs from the onset (less 5 ms) until the level falls 6 dB
    below the segment's peak (20 to 200 ms after the onset); the tail starts where it falls 24 dB below the peak
    and runs to the next onset or to where the level sinks under `floor_db`; the body lies between."""
    lev, hop_s = level_curve(x, sr)
    dur = len(x) / sr
    starts = sorted({max(0.0, round(t, 4)) for t in onset_times if 0 <= t < dur}) or [0.0]
    if starts[0] > 0.05 and lev[: int(starts[0] / hop_s)].max(initial=-200) > lev.max() - 20:
        starts.insert(0, 0.0)                                         # sound before the first onset
    segs = []
    for i, s in enumerate(starts[:limit]):
        e = starts[i + 1] if i + 1 < len(starts) else dur
        a, b = int(s / hop_s), max(int(s / hop_s) + 1, int(e / hop_s))
        seg = lev[a:b]
        if seg.size == 0:
            continue
        pk = int(np.argmax(seg))
        peak = float(seg[pk])
        if peak < floor_db:
            continue
        after = seg[pk:]
        drop6 = np.nonzero(after < peak - 6)[0]
        hit_end = s + (pk + (drop6[0] if drop6.size else len(after))) * hop_s
        hit_end = min(max(hit_end, s + 0.02), s + 0.2, e)
        drop24 = np.nonzero(after < peak - 24)[0]
        tail_start = s + (pk + drop24[0]) * hop_s if drop24.size else s + 0.7 * (e - s)
        tail_start = min(max(tail_start, hit_end), e)
        alive = np.nonzero(seg > floor_db)[0]
        end = min(e, s + (alive[-1] + 2) * hop_s) if alive.size else e
        tail_start = min(tail_start, end)
        hit_start = max(0.0, s - 0.005)
        segs.append({"onset": round(s, 3), "peak_db": round(peak, 1),
                     "hit": [round(hit_start, 3), round(hit_end, 3)],
                     "body": [round(hit_end, 3), round(tail_start, 3)],
                     "tail": [round(tail_start, 3), round(end, 3)]})
    return segs


def energy_bands(x: np.ndarray, sr: int, n: int = 4, lo_hz: float = 30.0) -> list[list[float]]:
    """`n` bands, each holding an equal share of the sound's energy, split on a log-frequency axis. Where the
    sound actually has its energy decides where the cuts go."""
    P = (np.abs(stft(x)) ** 2).sum(axis=0)
    f = freqs(sr)
    keep = f >= lo_hz
    f, P = f[keep], P[keep]
    c = np.cumsum(P)
    if c[-1] <= 0:
        return [[lo_hz, sr / 2]]
    c = c / c[-1]
    edges = [lo_hz]
    for q in np.arange(1, n) / n:
        e = float(f[min(len(f) - 1, int(np.searchsorted(c, q)))])
        edges.append(max(e, edges[-1] * 2 ** (1 / 6)))               # at least a sixth of an octave wide
    edges = [e for e in edges if e < sr / 2 * 0.95] + [sr / 2]
    return [[round(a, 1), round(b, 1)] for a, b in zip(edges, edges[1:])]


def regions(x: np.ndarray, sr: int, n: int = 4, below_db: float = 24.0) -> list[dict]:
    """The `n` loudest time x frequency blobs: cells of 50 ms by a third of an octave within `below_db` of the
    loudest cell, joined where they touch, returned as rectangles with their energy share. When everything
    joins into fewer than `n` blobs, the threshold tightens (6 dB at a time, down to 6 dB) to pull them apart."""
    best = []
    for th in np.arange(below_db, 5.0, -6.0):
        got = _regions(x, sr, n, float(th))
        if len(got) > len(best):
            best = got
        if len(got) >= n:
            break
    return best


def _regions(x: np.ndarray, sr: int, n: int, below_db: float) -> list[dict]:
    X = np.abs(stft(x)) ** 2
    f = freqs(sr)
    hop_t = HOP / sr
    tcell = max(1, int(round(0.05 / hop_t)))
    edges = 31.25 * 2.0 ** (np.arange(0, 40) / 3.0)
    edges = edges[edges < sr / 2]
    nt = max(1, X.shape[0] // tcell)
    grid = np.zeros((nt, len(edges) - 1))
    for j, (a, b) in enumerate(zip(edges, edges[1:])):
        cols = (f >= a) & (f < b)
        if cols.any():
            band = X[: nt * tcell, cols].sum(axis=1)
            grid[:, j] = band.reshape(nt, tcell).sum(axis=1)
    gdb = 10 * np.log10(grid + 1e-14)
    on = gdb > gdb.max() - below_db
    label = np.zeros(on.shape, int)
    blobs = []
    for i0 in range(on.shape[0]):
        for j0 in range(on.shape[1]):
            if not on[i0, j0] or label[i0, j0]:
                continue
            stack, cells = [(i0, j0)], []
            label[i0, j0] = len(blobs) + 1
            while stack:
                i, j = stack.pop()
                cells.append((i, j))
                for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    a, b = i + di, j + dj
                    if 0 <= a < on.shape[0] and 0 <= b < on.shape[1] and on[a, b] and not label[a, b]:
                        label[a, b] = len(blobs) + 1
                        stack.append((a, b))
            ii = [c[0] for c in cells]
            jj = [c[1] for c in cells]
            e = float(sum(grid[c] for c in cells))
            blobs.append({"t": [round(min(ii) * tcell * hop_t, 3), round((max(ii) + 1) * tcell * hop_t, 3)],
                          "band": [round(float(edges[min(jj)]), 1), round(float(edges[max(jj) + 1]), 1)],
                          "energy": e})
    total = sum(b["energy"] for b in blobs) or 1.0
    blobs.sort(key=lambda b: -b["energy"])
    for b in blobs:
        b["share"] = round(b.pop("energy") / total, 3)
    return blobs[:n]


# ── layers ───────────────────────────────────────────────────────────────────

def _median_filter(S: np.ndarray, k: int, axis: int) -> np.ndarray:
    """Median over a window of `k` along one axis, edges padded by reflection, in chunks to bound memory."""
    from numpy.lib.stride_tricks import sliding_window_view

    pad = [(0, 0), (0, 0)]
    pad[axis] = (k // 2, k // 2)
    Sp = np.pad(S, pad, mode="reflect")
    out = np.empty_like(S)
    other = 1 - axis
    step = max(1, int(2e7 // (k * S.shape[axis] * 8)))
    for a in range(0, S.shape[other], step):
        sl = [slice(None), slice(None)]
        sl[other] = slice(a, a + step)
        block = Sp[tuple(sl)]
        win = sliding_window_view(block, k, axis=axis)
        out[tuple(sl)] = np.median(win, axis=-1)
    return out


def hpss(x: np.ndarray, kernel: int = 17, power: float = 2.0) -> tuple[np.ndarray, np.ndarray]:
    """Harmonic / percussive separation by median filtering (Fitzgerald 2010): a median along time keeps
    steady partials, a median along frequency keeps broadband clicks; soft (Wiener) masks split the spectrum.
    The two parts sum back to the input."""
    X = stft(x)
    S = np.abs(X)
    H = _median_filter(S, kernel, axis=0)
    Pm = _median_filter(S, kernel, axis=1)
    Hp, Pp = H ** power, Pm ** power
    den = Hp + Pp + 1e-20
    return istft(X * (Hp / den), len(x)), istft(X * (Pp / den), len(x))


def band_mask(f: np.ndarray, lo: float | None, hi: float | None, edge_oct: float = 1 / 12) -> np.ndarray:
    """1 inside [lo, hi] Hz, 0 outside, with raised-cosine shoulders `edge_oct` octaves wide."""
    m = np.ones_like(f)
    lf = np.log2(np.maximum(f, 1.0))
    if lo and lo > 0:
        d = (lf - math.log2(lo)) / edge_oct
        m *= np.clip(0.5 + 0.5 * np.sin(np.clip(d, -0.5, 0.5) * math.pi), 0, 1)
    if hi:
        d = (math.log2(hi) - lf) / edge_oct
        m *= np.clip(0.5 + 0.5 * np.sin(np.clip(d, -0.5, 0.5) * math.pi), 0, 1)
    return m


def band(x: np.ndarray, sr: int, lo: float | None, hi: float | None) -> np.ndarray:
    X = stft(x)
    return istft(X * band_mask(freqs(sr), lo, hi)[None, :], len(x))


# ── the stress operations ────────────────────────────────────────────────────

def fade(x: np.ndarray, sr: int, fade_in: float = 0.002, fade_out: float = 0.002) -> np.ndarray:
    y = x.copy()
    a, b = min(len(y), int(fade_in * sr)), min(len(y), int(fade_out * sr))
    if a > 0:
        y[:a] *= np.sin(np.linspace(0, math.pi / 2, a)) ** 2
    if b > 0:
        y[len(y) - b:] *= np.cos(np.linspace(0, math.pi / 2, b)) ** 2
    return y


def resample(x: np.ndarray, n_out: int) -> np.ndarray:
    """Band-limited resampling to `n_out` samples (FFT zero-pad or truncate)."""
    n = len(x)
    if n_out == n or n == 0:
        return x.copy()
    if n_out <= 0:
        return np.zeros(0)
    X = np.fft.rfft(x)
    m = n_out // 2 + 1
    Y = np.zeros(m, complex)
    k = min(m, len(X))
    Y[:k] = X[:k]
    return np.fft.irfft(Y, n_out) * (n_out / n)


def stretch_pv(x: np.ndarray, factor: float) -> np.ndarray:
    """Phase-vocoder time stretch by `factor` (2 = twice as long), pitch kept. Fine up to about 3x; beyond, the
    phases smear (use stretch_paul)."""
    if factor <= 0:
        raise DSPError("stretch factor must be > 0")
    X = stft(x)
    n_in = X.shape[0]
    steps = np.arange(0, n_in - 1, 1.0 / factor)
    mag = np.abs(X)
    ph = np.angle(X)
    omega = 2 * np.pi * HOP * np.arange(X.shape[1]) / N_FFT
    out = np.zeros((len(steps), X.shape[1]), complex)
    acc = ph[0].copy()
    for i, s in enumerate(steps):
        k = int(s)
        frac = s - k
        m = (1 - frac) * mag[k] + frac * mag[min(k + 1, n_in - 1)]
        out[i] = m * np.exp(1j * acc)
        dphi = ph[min(k + 1, n_in - 1)] - ph[k] - omega
        dphi -= 2 * np.pi * np.round(dphi / (2 * np.pi))
        acc = acc + omega + dphi
    return istft(out, int(round(len(x) * factor)))


def stretch_paul(x: np.ndarray, sr: int, factor: float, rng, window_s: float = 0.25) -> np.ndarray:
    """PaulStretch (Nasca 2006): long windows, every phase randomised. For extreme stretches (8x, 50x, 500x): the
    sound turns into a slowly moving texture with its spectrum kept."""
    n = max(256, int(window_s * sr) // 2 * 2)
    win = (1 - np.linspace(-1, 1, n) ** 2) ** 1.25
    hop_out = n // 4
    hop_in = hop_out / factor
    xp = np.concatenate([np.zeros(n // 2), x, np.zeros(n)])
    n_out = int(len(x) * factor) + n
    y = np.zeros(n_out + n)
    pos, o = 0.0, 0
    while pos < len(x) + n // 2 and o + n <= len(y):
        p = int(pos)
        frame = xp[p:p + n] * win
        F = np.fft.rfft(frame)
        F = np.abs(F) * np.exp(2j * np.pi * rng.random(F.shape))
        y[o:o + n] += np.fft.irfft(F, n) * win
        pos += hop_in
        o += hop_out
    y = y[n // 2: n // 2 + int(len(x) * factor)]
    peak_in = float(np.max(np.abs(x))) if len(x) else 0.0
    peak_out = float(np.max(np.abs(y))) if len(y) else 0.0
    return y * (peak_in / peak_out) if peak_out > 0 else y


def freeze(x: np.ndarray, sr: int, at: float, length: float, rng) -> np.ndarray:
    """Hold the spectrum around `at` seconds (three frames averaged) for `length` seconds: a drone with that
    moment's colour, new random phases every frame."""
    X = stft(x)
    k = int(round(at * sr / HOP))
    k = min(max(k, 0), X.shape[0] - 1)
    mag = np.abs(X[max(0, k - 1):k + 2]).mean(axis=0)
    n_frames = int(length * sr / HOP) + 4
    ph = 2 * np.pi * rng.random((n_frames, mag.size))
    y = istft(mag[None, :] * np.exp(1j * ph), int(length * sr))
    return fade(y, sr, 0.05, 0.2)


def pitch(x: np.ndarray, semitones: float, sr: int, rng=None, method: str = "auto") -> np.ndarray:
    """Shift by `semitones` and keep the length: stretch by the pitch ratio, then resample back. Far beyond
    an octave the result stops sounding like the source; that is the point."""
    r = 2.0 ** (semitones / 12.0)
    if method == "paul" or (method == "auto" and r >= 3.0 and rng is not None):
        y = stretch_paul(x, sr, r, rng)
    else:
        y = stretch_pv(x, r)
    return resample(y, len(x))


def crush(x: np.ndarray, sr: int, bits: float | None = None, rate: float | None = None) -> np.ndarray:
    """Fewer bits (quantise to 2**bits levels) and a lower sample rate (sample and hold at `rate` Hz, no
    anti-alias filter: the aliasing is the sound)."""
    y = x.copy()
    if rate:
        if rate <= 0:
            raise DSPError("crush rate must be > 0")
        idx = np.floor(np.floor(np.arange(len(y)) * rate / sr) * sr / rate).astype(int)
        y = y[np.minimum(idx, len(y) - 1)]
    if bits:
        q = 2.0 ** (max(1.0, float(bits)) - 1)
        y = np.round(y * q) / q
    return y


def granulate(x: np.ndarray, sr: int, rng, grain_ms: float = 40.0, density: float = 80.0,
              length: float | None = None, scan: tuple[float, float] = (0.0, 1.0), spread: float = 0.05,
              pitch_jitter: float = 0.0, reverse_prob: float = 0.0) -> np.ndarray:
    """Tiny Hann-windowed grains, `density` per second, read from a position that scans across the source from
    scan[0] to scan[1] (fractions of its length) with `spread` seconds of jitter; each grain can be pitched by
    up to +-`pitch_jitter` semitones and reversed with probability `reverse_prob`."""
    if len(x) < 8:
        return x.copy()
    g = max(8, int(grain_ms * sr / 1000))
    length = length if length else len(x) / sr
    n_out = int(length * sr)
    y = np.zeros(n_out + 2 * g)
    n_grains = max(1, int(density * length))
    times = np.sort(rng.random(n_grains)) * length
    win = np.hanning(g)
    for t in times:
        frac = t / length
        centre = (scan[0] + (scan[1] - scan[0]) * frac) * len(x) / sr + rng.normal(0, spread)
        a = int(np.clip(centre * sr - g / 2, 0, max(0, len(x) - g)))
        grain = x[a:a + g]
        if len(grain) < g:
            grain = np.concatenate([grain, np.zeros(g - len(grain))])
        if pitch_jitter:
            r = 2.0 ** (rng.uniform(-pitch_jitter, pitch_jitter) / 12.0)
            src = x[a:a + int(g * r) + 1]
            if len(src) > 8:
                grain = resample(src, g)
                if len(grain) < g:
                    grain = np.concatenate([grain, np.zeros(g - len(grain))])
        if reverse_prob and rng.random() < reverse_prob:
            grain = grain[::-1]
        o = int(t * sr)
        y[o:o + g] += grain * win
    y = y[:n_out]
    overlap = density * g / sr                                         # grains sounding at once, on average
    return y / max(1.0, math.sqrt(overlap))


def spectral_envelope(X: np.ndarray, lifter: int = 40) -> np.ndarray:
    """Smoothed log-magnitude per frame (cepstral liftering): the shape of the spectrum without its fine
    harmonic or noise structure."""
    logm = np.log(np.abs(X) + 1e-9)
    n = 2 * (X.shape[1] - 1)
    cep = np.fft.irfft(logm, n, axis=1)
    cep[:, lifter:n - lifter] = 0.0
    return np.fft.rfft(cep, n, axis=1).real


def cross(carrier: np.ndarray, modulator: np.ndarray, amount: float = 1.0, lifter: int = 40) -> np.ndarray:
    """The modulator's spectral envelope on the carrier: the carrier's fine structure (its pitch, or its noise)
    is whitened by its own envelope and coloured by the modulator's, frame by frame; the modulator is
    time-scaled to the carrier's length."""
    Xc = stft(carrier)
    Xm = stft(modulator)
    if Xm.shape[0] < 2 or Xc.shape[0] < 2:
        return carrier.copy()
    Ec = spectral_envelope(Xc, lifter)
    Em = spectral_envelope(Xm, lifter)
    pos = np.linspace(0, Xm.shape[0] - 1, Xc.shape[0])
    k = np.floor(pos).astype(int)
    fr = (pos - k)[:, None]
    Em_t = (1 - fr) * Em[k] + fr * Em[np.minimum(k + 1, Xm.shape[0] - 1)]
    gain = np.exp(amount * (Em_t - Ec))
    y = istft(Xc * gain, len(carrier))
    pc, py = np.max(np.abs(carrier)), np.max(np.abs(y))
    return y * (pc / py) if py > 0 else y


# ── ops added for hyperpop: glide, stutter, filter sweep ─────────────────────

def _ramp(n: int, sr: int, start: float, time: float | None, curve: str) -> np.ndarray:
    """0 before `start`, rising to 1 over `time` seconds (the rest of the sound if None), then held.
    curve: linear, exp (fast then slow: most of the move early, like an 808 slide) or log (slow then fast)."""
    t = np.arange(n) / sr
    dur = (n / sr - start) if time is None else time
    u = np.clip((t - start) / max(dur, 1e-6), 0.0, 1.0)
    if curve == "exp":
        return 1.0 - (1.0 - u) ** 3
    if curve == "log":
        return u ** 3
    if curve == "linear":
        return u
    raise DSPError("curve is linear, exp or log")


def glide(x: np.ndarray, sr: int, to: float, frm: float = 0.0, start: float = 0.0, time: float | None = None,
          curve: str = "exp") -> np.ndarray:
    """A pitch slide, played the way a sampler plays it: the sound is read at a rate that moves from `frm` to
    `to` semitones, so the pitch and the speed move together (a slide up shortens what is left, a slide down
    lengthens it). For an 808, slice a long tail. Linear interpolation between samples."""
    n = len(x)
    if n < 2:
        return x.copy()
    est = int(n * 2 ** (-min(frm, to) / 12.0)) + 2                  # the longest the result can be
    st = frm + (to - frm) * _ramp(est, sr, start, time, curve)
    pos = np.concatenate([[0.0], np.cumsum(2.0 ** (st / 12.0))[:-1]])
    pos = pos[pos < n - 1]
    k = pos.astype(int)
    fr = pos - k
    return (1 - fr) * x[k] + fr * x[k + 1]


def stutter(x: np.ndarray, sr: int, rate: float, times: int, length: float | None = None, start: float = 0.0,
            shrink: float = 0.0, gain_step_db: float = 0.0, pitch_step: float = 0.0) -> np.ndarray:
    """A slice repeated: a grain of `length` s (default one period) taken at `start`, played `times` times at
    `rate` repeats per second. `shrink` (0..0.9) makes each repeat and the gap before the next that much shorter
    than the last, so the roll speeds up; `gain_step_db` and `pitch_step` (semitones) change each repeat."""
    if rate <= 0 or times < 1:
        raise DSPError("stutter needs rate > 0 and times >= 1")
    if not 0.0 <= shrink <= 0.9:
        raise DSPError("stutter shrink is 0 to 0.9")
    period = 1.0 / rate
    a = int(max(0.0, start) * sr)
    base = x[a: a + int((length or period) * sr)]
    if len(base) < 16:
        raise DSPError("stutter: the grain is empty (start is past the end?)")
    hits, at, p = [], 0.0, period
    for k in range(times):
        g = base[: max(16, int(min(len(base), p * sr)))]
        if pitch_step:
            g = pitch(g, pitch_step * k, sr)
        g = fade(g * 10 ** (gain_step_db * k / 20), sr, 0.001, min(0.004, len(g) / sr / 4))
        hits.append((int(at * sr), g))
        at += p
        p *= (1.0 - shrink)
    n = max(i + len(g) for i, g in hits)
    out = np.zeros(n)
    for i, g in hits:
        out[i: i + len(g)] += g
    return out


def filter_sweep(x: np.ndarray, sr: int, kind: str, frm: float, to: float, q: float = 4.0, start: float = 0.0,
                 time: float | None = None, curve: str = "linear", poles: int = 4) -> np.ndarray:
    """A resonant low-pass or high-pass whose cutoff moves from `frm` to `to` Hz (on a log-frequency scale)
    over `time` seconds from `start`. Applied per STFT frame as the magnitude of an analog 2-pole section with
    resonance `q`, squared for 4 poles; the resonant peak rides on the cutoff."""
    if kind not in ("lowpass", "highpass"):
        raise DSPError("filter_sweep kind is lowpass or highpass")
    X = stft(x)
    f = freqs(sr)
    nf = X.shape[0]
    hop_s = HOP / sr
    t = np.arange(nf) * hop_s
    dur = (len(x) / sr - start) if time is None else time
    u = np.clip((t - start) / max(dur, 1e-6), 0.0, 1.0)
    u = {"linear": u, "exp": 1 - (1 - u) ** 3, "log": u ** 3}.get(curve)
    if u is None:
        raise DSPError("curve is linear, exp or log")
    fc = np.exp(np.log(frm) + (np.log(to) - np.log(frm)) * u)[:, None]
    w = np.maximum(f[None, :], 1e-3) / fc
    if kind == "highpass":
        w = 1.0 / w
    h = 1.0 / np.sqrt((1 - w ** 2) ** 2 + (w / q) ** 2)
    if poles == 4:
        h = h * (1.0 / np.sqrt((1 - w ** 2) ** 2 + (w / 0.707) ** 2))
    return istft(X * h, len(x))
