"""`ve tune`: pitch correction for a sung vocal, from a gentle nudge to the hard robotic snap.

    analyse  ffmpeg decodes to mono; YIN (numpy) tracks the pitch every 10 ms
    key      the key you name ("A minor", "F# major", "C D E G A"), or one detected from the vocal
    ref      the tuning reference: A4 = 440 Hz by default, a number you give, or auto: the singer's own,
             estimated from their held notes. A cappella singers often sit a fraction of a semitone off 440;
             pulling them onto it moves every note. The report always says where their own reference sits
    target   each voiced frame is pulled toward the nearest note of that scale; the pull is smoothed with a
             time constant, the retune speed: 0 ms snaps every frame (flat, robotic), 40-120 ms follows the
             note but leaves vibrato and scoops alone. --amount scales the pull (1.0 = all the way)
    render   the WORLD vocoder (pyworld, optional extra `tune`) splits the voice into pitch, spectral envelope
             and aperiodicity, swaps the pitch and rebuilds it, so the voice keeps its timbre
    remix    with --separate, Demucs (extra `stems`) takes the vocal out of a full song first, and the
             corrected vocal is mixed back over the rest
    report   cents off the scale before and after, a JSON report and a pitch picture (Pillow): the
             original pitch in grey, the corrected in orange, the scale's notes as lines

`--report` analyses only, writes no audio, and needs neither pyworld nor Demucs.
Nothing here touches the network. Install: pip install pyworld (or 'videoeditor[tune]').
"""
from __future__ import annotations

import json
import math
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np

HOP_S = 0.01
FMIN, FMAX = 65.0, 1100.0          # C2 to about C6: bass to soprano
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
_FLATS = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#", "Cb": "B", "Fb": "E", "E#": "F", "B#": "C"}
SCALES = {
    "major": (0, 2, 4, 5, 7, 9, 11), "ionian": (0, 2, 4, 5, 7, 9, 11),
    "minor": (0, 2, 3, 5, 7, 8, 10), "aeolian": (0, 2, 3, 5, 7, 8, 10),
    "harmonic-minor": (0, 2, 3, 5, 7, 8, 11), "melodic-minor": (0, 2, 3, 5, 7, 9, 11),
    "dorian": (0, 2, 3, 5, 7, 9, 10), "phrygian": (0, 1, 3, 5, 7, 8, 10), "lydian": (0, 2, 4, 6, 7, 9, 11),
    "mixolydian": (0, 2, 4, 5, 7, 9, 10), "locrian": (0, 1, 3, 5, 6, 8, 10),
    "major-pentatonic": (0, 2, 4, 7, 9), "minor-pentatonic": (0, 3, 5, 7, 10), "blues": (0, 3, 5, 6, 7, 10),
    "chromatic": tuple(range(12)),
}
# Krumhansl-Kessler key profiles, for detecting a key from how long each pitch class is sung.
_KK_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_KK_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


WEAK_KEY = 0.6                     # a detected key correlating less than this is reported as a guess


class TuneError(Exception):
    pass


# ── audio in and out ─────────────────────────────────────────────────────────

def _channels(path: Path) -> int:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    try:
        return max(1, int(r.stdout.strip().splitlines()[0]))
    except (ValueError, IndexError):
        raise TuneError(f"{path} has no audio stream") from None


def load_mono(path: Path, sr: int = 44100) -> np.ndarray:
    """The average of the channels. ffmpeg's own `-ac 1` keeps energy, not amplitude (+3 dB on a centred
    stereo vocal), which would shift the level of everything mixed back."""
    return load_channels(path, sr).mean(axis=1)


