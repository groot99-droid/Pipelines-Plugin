"""Shared numpy processors for `ve vocal` and `ve mix`: zero-phase EQ curves applied in the frequency domain,
envelope followers and compressors run at a 1 ms block rate, saturation with oversampling, a true-peak limiter,
and the meters (BS.1770 integrated loudness, true peak by 4x oversampling, L/R correlation).

Everything is deterministic and needs only numpy. The filters are magnitude curves (no phase), so they do not
smear transients the way a long IIR would, and they are exact at the frequencies they name. Loudness follows
ITU-R BS.1770-4 (K-weighting, 400 ms blocks, absolute and relative gates); the K-weighting is applied as its
magnitude response, which is all that matters for energy. The tests check it against ffmpeg's ebur128."""
from __future__ import annotations

import math

import numpy as np

BLOCK_S = 0.001


class MixError(Exception):
    pass


def db(x: float) -> float | None:
    return round(20 * math.log10(x), 2) if x > 1e-12 else None


def undb(d: float) -> float:
    return 10.0 ** (d / 20.0)


# ── frequency-domain curves ──────────────────────────────────────────────────

def _fq(n: int, sr: int) -> np.ndarray:
    return np.fft.rfftfreq(n, 1.0 / sr)


def apply_curve(x: np.ndarray, sr: int, gain) -> np.ndarray:
    """Multiply the spectrum of `x` (1-D, or (n, channels)) by gain(f), a real magnitude curve. Zero phase."""
    x = np.asarray(x, dtype=float)
    n = x.shape[0]
    if n == 0:
        return x.copy()
    nfft = 1 << (n + 2048).bit_length()          # padding keeps the circular wrap far from the signal
    g = gain(_fq(nfft, sr))
    if x.ndim == 1:
        return np.fft.irfft(np.fft.rfft(x, nfft) * g, nfft)[:n]
    return np.stack([np.fft.irfft(np.fft.rfft(x[:, c], nfft) * g, nfft)[:n] for c in range(x.shape[1])], axis=1)


def highpass_curve(fc: float, order: int = 4):
    return lambda f: 1.0 / np.sqrt(1.0 + (fc / np.maximum(f, 1e-6)) ** (2 * order))


def lowpass_curve(fc: float, order: int = 4):
    return lambda f: 1.0 / np.sqrt(1.0 + (np.maximum(f, 0.0) / fc) ** (2 * order))


def peak_curve(fc: float, gain_db: float, q: float = 1.0):
    """A bell: the magnitude of the analog peaking EQ the RBJ cookbook digitises,
    H(s) = (s^2 + s A/Q + 1) / (s^2 + s/(A Q) + 1) with s = j f/fc and A = 10^(gain/40): gain_db at fc."""
    A = 10.0 ** (gain_db / 40.0)

    def g(f):
        s = 1j * np.maximum(f, 0.0) / fc
        return np.abs((s * s + s * A / q + 1) / (s * s + s / (A * q) + 1))
    return g


def shelf_curve(fc: float, gain_db: float, high: bool = True, slope_oct: float = 1.0):
    """A shelf: 0 dB on one side, gain_db on the other, crossing half of it at fc over about `slope_oct` octaves."""
    def g(f):
        lf = np.log2(np.maximum(f, 1e-6) / fc) / max(slope_oct, 1e-3)
        s = 1.0 / (1.0 + np.exp(-4.0 * lf))
        return undb(gain_db * (s if high else 1.0 - s))
    return g


def k_weight_curve(f: np.ndarray) -> np.ndarray:
    """BS.1770 K-weighting magnitude: the high shelf (+4 dB above about 1.5 kHz) and the RLB high-pass at 38 Hz,
    from the standard's biquads evaluated at 48 kHz (accurate well below Nyquist at other rates)."""
    w = 2 * np.pi * np.minimum(f, 23999.0) / 48000.0
    z = np.exp(-1j * w)

    def biquad(b, a):
        return np.abs((b[0] + b[1] * z + b[2] * z * z) / (a[0] + a[1] * z + a[2] * z * z))
    shelf = biquad((1.53512485958697, -2.69169618940638, 1.19839281085285), (1.0, -1.69065929318241, 0.73248077421585))
    hp = biquad((1.0, -2.0, 1.0), (1.0, -1.99004745483398, 0.99007225036621))
    return shelf * hp