def load_channels(path: Path, sr: int = 44100) -> np.ndarray:
    """Every channel, as (samples, channels) floats."""
    ch = _channels(path)
    raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-vn", "-ar", str(sr),
                          "-f", "f32le", "-"], capture_output=True)
    if raw.returncode != 0:
        raise TuneError(f"ffmpeg could not read {path}: {raw.stderr.decode('utf-8', 'replace').strip()[-300:]}")
    x = np.frombuffer(raw.stdout, dtype="<f4").astype(np.float64)
    x = x[: x.size // ch * ch].reshape(-1, ch)
    if x.size == 0:
        raise TuneError(f"{path} has no audio")
    return x


def save_wav(x: np.ndarray, sr: int, path: Path, channels: int = 1) -> None:
    """16-bit WAV. A mono signal is written into `channels` identical channels, at full level in each."""
    import wave

    path.parent.mkdir(parents=True, exist_ok=True)
    x = np.asarray(x)
    if x.ndim == 1 and channels > 1:
        x = np.repeat(x[:, None], channels, axis=1)
    pcm = (np.clip(x, -1.0, 1.0) * 32767.0).round().astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1 if x.ndim == 1 else x.shape[1])
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


# ── pitch tracking (YIN) ─────────────────────────────────────────────────────

def yin(x: np.ndarray, sr: int, hop_s: float = HOP_S, fmin: float = FMIN, fmax: float = FMAX,
        threshold: float = 0.15, silence_db: float = -45.0) -> tuple[np.ndarray, np.ndarray]:
    """Fundamental frequency every `hop_s` seconds (de Cheveigne & Kawahara 2002). Returns (f0, aperiodicity):
    f0 is 0.0 where a frame is unvoiced or quieter than `silence_db` dBFS; aperiodicity is the CMND minimum
    (0 = perfectly periodic, 1 = noise)."""
    hop = int(round(sr * hop_s))
    tau_min, tau_max = max(2, int(sr / fmax)), int(math.ceil(sr / fmin))
    win = tau_max                                  # integration window: one period of the lowest note
    need = win + tau_max + 1
    n_frames = max(0, 1 + (len(x) - need) // hop) if len(x) >= need else 0
    f0 = np.zeros(n_frames)
    ap = np.ones(n_frames)
    if n_frames == 0:
        return f0, ap
    idx = np.arange(need)[None, :] + hop * np.arange(n_frames)[:, None]
    frames = x[idx]                                                   # (n, need)
    # d(tau) = sum_j (x_j - x_{j+tau})^2 for j < win, from energies and a cross-correlation (FFT).
    nfft = 1 << (need + win - 1).bit_length()
    a = np.fft.rfft(frames[:, :win], nfft)
    b = np.fft.rfft(frames, nfft)
    corr = np.fft.irfft(np.conj(a) * b, nfft)[:, : tau_max + 1]       # r(tau) = sum_j x_j x_{j+tau}
    sq = np.concatenate([np.zeros((n_frames, 1)), np.cumsum(frames ** 2, axis=1)], axis=1)
    e0 = sq[:, win][:, None]
    taus = np.arange(tau_max + 1)
    e_tau = sq[:, taus + win] - sq[:, taus]
    d = np.maximum(e0 + e_tau - 2.0 * corr, 0.0)
    d[:, 0] = 0.0
    cum = np.cumsum(d[:, 1:], axis=1)
    cmnd = np.ones_like(d)
    with np.errstate(divide="ignore", invalid="ignore"):
        cmnd[:, 1:] = np.where(cum > 0, d[:, 1:] * taus[1:] / cum, 1.0)
    rms_db = 10 * np.log10(np.maximum(e0[:, 0] / win, 1e-20))
    for i in range(n_frames):
        row = cmnd[i]
        seg = row[tau_min: tau_max]
        below = np.nonzero(seg < threshold)[0]
        if below.size:
            t = tau_min + below[0]
            while t + 1 < tau_max and row[t + 1] < row[t]:            # walk down to the local minimum
                t += 1
        else:
            t = tau_min + int(np.argmin(seg))
        # Octave check: a strong second harmonic (a formant sitting on it) gives a shallow dip at half the
        # period. The true period then shows a much deeper dip at twice the lag; prefer it.
        while 2 * t < tau_max:
            lo_, hi_ = int(2 * t * 0.97), min(tau_max, int(math.ceil(2 * t * 1.03)) + 1)
            t2 = lo_ + int(np.argmin(row[lo_:hi_]))
            if row[t2] < 0.5 * row[t] and row[t2] < row[t] - 0.02:
                t = t2
            else:
                break
        ap[i] = row[t]
        if row[t] >= threshold or rms_db[i] < silence_db:
            continue
        if 1 <= t < tau_max:                                          # parabolic interpolation
            l, c, r = row[t - 1], row[t], row[t + 1]
            den = l - 2 * c + r
            shift = 0.5 * (l - r) / den if den > 0 else 0.0
        else:
            shift = 0.0
        f0[i] = sr / (t + shift)
    return fix_octave_jumps(f0), ap


def fix_octave_jumps(f0: np.ndarray, radius: int = 6) -> np.ndarray:
    """Fold a frame that sits an octave (or two) away from the median of its voiced neighbours back into
    their octave. Catches the single-frame errors YIN makes on attacks and releases."""
    f0 = np.asarray(f0, dtype=float).copy()
    m = hz_to_midi(f0)
    out = f0.copy()
    for i in np.nonzero(f0 > 0)[0]:
        nb = m[max(0, i - radius): i + radius + 1]
        nb = nb[~np.isnan(nb)]
        if nb.size < 3:
            continue
        diff = m[i] - float(np.median(nb))
        octaves = round(diff / 12.0)
        if octaves and abs(diff - 12.0 * octaves) < 1.0:
            out[i] = f0[i] / (2.0 ** octaves)
    return out


# ── notes and keys ───────────────────────────────────────────────────────────

def hz_to_midi(f: np.ndarray) -> np.ndarray:
    f = np.asarray(f, dtype=float)
    out = np.full(f.shape, np.nan)
    v = f > 0
    out[v] = 69.0 + 12.0 * np.log2(f[v] / 440.0)
    return out


def midi_to_hz(m: np.ndarray) -> np.ndarray:
    return 440.0 * 2.0 ** ((np.asarray(m, dtype=float) - 69.0) / 12.0)


def _pc(name: str) -> int:
    n = name.strip()
    n = n[0].upper() + n[1:]
    n = _FLATS.get(n, n)
    if n not in NOTE_NAMES:
        raise TuneError(f"not a note name: {name!r}")
    return NOTE_NAMES.index(n)


def parse_key(spec: str) -> tuple[str, tuple[int, ...]]:
    """'A minor', 'F# major', 'Bb dorian', 'D minor-pentatonic', 'chromatic', or the notes themselves ('C D E G A').
    Returns (a readable name, the sorted pitch classes)."""
    s = " ".join(spec.replace(",", " ").split())
    if not s:
        raise TuneError("empty key")
    if s.lower() == "chromatic":
        return "chromatic", SCALES["chromatic"]
    parts = s.split(" ")
    if len(parts) == 2 and parts[1].lower() in SCALES:
        root = _pc(parts[0])
        return f"{NOTE_NAMES[root]} {parts[1].lower()}", tuple(sorted((root + i) % 12 for i in SCALES[parts[1].lower()]))
    if len(parts) == 1 and parts[0][-1:] == "m" and len(parts[0]) <= 3 and parts[0][:-1]:
        root = _pc(parts[0][:-1])                                     # "Am", "F#m"
        return f"{NOTE_NAMES[root]} minor", tuple(sorted((root + i) % 12 for i in SCALES["minor"]))
    if len(parts) == 1:                                               # a bare root means major
        root = _pc(parts[0])
        return f"{NOTE_NAMES[root]} major", tuple(sorted((root + i) % 12 for i in SCALES["major"]))
    pcs = sorted({_pc(p) for p in parts})
    return " ".join(NOTE_NAMES[p] for p in pcs), tuple(pcs)


def detect_key(f0: np.ndarray) -> tuple[str, tuple[int, ...], float]:
    """The major or minor key whose profile best matches how long each pitch class is sung. Returns
    (name, pitch classes, correlation). A guess, best confirmed by the singer."""
    m = hz_to_midi(f0)
    m = m[~np.isnan(m)]
    if m.size < 20:
        raise TuneError("too little voiced audio to detect a key; name one with --key")
    hist = np.bincount(np.round(m).astype(int) % 12, minlength=12).astype(float)
    best = (-2.0, "", ())
    for root in range(12):
        for mode, prof in (("major", _KK_MAJOR), ("minor", _KK_MINOR)):
            r = float(np.corrcoef(hist, np.roll(prof, root))[0, 1])
            if r > best[0]:
                best = (r, f"{NOTE_NAMES[root]} {mode}", tuple(sorted((root + i) % 12 for i in SCALES[mode])))
    return best[1], best[2], round(best[0], 3)


def nearest_in_scale(m: np.ndarray, pcs: tuple[int, ...]) -> np.ndarray:
    """The nearest MIDI note (an integer) whose pitch class is in `pcs`, for every finite value of `m`."""
    m = np.asarray(m, dtype=float)
    out = np.full(m.shape, np.nan)
    ok = ~np.isnan(m)
    if not ok.any():
        return out
    base = np.floor(m[ok])[:, None] + np.arange(-6, 8)[None, :]
    allowed = np.isin(base.astype(int) % 12, pcs)
    dist = np.where(allowed, np.abs(base - m[ok][:, None]), np.inf)
    out[ok] = base[np.arange(base.shape[0]), np.argmin(dist, axis=1)]
    return out


def _voiced_runs(voiced: np.ndarray) -> list[tuple[int, int]]:
    runs, start = [], None
    for i, v in enumerate(voiced):
        if v and start is None:
            start = i
        elif not v and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(voiced)))
    return runs