# ── meters ───────────────────────────────────────────────────────────────────

def _stereo(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=float)
    return x[:, None] if x.ndim == 1 else x


def loudness(x: np.ndarray, sr: int) -> float | None:
    """Integrated loudness in LUFS (BS.1770-4): K-weighted, 400 ms blocks with 75 % overlap, the -70 LUFS absolute
    gate and the -10 LU relative gate. None when the sound is shorter than one block or silent. Mono counts as
    one channel (as ffmpeg does)."""
    x = _stereo(x)
    n = x.shape[0]
    blk, hop = int(0.4 * sr), int(0.1 * sr)
    if n < blk:
        return None
    y = apply_curve(x, sr, k_weight_curve)
    sq = np.concatenate([np.zeros((1, y.shape[1])), np.cumsum(y ** 2, axis=0)])
    starts = np.arange(0, n - blk + 1, hop)
    ms = (sq[starts + blk] - sq[starts]) / blk                     # (blocks, channels) mean square
    z = ms.sum(axis=1)
    lk = -0.691 + 10 * np.log10(np.maximum(z, 1e-30))
    keep = lk > -70.0
    if not keep.any():
        return None
    rel = -0.691 + 10 * np.log10(z[keep].mean()) - 10.0
    keep &= lk > rel
    if not keep.any():
        return None
    return round(float(-0.691 + 10 * np.log10(z[keep].mean())), 2)