def target_curve(f0: np.ndarray, pcs: tuple[int, ...], speed_ms: float = 60.0, amount: float = 1.0,
                 hop_s: float = HOP_S, hysteresis: float = 0.15, note_window_ms: float = 150.0) -> np.ndarray:
    """The corrected f0 for every frame (0 where unvoiced).

    Inside each voiced run the note is chosen from the pitch averaged over `note_window_ms` (about one vibrato
    cycle), and it changes only when that average passes the midpoint between two scale notes by more than
    `hysteresis` semitones, so neither vibrato nor a note hovering at the boundary makes it flicker. The
    correction (target minus sung, in semitones) is low-passed with time constant `speed_ms`, reset at the start
    of each run: at 0 it is applied frame by frame and flattens vibrato; at 100 ms it follows the held note
    and leaves faster wobble alone. `amount` (0..1) scales it."""
    if not 0.0 <= amount <= 1.0:
        raise TuneError("--amount is between 0 and 1")
    if speed_ms < 0:
        raise TuneError("--speed is 0 or more milliseconds")
    m = hz_to_midi(f0)
    out = np.zeros_like(np.asarray(f0, dtype=float))
    alpha = 1.0 if speed_ms <= 0 else 1.0 - math.exp(-hop_s * 1000.0 / speed_ms)
    half = max(0, int(round(note_window_ms / 1000.0 / hop_s / 2)))
    for a, b in _voiced_runs(~np.isnan(m)):
        seg = m[a:b]
        # Choose the note from the pitch averaged over about one vibrato cycle, so a wide vibrato on a flat note
        # does not flip between two scale notes inside each cycle. The correction still follows every frame.
        if half:
            csum = np.concatenate([[0.0], np.cumsum(seg)])
            lo_i = np.maximum(np.arange(seg.size) - half, 0)
            hi_i = np.minimum(np.arange(seg.size) + half + 1, seg.size)
            centre = (csum[hi_i] - csum[lo_i]) / (hi_i - lo_i)
        else:
            centre = seg
        snap = nearest_in_scale(centre, pcs)
        note = snap[0]
        chosen = np.empty_like(seg)
        for i, (x, s) in enumerate(zip(centre, snap)):
            if s != note:
                if abs(x - (note + s) / 2.0) > hysteresis or abs(x - s) < abs(x - note) - 2 * hysteresis:
                    note = s
            chosen[i] = note
        delta = chosen - seg
        smooth = np.empty_like(delta)
        acc = delta[0] if speed_ms <= 0 else 0.0
        for i, d in enumerate(delta):
            acc += alpha * (d - acc)
            smooth[i] = acc
        out[a:b] = midi_to_hz(seg + amount * smooth)
    return out


def cents_off(f0: np.ndarray, pcs: tuple[int, ...]) -> dict:
    """How far the voiced frames sit from the nearest scale note."""
    m = hz_to_midi(f0)
    ok = ~np.isnan(m)
    if not ok.any():
        return {"voiced_s": 0.0, "median_abs_cents": None, "within_10c": None, "within_25c": None, "worst_cents": None}
    c = 100.0 * (m[ok] - nearest_in_scale(m[ok], pcs))
    a = np.abs(c)
    return {"voiced_s": round(ok.sum() * HOP_S, 2), "median_abs_cents": round(float(np.median(a)), 1),
            "within_10c": round(float((a <= 10).mean()), 3), "within_25c": round(float((a <= 25).mean()), 3),
            "worst_cents": round(float(c[np.argmax(a)]), 1)}


REF_MIN_STRENGTH = 0.15            # below this the held notes sit on no common grid, and the estimate is noise


def reference_estimate(f0: np.ndarray, steady: float = 0.08, min_frames: int = 30) -> tuple[float, int, float]:
    """How far the singer's own tuning sits from A440, in cents (-50..50), from the frames where the pitch is
    steady (it moves less than `steady` semitones per 10 ms): held notes count, slides between them do not.
    A circular mean, so -49 and +49 agree. Returns (cents, frames used, strength): the strength is the mean
    resultant length, 1 when every held frame sits the same distance off A440 and near 0 when they are spread
    evenly (a singer who slides into every note, or who is not on any fixed tuning). A circular mean always
    gives an angle; below REF_MIN_STRENGTH that angle means nothing."""
    m = hz_to_midi(f0)
    d = np.abs(np.diff(m, prepend=np.nan))
    held = ~np.isnan(m) & (d < steady)
    if held.sum() < min_frames:
        held = ~np.isnan(m)
    if held.sum() < min_frames:
        raise TuneError("too little voiced audio to estimate a reference; give --ref in Hz")
    frac = m[held] - np.round(m[held])
    z = np.mean(np.exp(2j * np.pi * frac))
    return round(float(np.angle(z) / (2 * np.pi) * 100.0), 1), int(held.sum()), round(float(abs(z)), 3)


def estimate_reference(f0: np.ndarray, steady: float = 0.08, min_frames: int = 30) -> tuple[float, int]:
    """The singer's reference in cents off A440, or 0 (A440 itself) when the held notes share no grid
    (strength below REF_MIN_STRENGTH). Returns (cents, frames used)."""
    cents, held, strength = reference_estimate(f0, steady, min_frames)
    return (cents if strength >= REF_MIN_STRENGTH else 0.0), held


def ref_hz(cents: float) -> float:
    return round(440.0 * 2.0 ** (cents / 1200.0), 2)


def parse_ref(spec: str) -> float | None:
    """'auto' -> None (estimate it); a number is A4 in Hz (415 to 466, a semitone either side of 440)."""
    if str(spec).strip().lower() == "auto":
        return None
    try:
        hz = float(spec)
    except ValueError:
        raise TuneError(f"--ref is a frequency for A4 in Hz, or auto: {spec!r}") from None
    if not 415.0 <= hz <= 466.2:
        raise TuneError("--ref is between 415 and 466 Hz (A4); for a bigger shift, transpose instead")
    return round(1200.0 * math.log2(hz / 440.0), 1)


# ── rendering (WORLD) ────────────────────────────────────────────────────────

def _pyworld():
    try:
        import pyworld
    except ImportError:
        raise TuneError("pitch correction needs pyworld: pip install pyworld  (or 'videoeditor[tune]'); "
                        "--report works without it") from None
    return pyworld