def oversample(x: np.ndarray, factor: int = 4) -> np.ndarray:
    """Band-limited upsampling by `factor`, in chunks so a long file stays small in memory."""
    x = _stereo(x)
    n = x.shape[0]
    chunk, pad = 1 << 16, 256
    out = np.zeros((n * factor, x.shape[1]))
    for a in range(0, n, chunk):
        lo, hi = max(0, a - pad), min(n, a + chunk + pad)
        seg = x[lo:hi]
        m = seg.shape[0]
        X = np.fft.rfft(seg, axis=0)
        Y = np.zeros((m * factor // 2 + 1, x.shape[1]), complex)
        Y[: X.shape[0]] = X
        up = np.fft.irfft(Y, m * factor, axis=0) * factor
        s = (a - lo) * factor
        take = min(chunk, n - a) * factor
        out[a * factor: a * factor + take] = up[s: s + take]
    return out


def true_peak(x: np.ndarray) -> float | None:
    """True peak in dBTP: the highest sample after 4x oversampling (BS.1770-4 Annex 2)."""
    if np.asarray(x).size == 0:
        return None
    return db(float(np.max(np.abs(oversample(x, 4)))))


def correlation(x: np.ndarray) -> float | None:
    x = _stereo(x)
    if x.shape[1] < 2:
        return 1.0
    l, r = x[:, 0], x[:, 1]
    den = math.sqrt(float(np.sum(l * l)) * float(np.sum(r * r)))
    return round(float(np.sum(l * r)) / den, 3) if den > 0 else None


def band_level(x: np.ndarray, sr: int, lo: float, hi: float, top: float = 0.05) -> dict:
    """Energy in a band, as dBFS RMS over the whole sound and over its loudest `top` share of 10 ms frames
    (where sibilants sit), and as the band's share of the total energy in dB."""
    x = _stereo(x).mean(axis=1)
    if x.size < 2048:
        return {"rms_db": None, "loudest_db": None, "share_db": None}
    f = _fq(x.size, sr)
    X = np.fft.rfft(x)
    m = (f >= lo) & (f <= hi)
    yb = np.fft.irfft(np.where(m, X, 0), x.size)
    hop = int(0.01 * sr)
    k = x.size // hop
    fr = (yb[: k * hop].reshape(k, hop) ** 2).mean(axis=1)
    loud = np.sort(fr)[-max(1, int(k * top)):]
    tot = float(np.sum(np.abs(X) ** 2))
    return {"rms_db": db(math.sqrt(float(np.mean(yb ** 2)))), "loudest_db": db(math.sqrt(float(loud.mean()))),
            "share_db": round(10 * math.log10(max(float(np.sum(np.abs(X[m]) ** 2)), 1e-30) / max(tot, 1e-30)), 2)}


def meters(x: np.ndarray, sr: int) -> dict:
    x = np.asarray(x, dtype=float)
    pk = float(np.max(np.abs(x))) if x.size else 0.0
    return {"seconds": round(x.shape[0] / sr, 3), "lufs": loudness(x, sr), "true_peak_db": true_peak(x),
            "sample_peak_db": db(pk), "clipped": int(np.sum(np.abs(x) >= 0.9999)),
            "correlation": correlation(x) if x.ndim == 2 else None}


# ── dynamics ─────────────────────────────────────────────────────────────────

def _blocks(x: np.ndarray, sr: int, mode: str) -> tuple[np.ndarray, int]:
    """Per 1 ms block: the peak or the RMS of the (channel-linked) signal."""
    a = np.abs(_stereo(x)).max(axis=1) if mode == "peak" else np.sqrt((_stereo(x) ** 2).mean(axis=1))
    b = max(1, int(round(BLOCK_S * sr)))
    k = -(-a.size // b)
    a = np.pad(a, (0, k * b - a.size))
    if mode == "peak":
        return a.reshape(k, b).max(axis=1), b
    return np.sqrt((a.reshape(k, b) ** 2).mean(axis=1)), b


def _smooth(level_db: np.ndarray, attack_ms: float, release_ms: float) -> np.ndarray:
    """A one-pole follower in dB: rises with the attack time constant, falls with the release."""
    aa = math.exp(-BLOCK_S * 1000.0 / max(attack_ms, 0.05))
    ar = math.exp(-BLOCK_S * 1000.0 / max(release_ms, 0.05))
    out = np.empty_like(level_db)
    acc = level_db[0] if level_db.size else 0.0
    for i, v in enumerate(level_db):
        c = aa if v > acc else ar
        acc = c * acc + (1 - c) * v
        out[i] = acc
    return out


def _to_samples(g_blocks: np.ndarray, b: int, n: int) -> np.ndarray:
    centres = (np.arange(g_blocks.size) + 0.5) * b
    return np.interp(np.arange(n), centres, g_blocks)


def compress(x: np.ndarray, sr: int, threshold_db: float, ratio: float, attack_ms: float, release_ms: float,
             knee_db: float = 6.0, makeup_db: float = 0.0, detect: str = "peak") -> tuple[np.ndarray, dict]:
    """A feed-forward compressor (soft knee, linked channels). Returns (output, report): the gain reduction's
    maximum, its mean over the blocks that were reduced at all, and the share of time it was reducing."""
    if ratio < 1:
        raise MixError("a compressor's ratio is 1 or more")
    lv, b = _blocks(x, sr, detect)
    ldb = 20 * np.log10(np.maximum(lv, 1e-9))
    env = _smooth(ldb, attack_ms, release_ms)
    over = env - threshold_db
    k = max(knee_db, 1e-6)
    gr = np.where(over <= -k / 2, 0.0,
                  np.where(over >= k / 2, over * (1 - 1 / ratio), (1 - 1 / ratio) * (over + k / 2) ** 2 / (2 * k)))
    g = undb(-gr + makeup_db)
    y = _stereo(x) * _to_samples(g, b, _stereo(x).shape[0])[:, None]
    active = gr > 0.1
    rep = {"max_gr_db": round(float(gr.max()), 2) if gr.size else 0.0,
           "mean_gr_db": round(float(gr[active].mean()), 2) if active.any() else 0.0,
           "reducing_share": round(float(active.mean()), 3) if gr.size else 0.0}
    return (y[:, 0] if np.asarray(x).ndim == 1 else y), rep


def gate(x: np.ndarray, sr: int, threshold_db: float, range_db: float = 20.0, attack_ms: float = 2.0,
         hold_ms: float = 60.0, release_ms: float = 120.0, hysteresis_db: float = 4.0) -> tuple[np.ndarray, dict]:
    """A noise gate: opens when the RMS goes above threshold_db, closes when it falls `hysteresis_db` below it
    and stays there longer than hold_ms; closed, the signal is turned down by range_db (not muted)."""
    lv, b = _blocks(x, sr, "rms")
    ldb = 20 * np.log10(np.maximum(lv, 1e-9))
    hold = int(hold_ms / 1000 / BLOCK_S)
    state, since = False, 0
    target = np.empty(ldb.size)
    for i, v in enumerate(ldb):
        if v > threshold_db:
            state, since = True, 0
        elif state and v < threshold_db - hysteresis_db:
            since += 1
            if since > hold:
                state = False
        target[i] = 0.0 if state else -range_db
    g = _smooth(target, release_ms, attack_ms)       # gain rises (opens) with the attack, falls with the release
    y = _stereo(x) * _to_samples(undb(g), b, _stereo(x).shape[0])[:, None]
    rep = {"closed_share": round(float((target < 0).mean()), 3) if target.size else 0.0}
    return (y[:, 0] if np.asarray(x).ndim == 1 else y), rep


def duck(x: np.ndarray, key: np.ndarray, sr: int, depth_db: float, threshold_db: float = -30.0,
         attack_ms: float = 5.0, release_ms: float = 120.0, ratio: float = 4.0) -> tuple[np.ndarray, dict]:
    """Sidechain ducking: `x` is turned down while `key` is loud (up to depth_db)."""
    lv, b = _blocks(key, sr, "rms")
    ldb = 20 * np.log10(np.maximum(lv, 1e-9))
    env = _smooth(ldb, attack_ms, release_ms)
    gr = np.clip((env - threshold_db) * (1 - 1 / ratio), 0.0, abs(depth_db))
    n = _stereo(x).shape[0]
    g = _to_samples(undb(-gr), b, n)
    g = np.pad(g, (0, max(0, n - g.size)), constant_values=1.0)[:n]
    y = _stereo(x) * g[:, None]
    active = gr > 0.1
    rep = {"max_db": round(float(gr.max()), 2) if gr.size else 0.0,
           "mean_db": round(float(gr[active].mean()), 2) if active.any() else 0.0,
           "ducking_share": round(float(active.mean()), 3) if gr.size else 0.0}
    return (y[:, 0] if np.asarray(x).ndim == 1 else y), rep


def limit(x: np.ndarray, sr: int, ceiling_db: float = -1.0, release_ms: float = 60.0,
          lookahead_ms: float = 1.5) -> tuple[np.ndarray, dict]:
    """A look-ahead brickwall limiter on the true peak: the gain needed to keep the 4x oversampled peak under
    the ceiling is found per 1 ms block, held across the look-ahead, released smoothly, and then any sample
    still over (between blocks) is caught by a final soft clip. Returns (output, report)."""
    x = _stereo(np.asarray(x, dtype=float))
    n = x.shape[0]
    cap = undb(ceiling_db) * 0.985                     # a little margin for the interpolation between blocks
    up = np.abs(oversample(x, 4)).max(axis=1).reshape(n, 4).max(axis=1)
    b = max(1, int(round(BLOCK_S * sr)))
    k = -(-n // b)
    pk = np.pad(up, (0, k * b - n)).reshape(k, b).max(axis=1)
    need = np.minimum(1.0, cap / np.maximum(pk, 1e-12))
    la = max(1, int(round(lookahead_ms / 1000 / BLOCK_S)))
    padded = np.pad(need, (0, la), constant_values=1.0)
    need = np.min(np.stack([padded[j: j + k] for j in range(la + 1)]), axis=0)   # act before the peak arrives
    ar = math.exp(-BLOCK_S * 1000.0 / release_ms)
    g = np.empty(k)
    acc = 1.0
    for i, v in enumerate(need):
        acc = v if v < acc else ar * acc + (1 - ar) * v
        g[i] = acc
    gs = np.minimum(_to_samples(g, b, n), np.repeat(need, b)[:n])
    y = x * gs[:, None]
    # Whatever the block gain missed: a soft clip just under the ceiling (rarely touches anything).
    c = undb(ceiling_db)
    knee = 0.9 * c
    a = np.abs(y)
    over = a > knee
    y[over] = np.sign(y[over]) * (knee + (c - knee) * np.tanh((a[over] - knee) / (c - knee)))
    grdb = -20 * np.log10(np.maximum(g, 1e-9))
    rep = {"max_gr_db": round(float(grdb.max()), 2), "limiting_share": round(float((grdb > 0.1).mean()), 3)}
    return (y[:, 0] if y.shape[1] == 1 and np.asarray(x).ndim == 1 else y), rep


# ── colour ───────────────────────────────────────────────────────────────────

SAT_MODES = ("warm", "tape", "crunch", "soft", "hard", "fold")


def shape(x: np.ndarray, mode: str, drive: float) -> np.ndarray:
    """The waveshapers: warm (tanh with a little asymmetry, so even harmonics), tape (a gentler arctan), crunch
    (tanh then a hard edge), soft (tanh), hard (hard clip at 1), fold (sine wavefolding: past 1 the wave folds
    back, the harder the drive the more folds)."""
    y = x * drive
    if mode == "warm":
        return np.tanh(y + 0.12 * y * y) - np.tanh(0.0)
    if mode == "tape":
        return (2 / np.pi) * np.arctan(y * 1.3)
    if mode == "crunch":
        return np.clip(np.tanh(1.5 * y) * 1.25, -1.0, 1.0)
    if mode == "soft":
        return np.tanh(y)
    if mode == "hard":
        return np.clip(y, -1.0, 1.0)
    if mode == "fold":
        return np.sin(np.pi / 2 * y)
    raise MixError(f"saturation mode is one of {', '.join(SAT_MODES)} (got {mode!r})")


def saturate(x: np.ndarray, sr: int, mode: str, drive_db: float, mix: float = 1.0, keep_level: bool = True) -> np.ndarray:
    """Waveshaping at 4x the sample rate (so the new harmonics above Nyquist do not fold back as noise), then
    down again; `mix` blends it with the dry signal; the result is matched to the input's RMS when keep_level."""
    x = np.asarray(x, dtype=float)
    if not 0.0 <= mix <= 1.0:
        raise MixError("saturation mix is between 0 and 1")
    if x.size == 0 or mix == 0.0:
        return x.copy()
    xs = _stereo(x)
    peak = max(float(np.max(np.abs(xs))), 1e-9)
    up = oversample(xs / peak, 4)                       # shape the normalised wave: drive means the same at any level
    sh = shape(up, mode, undb(drive_db)) * peak
    # back down: band-limit to the original Nyquist and decimate
    n = xs.shape[0]
    down = np.zeros_like(xs)
    for c in range(xs.shape[1]):
        Y = np.fft.rfft(sh[:, c])
        down[:, c] = np.fft.irfft(Y[: n // 2 + 1], n) / 4
    y = (1 - mix) * xs + mix * down
    if keep_level:
        r0, r1 = float(np.sqrt(np.mean(xs ** 2))), float(np.sqrt(np.mean(y ** 2)))
        if r1 > 0:
            y *= r0 / r1
    return y[:, 0] if x.ndim == 1 else y


def pan(x: np.ndarray, p: float) -> np.ndarray:
    """Equal-power pan of a mono signal to stereo, p from -1 (left) to 1 (right); centre is -3 dB each side,
    scaled so a centred mono signal keeps its level in each channel."""
    th = (max(-1.0, min(1.0, p)) + 1.0) * math.pi / 4.0
    return np.stack([x * math.cos(th), x * math.sin(th)], axis=1) * math.sqrt(2.0)


def delay(x: np.ndarray, sr: int, seconds: float) -> np.ndarray:
    """Delay by a fractional number of seconds (linear-phase, in the frequency domain), length kept."""
    n = x.shape[0]
    nfft = 1 << (n + int(seconds * sr) + 1024).bit_length()
    ph = np.exp(-2j * np.pi * _fq(nfft, sr) * seconds)
    if x.ndim == 1:
        return np.fft.irfft(np.fft.rfft(x, nfft) * ph, nfft)[:n]
    return np.stack([np.fft.irfft(np.fft.rfft(x[:, c], nfft) * ph, nfft)[:n] for c in range(x.shape[1])], axis=1)


def convolve(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    """Mono or stereo `x` through a stereo impulse response; mono input feeds both channels."""
    x = _stereo(x)
    n = x.shape[0]
    nfft = 1 << (n + ir.shape[0] - 1).bit_length()
    out = np.zeros((n, ir.shape[1]))
    for c in range(ir.shape[1]):
        src = x[:, min(c, x.shape[1] - 1)]
        out[:, c] = np.fft.irfft(np.fft.rfft(src, nfft) * np.fft.rfft(ir[:, c], nfft), nfft)[:n]
    return out