def world_retune(x: np.ndarray, sr: int, pcs: tuple[int, ...], speed_ms: float, amount: float,
                 fmin: float = FMIN, fmax: float = FMAX, ref_cents: float = 0.0) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Analyse with WORLD (Harvest f0, CheapTrick envelope, D4C aperiodicity), retarget the f0 and resynthesise.
    Returns (audio, WORLD's f0, the target f0), both f0 tracks every 10 ms."""
    pw = _pyworld()
    x = np.ascontiguousarray(x, dtype=np.float64)
    f0, t = pw.harvest(x, sr, f0_floor=fmin, f0_ceil=fmax, frame_period=HOP_S * 1000)
    sp = pw.cheaptrick(x, f0, t, sr)
    ap = pw.d4c(x, f0, t, sr)
    shift = 2.0 ** (ref_cents / 1200.0)          # the scale's notes sit `ref_cents` off the A440 grid
    target = target_curve(f0 / shift, pcs, speed_ms, amount) * shift
    y = pw.synthesize(np.ascontiguousarray(target), sp, ap, sr, frame_period=HOP_S * 1000)
    y = y[: len(x)] if len(y) >= len(x) else np.pad(y, (0, len(x) - len(y)))
    # Unvoiced frames come back as WORLD noise; keep the original there so breaths and consonants stay exact.
    voiced = np.repeat(target > 0, int(round(sr * HOP_S)))[: len(x)]
    voiced = np.pad(voiced, (0, len(x) - len(voiced)), constant_values=False)
    ramp = np.convolve(voiced.astype(float), np.hanning(int(sr * 0.01)) / np.hanning(int(sr * 0.01)).sum(), "same")
    out = ramp * y + (1.0 - ramp) * x
    # Keep the level: WORLD's rebuild runs a little quiet, so match the input's RMS first.
    rms_in, rms_out = float(np.sqrt(np.mean(x ** 2))), float(np.sqrt(np.mean(out ** 2)))
    if rms_out > 0 and rms_in > 0:
        out = out * (rms_in / rms_out)
    # Resynthesis can add brief transients: bend only the samples near the cap (1 dB above the input's peak,
    # never above -1 dBFS) with a soft knee, so the level stays matched.
    return soft_limit(out, min(0.891, max(float(np.max(np.abs(x))), 1e-9) * 1.122)), f0, target


def soft_limit(y: np.ndarray, cap: float, knee: float = 0.7) -> np.ndarray:
    """Leave everything below knee*cap alone; above it, approach `cap` along a tanh curve, never reaching it."""
    k = knee * cap
    a = np.abs(y)
    over = a > k
    out = y.copy()
    out[over] = np.sign(y[over]) * (k + (cap - k) * np.tanh((a[over] - k) / (cap - k)))
    return out


# ── the picture ──────────────────────────────────────────────────────────────

def pitch_picture(before: np.ndarray, after: np.ndarray | None, pcs: tuple[int, ...], path: Path,
                  title: str = "", width: int = 1400, height: int = 520) -> Path:
    """Pitch over time: the scale's notes as horizontal lines (the root brighter, labelled), the original
    pitch in grey, the corrected pitch in orange."""
    from PIL import Image, ImageDraw

    mb, ma = hz_to_midi(before), hz_to_midi(after) if after is not None else None
    vals = mb[~np.isnan(mb)]
    if ma is not None:
        vals = np.concatenate([vals, ma[~np.isnan(ma)]])
    lo, hi = (math.floor(vals.min()) - 2, math.ceil(vals.max()) + 2) if vals.size else (48, 72)
    left, right, top, bottom = 70, 20, 34, 30
    img = Image.new("RGB", (width, height), (18, 18, 22))
    dr = ImageDraw.Draw(img)
    pw, ph = width - left - right, height - top - bottom
    n = max(len(mb), len(ma) if ma is not None else 0, 1)

    def y_of(m):
        return top + ph * (1 - (m - lo) / max(hi - lo, 1))

    root = pcs[0] if pcs else 0
    for note in range(lo, hi + 1):
        if note % 12 in pcs:
            y = y_of(note)
            dr.line([(left, y), (width - right, y)], fill=(70, 70, 90) if note % 12 != root else (110, 110, 150))
            dr.text((6, y - 6), f"{NOTE_NAMES[note % 12]}{note // 12 - 1}", fill=(170, 170, 190))
    secs = n * HOP_S
    step = max(1, round(secs / 10))
    for s in range(0, int(secs) + 1, step):
        x = left + pw * s / secs
        dr.line([(x, height - bottom), (x, height - bottom + 4)], fill=(150, 150, 150))
        dr.text((x - 6, height - bottom + 8), f"{s}s", fill=(150, 150, 150))

    def trace(m, colour, w):
        pts = []
        for i, v in enumerate(m):
            if np.isnan(v):
                if len(pts) > 1:
                    dr.line(pts, fill=colour, width=w)
                pts = []
                continue
            pts.append((left + pw * i / n, y_of(v)))
        if len(pts) > 1:
            dr.line(pts, fill=colour, width=w)

    trace(mb, (150, 150, 150), 2)
    if ma is not None:
        trace(ma, (249, 115, 22), 2)
    dr.text((left, 8), title + ("   grey: sung   orange: corrected" if ma is not None else "   grey: sung"),
            fill=(220, 220, 230))
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)
    return path


# ── the whole job ────────────────────────────────────────────────────────────

@dataclass
class Options:
    key: str = "auto"
    speed_ms: float = 60.0
    amount: float = 1.0
    separate: bool = False
    report_only: bool = False
    sr: int = 44100
    stems_dir: Path | None = None
    ref: str = "440"


def _mix(vocal: Path, backing: Path, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    r = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(backing), "-i", str(vocal),
                        "-filter_complex", "[1:a]pan=stereo|c0=c0|c1=c0[v];"
                                           "[0:a][v]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.98",
                        "-ar", "44100", str(out)], capture_output=True, text=True)
    if r.returncode != 0:
        raise TuneError(f"ffmpeg could not mix: {r.stderr.strip()[-300:]}")


def tune(src: Path, out: Path | None, opts: Options) -> dict:
    """Run the whole chain. Writes `out` (unless report_only), `<out stem>.tune.json` and `<out stem>.pitch.png`
    beside it. Returns the report."""
    src = Path(src)
    if not src.is_file():
        raise TuneError(f"{src}: no such file")
    if out is None:
        out = src.with_name(f"{src.stem}.tuned.wav")
    out = Path(out)
    if out.resolve() == src.resolve():
        raise TuneError("the output would overwrite the input; give another --out")
    base = out.with_suffix("")
    report: dict = {"source": str(src), "speed_ms": opts.speed_ms, "amount": opts.amount, "separated": opts.separate}

    vocal_path, backing_path = src, None
    if opts.separate:
        from videoeditor.core import stems

        got = stems.separate(src, opts.stems_dir or out.parent / "stems", ["vocals", "no_vocals"])
        vocal_path, backing_path = got["vocals"], got["no_vocals"]
        report["stems"] = {k: str(v) for k, v in got.items()}

    multi = load_channels(vocal_path, opts.sr)
    x = multi.mean(axis=1)
    # Two mics that differ average quieter than either; aim the output at the level of the channels themselves.
    level = float(np.sqrt(np.mean(multi ** 2)))
    out_channels = multi.shape[1]
    f0_in, _ = yin(x, opts.sr)
    ref_cents = parse_ref(opts.ref)
    est, held, strength = reference_estimate(f0_in) if (f0_in > 0).sum() >= 30 else (0.0, 0, 0.0)
    consistent = strength >= REF_MIN_STRENGTH
    report["reference"] = {"estimated_cents": est, "estimated_hz": ref_hz(est), "held_frames": held,
                           "strength": strength, "consistent": consistent}
    if ref_cents is None:
        ref_cents = est if consistent else 0.0
    report["reference"].update({"used_cents": ref_cents, "used_hz": ref_hz(ref_cents), "auto": opts.ref == "auto"})
    shift = 2.0 ** (ref_cents / 1200.0)
    f0_in_ref = f0_in / shift                     # measured against the reference in use
    if opts.key == "auto":
        name, pcs, conf = detect_key(f0_in_ref)
        report["key"] = {"name": name, "detected": True, "confidence": conf}
    else:
        name, pcs = parse_key(opts.key)
        report["key"] = {"name": name, "detected": False}
    report["key"]["notes"] = [NOTE_NAMES[p] for p in pcs]
    report["before"] = cents_off(f0_in_ref, pcs)

    f0_out = None
    if not opts.report_only:
        y, _, _ = world_retune(x, opts.sr, pcs, opts.speed_ms, opts.amount, ref_cents=ref_cents)
        rms_y = float(np.sqrt(np.mean(y ** 2)))
        if rms_y > 0 and level > 0:
            y = soft_limit(y * (level / rms_y), min(0.891, max(float(np.max(np.abs(multi))), 1e-9) * 1.122))
        f0_out, _ = yin(y, opts.sr)
        report["after"] = cents_off(f0_out / shift, pcs)
        if backing_path is not None:
            with tempfile.TemporaryDirectory() as td:
                v = Path(td) / "vocal.wav"
                save_wav(y, opts.sr, v)
                _mix(v, backing_path, out)
            vocal_out = base.with_name(base.name + ".vocal.wav")
            save_wav(y, opts.sr, vocal_out)
            report["vocal"] = str(vocal_out)
        else:
            save_wav(y, opts.sr, out, channels=out_channels)
        report["output"] = str(out)
    report["picture"] = str(pitch_picture(f0_in_ref, None if f0_out is None else f0_out / shift, pcs,
                                          base.with_name(base.name + ".pitch.png"),
                                          title=f"{src.name}  {name}  A={ref_hz(ref_cents):g} Hz  speed {opts.speed_ms:g} ms"))
    rep_path = base.with_name(base.name + ".tune.json")
    rep_path.parent.mkdir(parents=True, exist_ok=True)
    rep_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    report["report"] = str(rep_path)
    return report


def render_report(r: dict) -> str:
    k = r["key"]
    key = f"{k['name']} ({' '.join(k['notes'])})" + (f", detected, r={k['confidence']}" if k.get("detected") else "")
    if k.get("detected") and k["confidence"] < WEAK_KEY:
        key += "  -> a weak guess: name the key, or use --key chromatic"
    lines = [f"tune: {r['source']}", f"key: {key}", f"speed {r['speed_ms']:g} ms, amount {r['amount']:g}"]
    ref = r.get("reference")
    if ref:
        line = f"reference: A={ref['used_hz']:g} Hz ({ref['used_cents']:+g} c)"
        if ref.get("consistent", True):
            if not ref["auto"]:
                line += (f"; the singer's own sits at A={ref['estimated_hz']:g} Hz ({ref['estimated_cents']:+g} c)"
                         + ("  -> try --ref auto" if abs(ref["estimated_cents"] - ref["used_cents"]) > 15 else ""))
        else:
            line += (f"; the held notes share no tuning (strength {ref['strength']:g}, below {REF_MIN_STRENGTH:g}): "
                     "the singer slides or drifts, so there is no own reference to use"
                     + (", and auto stayed at A=440" if ref["auto"] else ""))
        lines.append(line)

    def row(label, s):
        if s["median_abs_cents"] is None:
            return f"{label}: no voiced audio"
        return (f"{label}: median {s['median_abs_cents']} cents off, {s['within_10c']:.0%} within 10c, "
                f"{s['within_25c']:.0%} within 25c, worst {s['worst_cents']:+} c ({s['voiced_s']} s voiced)")

    lines.append(row("before", r["before"]))
    if "after" in r:
        lines.append(row("after ", r["after"]))
    for key_ in ("output", "vocal", "picture", "report"):
        if key_ in r:
            lines.append(f"{key_}: {r[key_]}")
    return "\n".join(lines)
