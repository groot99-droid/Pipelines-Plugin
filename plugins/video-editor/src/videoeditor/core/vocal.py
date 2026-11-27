"""`ve vocal`: a studio vocal chain, written down as a chain JSON the way a cut list writes down a rebuilt sound.

    chain     {"kind": "vocal-chain", "version": 1, "preset", "sr", "key", "ref", "bpm", "seed",
               "stages": [ten stages, in the order below, each {"stage": name, "on": bool, ...settings}],
               "output": {"peak_db", "lufs"}}. Every setting has a default; an unknown one is refused, so a
              typo cannot silently do nothing. The same take through the same chain gives the same file.
    stages    1 cleanup     high-pass (80-100 Hz), gain staging to a working level, a noise gate, optional
                            gentle spectral noise reduction
              2 pitch       ve tune: from a natural nudge (speed 60-120 ms) to the hard snap (0 ms), in the key
              3 eq          subtractive bells: mud at 200-400 Hz, boxiness at 500-900 Hz
              4 air         a high shelf at 10-12 kHz, plus an optional harmonic exciter
              5 deess       split-band de-essing at 5-9 kHz, after the air boost that makes it necessary
              6 compress    a fast peak compressor, a slow level compressor, and parallel compression
              7 saturate    warm to crunchy waveshaping, oversampled, level kept
              8 double      detuned, delayed copies panned wide (optionally formant-shifted, WORLD)
              9 harmony     copies moved by scale steps in the key (third, fifth, octave), WORLD
             10 effects     delay throws on phrase ends, reverb, a formant shift of the lead, and vocal chops
                            written as a resound cut list and rendered through ve resound
    checks    for every stage a before-and-after spectrogram, the sibilance band (5-9 kHz) level, loudness,
              true peak and clipped samples; the compressors' gain reduction; ve tune's pitch picture;
              and for the result, LUFS (numpy and ffmpeg), true peak, clipped samples and L/R correlation

The pictures and numbers say what changed. They are not a listening test: say what they show, never that
it was heard. Needs numpy and ffmpeg; the pitch and harmony stages and formant shifts need pyworld
(pip install pyworld, or 'videoeditor[tune]'). Takes file paths only; touches no network.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import re
from pathlib import Path

import numpy as np

from . import mixdsp as M
from . import tune as T

KIND = "vocal-chain"
SIB = (5000.0, 9000.0)
MAX_SECONDS = 600.0
PYWORLD_HINT = "needs pyworld: pip install pyworld (or 'videoeditor[tune]')"


class VocalError(Exception):
    pass


# ── the chain: stages, their settings and the presets ───────────────────────

NUM, INT, BOOL, STR, LIST, ANY = "number", "integer", "true/false", "text", "list", "number or text"

# stage -> {setting: (type, default, (lo, hi) | choices | None)}
STAGES: dict[str, dict] = {
    "cleanup": {"highpass_hz": (NUM, 90.0, (20, 300)), "level_db": (NUM, -20.0, (-40, -6)),
                "gate_db": (NUM, -55.0, (-90, -20)), "gate_range_db": (NUM, 18.0, (0, 80)),
                "denoise": (NUM, 0.0, (0, 1))},
    "pitch": {"speed_ms": (NUM, 60.0, (0, 500)), "amount": (NUM, 1.0, (0, 1))},
    "eq": {"mud_hz": (NUM, 300.0, (150, 500)), "mud_db": (NUM, -3.0, (-18, 0)), "mud_q": (NUM, 1.0, (0.3, 6)),
           "box_hz": (NUM, 700.0, (450, 1200)), "box_db": (NUM, -2.0, (-18, 0)), "box_q": (NUM, 1.4, (0.3, 6))},
    "air": {"shelf_hz": (NUM, 11000.0, (6000, 16000)), "shelf_db": (NUM, 3.0, (0, 12)),
            "exciter": (NUM, 0.0, (0, 1))},
    "deess": {"lo_hz": (NUM, SIB[0], (3000, 9000)), "hi_hz": (NUM, SIB[1], (5000, 14000)),
              "threshold_db": (NUM, -15.0, (-40, 0)), "ratio": (NUM, 4.0, (1, 20)), "max_cut_db": (NUM, 10.0, (0, 30))},
    "compress": {"peak_threshold_db": (NUM, -18.0, (-50, 0)), "peak_ratio": (NUM, 4.0, (1, 30)),
                 "peak_attack_ms": (NUM, 0.5, (0.05, 50)), "peak_release_ms": (NUM, 40.0, (5, 1000)),
                 "level_threshold_db": (NUM, -24.0, (-60, 0)), "level_ratio": (NUM, 2.5, (1, 20)),
                 "level_attack_ms": (NUM, 20.0, (1, 300)), "level_release_ms": (NUM, 250.0, (20, 3000)),
                 "parallel_mix": (NUM, 0.25, (0, 1)), "parallel_threshold_db": (NUM, -38.0, (-70, 0)),
                 "parallel_ratio": (NUM, 10.0, (1, 50)), "makeup": (ANY, "auto", None)},
    "saturate": {"mode": (STR, "warm", M.SAT_MODES), "drive_db": (NUM, 3.0, (0, 36)), "mix": (NUM, 0.3, (0, 1)),
                 "tone_hz": (NUM, 0.0, (0, 20000))},
    "double": {"voices": (LIST, [{"cents": 8, "delay_ms": 14, "pan": -0.75, "gain_db": -9},
                                 {"cents": -8, "delay_ms": 21, "pan": 0.75, "gain_db": -9}], None)},
    "harmony": {"voices": (LIST, [{"interval": "third", "pan": -0.4, "gain_db": -11},
                                  {"interval": "fifth", "pan": 0.4, "gain_db": -13}], None)},
    "effects": {"throw_every": (INT, 0, (0, 16)), "throw_s": (NUM, 0.35, (0.05, 2)),
                "throw_delay": (ANY, "1/4", None), "throw_feedback": (NUM, 0.45, (0, 0.9)),
                "throw_db": (NUM, -10.0, (-40, 0)),
                "reverb_s": (NUM, 1.4, (0.1, 8)), "reverb_db": (ANY, -16.0, None), "predelay_ms": (NUM, 25.0, (0, 200)),
                "formant": (NUM, 1.0, (0.5, 2.0)),
                "chops": (INT, 0, (0, 32)), "chops_pitch": (NUM, 12.0, (-24, 24))},
}
ORDER = list(STAGES)
VOICE = {"cents": (NUM, 0.0, (-100, 100)), "delay_ms": (NUM, 15.0, (0, 120)), "pan": (NUM, 0.0, (-1, 1)),
         "gain_db": (NUM, -9.0, (-40, 6)), "formant": (NUM, 1.0, (0.5, 2.0))}
HARMONY = {"interval": (STR, "third", None), "pan": (NUM, 0.0, (-1, 1)), "gain_db": (NUM, -11.0, (-40, 6)),
           "formant": (NUM, 1.0, (0.5, 2.0))}
INTERVALS = {"third": 2, "fourth": 3, "fifth": 4, "sixth": 5, "octave": 7, "-third": -2, "-fourth": -3,
             "-fifth": -4, "-sixth": -5, "-octave": -7}
OUTPUT = {"peak_db": (NUM, -1.0, (-12, 0)), "lufs": (ANY, None, None)}

PRESETS = {
    "natural": {
        "about": "a light touch: a gentle tune that keeps vibrato and scoops, small cuts, a little air, gentle "
                 "compression, no doubles or harmonies, a short room",
        "stages": {"cleanup": {"highpass_hz": 80}, "pitch": {"speed_ms": 90, "amount": 0.6},
                   "eq": {"mud_db": -2, "box_db": -1}, "air": {"shelf_db": 2, "exciter": 0},
                   "deess": {"threshold_db": -14, "max_cut_db": 8},
                   "compress": {"peak_ratio": 3, "level_ratio": 2, "parallel_mix": 0.15},
                   "saturate": {"mode": "tape", "drive_db": 2, "mix": 0.2},
                   "double": {"on": False}, "harmony": {"on": False},
                   "effects": {"reverb_s": 0.9, "reverb_db": -20}}},
    "pop": {
        "about": "a modern pop lead: a quick tune, mud and box cut, bright air with a touch of exciter, firm "
                 "two-stage and parallel compression, warm saturation, a pair of tight doubles, throws on "
                 "every second phrase end, a plate-length reverb",
        "stages": {"cleanup": {"highpass_hz": 100}, "pitch": {"speed_ms": 35, "amount": 0.9},
                   "eq": {"mud_db": -3.5, "box_db": -2.5}, "air": {"shelf_db": 4, "exciter": 0.15},
                   "deess": {"threshold_db": -16, "max_cut_db": 10},
                   "compress": {"peak_ratio": 4, "level_ratio": 3, "parallel_mix": 0.25},
                   "saturate": {"mode": "warm", "drive_db": 4, "mix": 0.3, "tone_hz": 9000},
                   "double": {"voices": [{"cents": 9, "delay_ms": 13, "pan": -0.7, "gain_db": -10},
                                         {"cents": -9, "delay_ms": 19, "pan": 0.7, "gain_db": -10}]},
                   "harmony": {"on": False},
                   "effects": {"throw_every": 2, "throw_delay": "1/4", "reverb_s": 1.6, "reverb_db": -15}}},
    "hyperpop": {
        "about": "hard tune (0 ms snap), formant-shifted doubles (one chipmunk, one demonic), an octave-up "
                 "harmony, deep cuts, very bright air with a strong exciter, heavy compression, crunch, short "
                 "throws on every phrase end, and vocal chops for the beat",
        "stages": {"cleanup": {"highpass_hz": 100}, "pitch": {"speed_ms": 0, "amount": 1.0},
                   "eq": {"mud_db": -5, "box_db": -3}, "air": {"shelf_hz": 10000, "shelf_db": 6, "exciter": 0.35},
                   "deess": {"threshold_db": -18, "ratio": 6, "max_cut_db": 12},
                   "compress": {"peak_threshold_db": -21, "peak_ratio": 6, "level_ratio": 4,
                                "parallel_mix": 0.4},
                   "saturate": {"mode": "crunch", "drive_db": 10, "mix": 0.55, "tone_hz": 4500},
                   "double": {"voices": [{"cents": 14, "delay_ms": 9, "pan": -0.9, "gain_db": -8, "formant": 1.3},
                                         {"cents": -14, "delay_ms": 16, "pan": 0.9, "gain_db": -9, "formant": 0.78}]},
                   "harmony": {"voices": [{"interval": "octave", "pan": 0.0, "gain_db": -12, "formant": 1.15}]},
                   "effects": {"throw_every": 1, "throw_s": 0.25, "throw_delay": "1/8", "throw_feedback": 0.5,
                               "reverb_s": 1.1, "reverb_db": -17, "chops": 8, "chops_pitch": 12}}},
}


def _check(v, spec, where: str):
    typ, _default, rule = spec
    if typ == NUM or (typ == ANY and isinstance(v, (int, float)) and not isinstance(v, bool)):
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise VocalError(f"{where} is a number (got {v!r})")
        if isinstance(rule, tuple) and not rule[0] <= v <= rule[1]:
            raise VocalError(f"{where} is between {rule[0]} and {rule[1]} (got {v})")
        return float(v)
    if typ == INT:
        if isinstance(v, bool) or not isinstance(v, int):
            raise VocalError(f"{where} is a whole number (got {v!r})")
        if isinstance(rule, tuple) and not rule[0] <= v <= rule[1]:
            raise VocalError(f"{where} is between {rule[0]} and {rule[1]} (got {v})")
        return v
    if typ == BOOL:
        if not isinstance(v, bool):
            raise VocalError(f"{where} is true or false (got {v!r})")
        return v
    if typ == STR:
        if not isinstance(v, str):
            raise VocalError(f"{where} is text (got {v!r})")
        if isinstance(rule, (list, tuple)) and rule and isinstance(rule[0], str) and v not in rule:
            raise VocalError(f"{where} is one of {', '.join(rule)} (got {v!r})")
        return v
    if typ == LIST:
        if not isinstance(v, list):
            raise VocalError(f"{where} is a list (got {v!r})")
        return v
    return v


def _fill(obj: dict, specs: dict, where: str) -> dict:
    unknown = sorted(set(obj) - set(specs))
    if unknown:
        raise VocalError(f"{where}: unknown setting {unknown[0]!r} (known: {', '.join(specs)})")
    return {k: (_check(obj[k], s, f"{where}.{k}") if k in obj else copy.deepcopy(s[1])) for k, s in specs.items()}


def _delay_s(spec, bpm: float | None, where: str) -> float:
    """'1/4', '1/8', '1/8d' (dotted), '1/8t' (triplet) need the chain's bpm; a number is milliseconds."""
    if isinstance(spec, (int, float)) and not isinstance(spec, bool):
        if not 10 <= spec <= 2000:
            raise VocalError(f"{where} in ms is between 10 and 2000")
        return float(spec) / 1000.0
    m = re.fullmatch(r"1/(1|2|4|8|16|32)([dt]?)", str(spec).strip())
    if not m:
        raise VocalError(f"{where} is milliseconds or a note value such as 1/4, 1/8d, 1/16t (got {spec!r})")
    if not bpm:
        raise VocalError(f"{where} {spec!r} is a note value: give the chain a bpm, or the delay in ms")
    s = 4 * 60.0 / bpm / int(m.group(1))
    return s * (1.5 if m.group(2) == "d" else 2 / 3 if m.group(2) == "t" else 1.0)


def validate(chain: dict) -> dict:
    """Check a chain and fill its defaults. The stages must be the ten, in order. Raises VocalError."""
    if not isinstance(chain, dict) or chain.get("kind", KIND) != KIND:
        raise VocalError("not a vocal chain (kind must be 'vocal-chain')")
    if chain.get("version", 1) != 1:
        raise VocalError(f"unsupported chain version {chain.get('version')!r}")
    known = {"kind", "version", "preset", "about", "sr", "key", "ref", "bpm", "seed", "stages", "output", "note"}
    extra = sorted(set(chain) - known)
    if extra:
        raise VocalError(f"unknown chain field {extra[0]!r}")
    out = {"kind": KIND, "version": 1, "preset": chain.get("preset"), "about": chain.get("about"),
           "sr": int(chain.get("sr", 44100)), "key": str(chain.get("key", "auto")), "ref": str(chain.get("ref", "440")),
           "bpm": chain.get("bpm"), "seed": int(chain.get("seed", 1))}
    if not 22050 <= out["sr"] <= 96000:
        raise VocalError("sr is 22050 to 96000")
    if out["bpm"] is not None:
        out["bpm"] = _check(out["bpm"], (NUM, None, (40, 260)), "bpm")
    stages = chain.get("stages")
    if not isinstance(stages, list) or [s.get("stage") if isinstance(s, dict) else s for s in stages] != ORDER:
        raise VocalError("stages are the ten, in this order: " + ", ".join(ORDER))
    out["stages"] = []
    for s in stages:
        name = s["stage"]
        body = {k: v for k, v in s.items() if k not in ("stage", "on")}
        on = s.get("on", True)
        if not isinstance(on, bool):
            raise VocalError(f"{name}.on is true or false")
        st = {"stage": name, "on": on, **_fill(body, STAGES[name], name)}
        if name == "double":
            st["voices"] = [_fill(v, VOICE, f"double.voices[{i}]") if isinstance(v, dict) else
                            _fill({"bad": v}, VOICE, f"double.voices[{i}]") for i, v in enumerate(st["voices"])]
        if name == "harmony":
            vs = []
            for i, v in enumerate(st["voices"]):
                if not isinstance(v, dict):
                    raise VocalError(f"harmony.voices[{i}] is an object")
                f = _fill(v, HARMONY, f"harmony.voices[{i}]")
                if f["interval"] not in INTERVALS:
                    raise VocalError(f"harmony.voices[{i}].interval is one of {', '.join(INTERVALS)}")
                vs.append(f)
            st["voices"] = vs
        if name == "compress" and st["makeup"] != "auto":
            st["makeup"] = _check(st["makeup"], (NUM, None, (-12, 24)), "compress.makeup")
        if name == "effects":
            if st["reverb_db"] is not None:
                st["reverb_db"] = _check(st["reverb_db"], (NUM, None, (-60, 0)), "effects.reverb_db")
            if st["throw_every"]:
                _delay_s(st["throw_delay"], out["bpm"], "effects.throw_delay")
        if name == "deess" and st["hi_hz"] <= st["lo_hz"]:
            raise VocalError("deess.hi_hz is above lo_hz")
        out["stages"].append(st)
    o = _fill(chain.get("output") or {}, OUTPUT, "output")
    if o["lufs"] is not None:
        o["lufs"] = _check(o["lufs"], (NUM, None, (-40, -5)), "output.lufs")
    out["output"] = o
    if chain.get("note"):
        out["note"] = chain["note"]
    return out


def preset_chain(name: str, key: str = "auto", ref: str = "440", bpm: float | None = None, sr: int = 44100) -> dict:
    if name not in PRESETS:
        raise VocalError(f"unknown preset {name!r}: {', '.join(PRESETS)}")
    p = PRESETS[name]
    stages = []
    for st in ORDER:
        over = copy.deepcopy(p["stages"].get(st, {}))
        on = over.pop("on", True)
        stages.append({"stage": st, "on": on, **_fill(over, STAGES[st], st)})
    ch = {"kind": KIND, "version": 1, "preset": name, "about": p["about"], "sr": sr, "key": key, "ref": ref,
          "bpm": bpm, "seed": 1, "stages": stages, "output": {"peak_db": -1.0, "lufs": None}}
    return validate(ch)


def load_chain(path: Path) -> dict:
    try:
        return validate(json.loads(Path(path).read_text(encoding="utf-8")))
    except json.JSONDecodeError as exc:
        raise VocalError(f"{path} is not valid JSON: {exc}") from None


# ── WORLD helpers (pyworld, optional) ────────────────────────────────────────

def _world():
    try:
        import pyworld
    except ImportError:
        raise VocalError(PYWORLD_HINT) from None
    return pyworld


class World:
    """One WORLD analysis of the lead, reused by every double and harmony that needs it."""

    def __init__(self, x: np.ndarray, sr: int):
        pw = _world()
        xd = np.ascontiguousarray(x, dtype=np.float64)
        self.f0, t = pw.harvest(xd, sr, f0_floor=T.FMIN, f0_ceil=T.FMAX, frame_period=T.HOP_S * 1000)
        self.sp = pw.cheaptrick(xd, self.f0, t, sr)
        self.ap = pw.d4c(xd, self.f0, t, sr)
        self.sr, self.n, self.x = sr, len(x), x

    def render(self, f0: np.ndarray | None = None, formant: float = 1.0) -> np.ndarray:
        pw = _world()
        sp, ap = self.sp, self.ap
        if abs(formant - 1.0) > 1e-6:
            sp, ap = warp(sp, formant), warp(ap, formant)
        f = self.f0 if f0 is None else f0
        sp = np.maximum(sp, 1e-16 * max(float(np.max(sp)), 1e-30))
        y = pw.synthesize(np.ascontiguousarray(f, np.float64), np.ascontiguousarray(sp, np.float64),
                          np.ascontiguousarray(np.clip(ap, 1e-6, 1.0), np.float64), self.sr, T.HOP_S * 1000)
        y = np.nan_to_num(y)
        y = y[: self.n] if len(y) >= self.n else np.pad(y, (0, self.n - len(y)))
        r0, r1 = _rms(self.x), _rms(y)
        return y * (r0 / r1) if r1 > 0 else y


def warp(env: np.ndarray, ratio: float) -> np.ndarray:
    """Move a spectral envelope (frames, bins) along frequency by `ratio`: above 1 the formants rise (smaller,
    chipmunk), below 1 they fall (bigger, demonic). The pitch is untouched."""
    bins = env.shape[1]
    src = np.arange(bins) / ratio
    k = np.clip(np.floor(src).astype(int), 0, bins - 1)
    k2 = np.clip(k + 1, 0, bins - 1)
    fr = np.clip(src - k, 0, 1)
    out = (1 - fr) * env[:, k] + fr * env[:, k2]
    out[:, src > bins - 1] = env[:, -1:]
    return out


def formant_shift(x: np.ndarray, sr: int, ratio: float, semitones: float = 0.0) -> np.ndarray:
    """A formant shift through WORLD, optionally with a pitch shift; shared with `ve resound`'s formant op."""
    w = World(x, sr)
    f0 = np.where(w.f0 > 0, w.f0 * 2.0 ** (semitones / 12.0), 0.0) if semitones else None
    return w.render(f0, ratio)


def diatonic(f0: np.ndarray, pcs: tuple[int, ...], steps: int, ref_cents: float = 0.0) -> np.ndarray:
    """f0 moved by `steps` scale degrees in the key (third = 2, fifth = 4, octave = 7 in a seven-note scale),
    keeping the lead's own bends: each frame moves by the distance between its nearest scale note and the note
    `steps` above it."""
    shift = 2.0 ** (ref_cents / 1200.0)
    m = T.hz_to_midi(np.where(f0 > 0, f0 / shift, 0.0))
    notes = np.array(sorted(o * 12 + p for o in range(-1, 12) for p in pcs), dtype=float)
    out = np.zeros_like(f0)
    ok = ~np.isnan(m)
    if ok.any():
        idx = np.clip(np.searchsorted(notes, m[ok]), 1, len(notes) - 1)
        near = np.where(np.abs(notes[idx] - m[ok]) < np.abs(notes[idx - 1] - m[ok]), idx, idx - 1)
        per_oct = len(pcs)
        st = steps if per_oct == 7 else round(steps * per_oct / 7)
        tgt = notes[np.clip(near + st, 0, len(notes) - 1)]
        out[ok] = T.midi_to_hz(m[ok] + (tgt - notes[near])) * shift
    return out


# ── small helpers ────────────────────────────────────────────────────────────

def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.asarray(x, float) ** 2))) if np.asarray(x).size else 0.0


def active_rms_db(x: np.ndarray, sr: int, below: float = 40.0) -> float | None:
    """The RMS of the 10 ms frames within `below` dB of the loudest: the level of the singing, not the gaps."""
    x = np.asarray(x, float)
    x = x.mean(axis=1) if x.ndim == 2 else x
    hop = int(0.01 * sr)
    k = x.size // hop
    if k == 0:
        return None
    fr = (x[: k * hop].reshape(k, hop) ** 2).mean(axis=1)
    if fr.max() <= 0:
        return None
    keep = fr > fr.max() * 10 ** (-below / 10)
    return round(10 * math.log10(float(fr[keep].mean())), 2)


def phrases(x: np.ndarray, sr: int, gap_s: float = 0.25, min_s: float = 0.3) -> list[tuple[float, float]]:
    """Sung phrases: stretches where the voice below 3 kHz is within 35 dB of its loudest 10 ms frame (and above
    -55 dBFS), joined across gaps shorter than gap_s. Sibilants and breaths do not join or split phrases."""
    x = np.asarray(x, float)
    x = x.mean(axis=1) if x.ndim == 2 else x
    x = M.apply_curve(x, sr, M.lowpass_curve(3000.0, 4))     # the voice, not its sibilants and breaths
    hop = int(0.01 * sr)
    k = x.size // hop
    if k == 0:
        return []
    lv = 10 * np.log10(np.maximum((x[: k * hop].reshape(k, hop) ** 2).mean(axis=1), 1e-14))
    on = (lv > lv.max() - 35) & (lv > -55)
    runs, start = [], None
    for i, v in enumerate(np.append(on, False)):
        if v and start is None:
            start = i
        elif not v and start is not None:
            runs.append([start, i])
            start = None
    merged = []
    for a, b in runs:
        if merged and (a - merged[-1][1]) * 0.01 < gap_s:
            merged[-1][1] = b
        else:
            merged.append([a, b])
    return [(a * 0.01, b * 0.01) for a, b in merged if (b - a) * 0.01 >= min_s]


def _mono(x: np.ndarray) -> np.ndarray:
    return x.mean(axis=1) if x.ndim == 2 else x


def _fit_len(y: np.ndarray, n: int) -> np.ndarray:
    if y.shape[0] >= n:
        return y[:n]
    pad = [(0, n - y.shape[0])] + [(0, 0)] * (y.ndim - 1)
    return np.pad(y, pad)


def _stereo(x: np.ndarray) -> np.ndarray:
    return M.pan(x, 0.0) if x.ndim == 1 else x


# ── the stages ───────────────────────────────────────────────────────────────

class Context:
    def __init__(self, chain: dict, sr: int, out_dir: Path):
        self.chain, self.sr, self.out = chain, sr, out_dir
        self.pcs: tuple[int, ...] | None = None
        self.key_name: str | None = None
        self.ref_cents = 0.0
        self.lead: np.ndarray | None = None          # the dry, processed mono lead (after saturate)
        self.world: World | None = None
        self.notes: dict = {}

    def key(self, x: np.ndarray) -> tuple[int, ...]:
        if self.pcs is None:
            f0, _ = T.yin(x, self.sr)
            rc = T.parse_ref(self.chain["ref"])
            self.ref_cents = T.estimate_reference(f0) [0] if rc is None else rc
            if self.chain["key"].strip().lower() == "auto":
                name, pcs, r = T.detect_key(np.where(f0 > 0, f0 / 2 ** (self.ref_cents / 1200), 0))
                self.key_name, self.pcs = name, pcs
                self.notes["key"] = f"detected {name} (correlation {r}); check it, or write it into the chain"
            else:
                self.key_name, self.pcs = T.parse_key(self.chain["key"])
        return self.pcs

    def lead_world(self) -> World:
        if self.world is None:
            self.world = World(self.lead, self.sr)
        return self.world


def st_cleanup(x, s, ctx):
    sr = ctx.sr
    rep = {}
    y = M.apply_curve(x, sr, M.highpass_curve(s["highpass_hz"], 4))
    lvl = active_rms_db(y, sr)
    if lvl is None:
        raise VocalError("the take is silent")
    g = min(40.0, s["level_db"] - lvl)
    y = y * M.undb(g)
    rep["staging_gain_db"] = round(g, 2)
    y, gr = M.gate(y, sr, s["gate_db"], s["gate_range_db"])
    rep["gate_closed_share"] = gr["closed_share"]
    if s["denoise"] > 0:
        y, rep["denoise_db"] = denoise(y, sr, s["denoise"])
    return y, rep


def denoise(x: np.ndarray, sr: int, amount: float) -> tuple[np.ndarray, float]:
    """Gentle spectral noise reduction: the noise profile is the 10th percentile of each bin over the take
    (the quiet moments), and each bin is turned down where it sits close to that floor (never by more than
    12 dB x amount)."""
    from .resound import dsp

    X = dsp.stft(x)
    mag = np.abs(X)
    noise = np.percentile(mag, 10, axis=0)[None, :]
    floor = M.undb(-12.0 * amount)
    g = np.clip(1.0 - (amount * 1.5 * noise / np.maximum(mag, 1e-12)) ** 2, floor, 1.0)
    # smooth the gain over three frames so it does not flutter ("musical noise")
    g = (np.roll(g, 1, axis=0) + g + np.roll(g, -1, axis=0)) / 3
    y = dsp.istft(X * g, len(x))
    removed = 20 * math.log10(max(_rms(x), 1e-12) / max(_rms(y), 1e-12))
    return y, round(removed, 2)


def st_pitch(x, s, ctx):
    pcs = ctx.key(x)
    try:
        y, f0, target = T.world_retune(x, ctx.sr, pcs, s["speed_ms"], s["amount"], ref_cents=ctx.ref_cents)
    except T.TuneError as exc:
        raise VocalError(f"pitch: {exc}") from None
    shift = 2.0 ** (ctx.ref_cents / 1200.0)
    before = T.cents_off(np.where(f0 > 0, f0 / shift, 0), pcs)
    after = T.cents_off(np.where(target > 0, target / shift, 0), pcs)
    png = ctx.out / "pitch.png"
    T.pitch_picture(f0, target, pcs, png, f"ve vocal pitch: {ctx.key_name}, speed {s['speed_ms']:g} ms, "
                    f"amount {s['amount']:g}")
    return y, {"key": ctx.key_name, "ref_cents": ctx.ref_cents, "cents_before": before, "cents_after": after,
               "picture": str(png)}


def st_eq(x, s, ctx):
    mud, box = M.peak_curve(s["mud_hz"], s["mud_db"], s["mud_q"]), M.peak_curve(s["box_hz"], s["box_db"], s["box_q"])
    return M.apply_curve(x, ctx.sr, lambda f: mud(f) * box(f)), {}


def st_air(x, s, ctx):
    sr = ctx.sr
    y = M.apply_curve(x, sr, M.shelf_curve(s["shelf_hz"], s["shelf_db"]))
    rep = {}
    if s["exciter"] > 0:
        hi = M.apply_curve(x, sr, M.highpass_curve(3000.0, 4))
        gen = M.saturate(hi, sr, "soft", 14.0, 1.0, keep_level=False)
        gen = M.apply_curve(gen, sr, M.highpass_curve(s["shelf_hz"] / 2, 4))
        scale = _rms(hi) / max(_rms(gen), 1e-12)
        y = y + s["exciter"] * scale * gen
        rep["exciter_added_db"] = M.db(s["exciter"] * scale * _rms(gen) / max(_rms(x), 1e-12))
    return y, rep


def st_deess(x, s, ctx):
    """Split-band de-essing: per STFT frame, when the 5-9 kHz band (lo..hi) comes within threshold_db of the
    whole frame's level, that band alone is turned down by (excess x (1 - 1/ratio)), at most max_cut_db, with
    an instant attack and a 30 ms release."""
    from .resound import dsp

    sr = ctx.sr
    X = dsp.stft(x)
    f = dsp.freqs(sr)
    P = np.abs(X) ** 2
    band = (f >= s["lo_hz"]) & (f <= s["hi_hz"])
    eb = 10 * np.log10(np.maximum(P[:, band].sum(axis=1), 1e-20))
    et = 10 * np.log10(np.maximum(P.sum(axis=1), 1e-20))
    loud = eb > et.max() - 60
    excess = np.where(loud, eb - et - s["threshold_db"], 0.0)
    cut = np.clip(excess * (1 - 1 / s["ratio"]), 0.0, s["max_cut_db"])
    rel = math.exp(-(dsp.HOP / sr) / 0.03)
    sm = np.empty_like(cut)
    acc = 0.0
    for i, c in enumerate(cut):
        acc = c if c > acc else rel * acc + (1 - rel) * c
        sm[i] = acc
    shape = dsp.band_mask(f, s["lo_hz"], s["hi_hz"] * 1.3, edge_oct=1 / 3)
    g = M.undb(-sm[:, None] * shape[None, :])
    y = dsp.istft(X * g, len(x))
    return y, {"frames_cut_share": round(float((sm > 0.5).mean()), 3), "max_cut_db": round(float(sm.max()), 2)}


def st_compress(x, s, ctx):
    sr = ctx.sr
    before = active_rms_db(x, sr)
    y, peak = M.compress(x, sr, s["peak_threshold_db"], s["peak_ratio"], s["peak_attack_ms"], s["peak_release_ms"],
                         knee_db=3.0, detect="peak")
    y, level = M.compress(y, sr, s["level_threshold_db"], s["level_ratio"], s["level_attack_ms"],
                          s["level_release_ms"], knee_db=8.0, detect="rms")
    par = None
    if s["parallel_mix"] > 0:
        c, par = M.compress(x, sr, s["parallel_threshold_db"], s["parallel_ratio"], 1.0, 100.0, knee_db=6.0)
        c = c * (_rms(y) / max(_rms(c), 1e-12))
        y = y + s["parallel_mix"] * c
    after = active_rms_db(y, sr)
    mk = (before - after) if s["makeup"] == "auto" and before is not None and after is not None else (
        0.0 if s["makeup"] == "auto" else s["makeup"])
    y = y * M.undb(mk)
    return y, {"peak": peak, "level": level, "parallel": par, "makeup_db": round(mk, 2)}


def st_saturate(x, s, ctx):
    """Waveshaping, blended with the dry lead. tone_hz (0 = off) low-passes the shaped signal only, so the new
    harmonics stay out of the sibilance band the de-esser has just cleared."""
    wet = M.saturate(x, ctx.sr, s["mode"], s["drive_db"], 1.0)
    if s["tone_hz"]:
        wet = M.apply_curve(wet, ctx.sr, M.lowpass_curve(s["tone_hz"], 2))
    y = (1 - s["mix"]) * x + s["mix"] * wet
    y = y * (_rms(x) / max(_rms(y), 1e-12))
    ctx.lead = y
    return y, {"thd_added_db": M.db(_rms(y - x) / max(_rms(x), 1e-12))}


def st_double(x, s, ctx):
    sr = ctx.sr
    lead = x
    out = M.pan(lead, 0.0)
    made = []
    for v in s["voices"]:
        if abs(v["formant"] - 1.0) > 1e-6:
            w = ctx.lead_world()
            f0 = np.where(w.f0 > 0, w.f0 * 2.0 ** (v["cents"] / 1200.0), 0.0)
            c = w.render(f0, v["formant"])
            how = "world"
        elif v["cents"]:
            from .resound import dsp
            c = dsp.pitch(lead, v["cents"] / 100.0, sr)
            how = "phase vocoder"
        else:
            c, how = lead.copy(), "copy"
        c = M.delay(c, sr, v["delay_ms"] / 1000.0) * M.undb(v["gain_db"])
        out = out + M.pan(c, v["pan"])
        made.append({**v, "how": how})
    return out, {"voices": made}


def st_harmony(x, s, ctx):
    w = ctx.lead_world()
    pcs = ctx.key(ctx.lead)
    out = _stereo(x)
    made = []
    for v in s["voices"]:
        f0 = diatonic(w.f0, pcs, INTERVALS[v["interval"]], ctx.ref_cents)
        h = w.render(f0, v["formant"]) * M.undb(v["gain_db"])
        out = out + M.pan(h, v["pan"])
        made.append({**v, "key": ctx.key_name})
    return out, {"voices": made}


def st_effects(x, s, ctx):
    sr = ctx.sr
    rep = {}
    x = _stereo(x)
    lead = ctx.lead if ctx.lead is not None else _mono(x)
    if abs(s["formant"] - 1.0) > 1e-6:                   # a formant shift of the whole lead bus
        w = ctx.lead_world()
        shifted = w.render(None, s["formant"])
        x = x + M.pan(shifted - lead, 0.0)
        lead = shifted
        rep["formant"] = s["formant"]
    tail = 0.0
    wet = np.zeros_like(x)
    if s["throw_every"]:
        d = _delay_s(s["throw_delay"], ctx.chain["bpm"], "effects.throw_delay")
        ph = phrases(lead, sr)
        send = np.zeros_like(lead)
        thrown = []
        for i, (a, b) in enumerate(ph):
            if (i + 1) % s["throw_every"] == 0:
                ia, ib = int(max(a, b - s["throw_s"]) * sr), int(b * sr)
                seg = lead[ia:ib] * np.clip(np.arange(ib - ia) / (0.02 * sr), 0.0, 1.0)
                send[ia:ib] += seg
                thrown.append([round(a, 2), round(b, 2)])
        send = M.apply_curve(send, sr, lambda f: M.highpass_curve(300.0, 2)(f) * M.lowpass_curve(5000.0, 2)(f))
        taps = max(1, min(24, int(math.ceil(math.log(10 ** (-50 / 20)) / math.log(max(s["throw_feedback"], 1e-3))))))
        n = x.shape[0]
        tail = max(tail, taps * d)
        wet = np.pad(wet, ((0, int(tail * sr) + 1), (0, 0)))
        sendp = np.pad(send, (0, wet.shape[0] - n))
        for k in range(1, taps + 1):
            sh = int(round(k * d * sr))
            tap = np.roll(sendp, sh)
            tap[:sh] = 0.0
            wet += M.pan(tap * s["throw_feedback"] ** (k - 1) * M.undb(s["throw_db"]), -0.6 if k % 2 else 0.6)
        rep["throws"] = {"phrases": len(ph), "thrown": thrown, "delay_s": round(d, 4), "taps": taps}
    if s["reverb_db"] is not None:
        from .compose import reverb_ir

        ir = reverb_ir(sr, s["reverb_s"])
        ir = np.concatenate([np.zeros((int(s["predelay_ms"] / 1000 * sr), 2)), ir])
        send = M.apply_curve(_mono(x), sr, M.highpass_curve(200.0, 2))
        tail = max(tail, ir.shape[0] / sr)
        n = x.shape[0]
        rv = M.convolve(np.pad(send, (0, ir.shape[0])), ir) * M.undb(s["reverb_db"])
        if wet.shape[0] < rv.shape[0]:
            wet = np.pad(wet, ((0, rv.shape[0] - wet.shape[0]), (0, 0)))
        wet[: rv.shape[0]] += rv
        rep["reverb"] = {"rt60_s": s["reverb_s"], "wet_db": s["reverb_db"]}
    out = np.pad(x, ((0, wet.shape[0] - x.shape[0]), (0, 0))) + wet
    rep["tail_s"] = round(out.shape[0] / sr - x.shape[0] / sr, 3)
    if s["chops"]:
        rep["chops"] = write_chops(lead, sr, s["chops"], s["chops_pitch"], ctx)
    return out, rep


def write_chops(lead: np.ndarray, sr: int, count: int, semitones: float, ctx) -> dict:
    """Vocal chops for the beat: the processed dry lead is written as chops/lead.wav, its `count` loudest
    syllables (from onsets) become slices of a resound cut list (chops/cuts.json) pitched by `semitones`, one
    output places them on an eighth-note grid, and ve resound renders it into chops/render/."""
    from .resound import cutlist as CL, dsp

    d = ctx.out / "chops"
    d.mkdir(parents=True, exist_ok=True)
    wav = d / "lead.wav"
    T.save_wav(np.clip(lead / max(1.0, float(np.max(np.abs(lead))) / 0.89), -1, 1), sr, wav)
    sha = CL.sha256_file(wav)
    feat = dsp.frame_features(lead, sr)
    segs = dsp.segment(lead, sr, dsp.onsets(feat, threshold=0.2, gap_s=0.12, limit=64), limit=64)
    segs = sorted(segs, key=lambda g: -g["peak_db"])[:count]
    segs = sorted(segs, key=lambda g: g["onset"])
    if not segs:
        return {"note": "no syllables found to chop"}
    step = 60.0 / ctx.chain["bpm"] / 2 if ctx.chain["bpm"] else 0.25
    slices, place = [], []
    for i, g in enumerate(segs):
        a = g["hit"][0]
        b = min(g["tail"][1], a + 0.4, a + step * 1.9)
        if b - a < 0.05:
            continue
        ops = [{"op": "pitch", "semitones": semitones}] if semitones else []
        slices.append({"name": f"chop{i + 1:02d}", "id": "vocal-lead", "sha256": sha, "t": [round(a, 3), round(b, 3)],
                       "band": None, "layer": "full", "ops": ops + [{"op": "fade", "in": 0.003, "out": 0.02}]})
        place.append({"slice": slices[-1]["name"], "at": round(len(place) * step, 4)})
    cl = {"kind": "resound-cutlist", "version": 1, "sr": sr, "seed": ctx.chain["seed"], "mode": "guided",
          "note": "vocal chops written by ve vocal from the processed lead; edit and re-render with ve resound",
          "files": {sha: "lead.wav"}, "slices": slices,
          "outputs": [{"name": "chops", "place": place, "ops": [], "peak_db": -3.0}]}
    cuts = d / "cuts.json"
    cuts.write_text(json.dumps(cl, indent=1) + "\n", encoding="utf-8")
    rep = CL.render(cuts, d / "render", write_slices=True, slice_pictures=False)
    return {"cuts": str(cuts), "lead": str(wav), "slices": len(slices), "render": rep["out"],
            "output": rep["outputs"]["chops"]["wav"]}


RUN = {"cleanup": st_cleanup, "pitch": st_pitch, "eq": st_eq, "air": st_air, "deess": st_deess,
       "compress": st_compress, "saturate": st_saturate, "double": st_double, "harmony": st_harmony,
       "effects": st_effects}


# ── pictures ─────────────────────────────────────────────────────────────────

def stage_picture(before: np.ndarray, after: np.ndarray, sr: int, path: Path, title: str, lines: list[str]) -> None:
    """Before (top) and after (bottom) spectrograms on the same time axis, with the stage's numbers beside."""
    from PIL import Image, ImageDraw
    from .resound import pictures as P

    w, h = 1000, 260
    W, H = w + 380, 2 * h + 110
    im = Image.new("RGB", (W, H), P.BG)
    d = ImageDraw.Draw(im)
    d.text((10, 6), title, fill=P.FG)
    dur = max(before.shape[0], after.shape[0]) / sr
    for i, (lab, x) in enumerate((("before", before), ("after", after))):
        y0 = 40 + i * (h + 40)
        x = _mono(x)
        x = _fit_len(x, int(round(dur * sr)))
        P.draw_spectrogram(d, im, x, sr, (60, y0, 60 + w, y0 + h), lab, duration=dur)
    lo, hi = SIB
    for i in range(2):
        y0 = 40 + i * (h + 40)
        ya, yb = y0 + P.y_of_hz(hi, sr, h), y0 + P.y_of_hz(lo, sr, h)
        d.rectangle([60 + w + 3, ya, 60 + w + 8, yb], fill=(240, 150, 200))
    for j, ln in enumerate(lines):
        d.text((60 + w + 20, 40 + j * 16), ln, fill=P.FG if j == 0 else P.DIM)
    d.text((60 + w + 20, H - 40), "pink bar: the 5-9 kHz sibilance band", fill=P.DIM)
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def _lines(name: str, b: dict, a: dict, rep: dict) -> list[str]:
    out = [f"{name}", f"LUFS {b['lufs']} -> {a['lufs']}", f"true peak {b['true_peak_db']} -> {a['true_peak_db']} dBTP",
           f"sibilance (loudest 5%) {b['sib']['loudest_db']} -> {a['sib']['loudest_db']} dBFS",
           f"sibilance share {b['sib']['share_db']} -> {a['sib']['share_db']} dB", f"clipped {a['clipped']}"]
    for k, v in rep.items():
        if isinstance(v, dict) and "max_gr_db" in v:
            out.append(f"{k}: GR max {v['max_gr_db']} dB, mean {v['mean_gr_db']} dB")
        elif isinstance(v, (int, float, str)) and k not in ("picture",):
            out.append(f"{k}: {v}")
        elif k in ("cents_before", "cents_after") and isinstance(v, dict):
            out.append(f"{k}: median {v['median_abs_cents']} c, within 10c {v['within_10c']}")
    return out[:24]


# ── running a chain ──────────────────────────────────────────────────────────

def _stats(x: np.ndarray, sr: int) -> dict:
    m = M.meters(x, sr)
    m["sib"] = M.band_level(x, sr, *SIB)
    return m


def run(take: Path, out_dir: Path, chain: dict, pictures: bool = True, keep_stages: bool = False) -> dict:
    """Run a validated chain over a take. Writes into out_dir: vocal.wav (stereo, the whole chain), lead.wav
    (the dry processed lead after saturation, mono), chain.json (the chain as run, the key resolved),
    checks.json, stages/NN-<stage>.png, pitch.png, and with keep_stages stages/NN-<stage>.wav."""
    take, out_dir = Path(take).resolve(), Path(out_dir).resolve()
    chain = validate(copy.deepcopy(chain))
    sr = chain["sr"]
    outs = [out_dir / "vocal.wav", out_dir / "lead.wav", out_dir / "chain.json", out_dir / "checks.json"]
    if take in outs or take.parent == out_dir / "stages":
        raise VocalError("the output folder would overwrite the take; choose another -o")
    try:
        x = T.load_mono(take, sr)
    except T.TuneError as exc:
        raise VocalError(str(exc)) from None
    if x.size / sr > MAX_SECONDS:
        raise VocalError(f"the take is longer than {MAX_SECONDS:g} s")
    out_dir.mkdir(parents=True, exist_ok=True)
    ctx = Context(chain, sr, out_dir)
    first = _stats(x, sr)
    checks = {"take": str(take), "take_sha256": hashlib.sha256(take.read_bytes()).hexdigest(), "sr": sr,
              "preset": chain["preset"], "input": first, "stages": []}
    y, prev = x, first
    for i, st in enumerate(chain["stages"], 1):
        row = {"n": i, "stage": st["stage"], "on": st["on"]}
        if not st["on"]:
            if st["stage"] == "saturate" and y.ndim == 1:
                ctx.lead = y
            checks["stages"].append(row)
            continue
        before = y
        y, rep = RUN[st["stage"]](y, st, ctx)
        if not np.all(np.isfinite(y)):
            raise VocalError(f"stage {st['stage']} produced non-finite samples")
        a = _stats(y, sr)
        row.update({"report": rep, "after_stats": a})
        if pictures:
            png = out_dir / "stages" / f"{i:02d}-{st['stage']}.png"
            stage_picture(before, y, sr, png, f"{i}. {st['stage']}  ({chain['preset'] or 'custom'})",
                          _lines(st["stage"], prev, a, rep))
            row["picture"] = str(png)
        if keep_stages:
            p = out_dir / "stages" / f"{i:02d}-{st['stage']}.wav"
            T.save_wav(np.clip(y, -1, 1), sr, p, 1 if y.ndim == 1 else 2)
            row["wav"] = str(p)
        checks["stages"].append(row)
        prev = a
    if ctx.lead is None:
        ctx.lead = _mono(y)
    y = _stereo(y)
    o = chain["output"]
    if o["lufs"] is not None:
        cur = M.loudness(y, sr)
        if cur is not None:
            y = y * M.undb(o["lufs"] - cur)
    y, lim = M.limit(y, sr, o["peak_db"])
    lead = ctx.lead / max(1.0, float(np.max(np.abs(ctx.lead))) / M.undb(o["peak_db"]))
    T.save_wav(y, sr, out_dir / "vocal.wav", 2)
    T.save_wav(lead, sr, out_dir / "lead.wav")
    final = _stats(T.load_channels(out_dir / "vocal.wav", sr), sr)
    from .compose import lufs as ff_lufs
    final["lufs_ffmpeg"] = ff_lufs(out_dir / "vocal.wav")
    comp = next((r["report"] for r in checks["stages"] if r["stage"] == "compress" and r.get("on")), None)
    pitch = next((r["report"] for r in checks["stages"] if r["stage"] == "pitch" and r.get("on")), None)
    checks.update({"output": final, "limiter": lim,
                   "sibilance": {"band_hz": list(SIB), "before": first["sib"], "after": final["sib"]},
                   "compression": comp, "pitch": pitch, "notes": ctx.notes,
                   "files": {"vocal": str(out_dir / "vocal.wav"), "lead": str(out_dir / "lead.wav")}})
    resolved = copy.deepcopy(chain)
    if ctx.key_name and chain["key"].strip().lower() == "auto":
        resolved["note"] = f"key was auto; detected {ctx.key_name}"
    (out_dir / "chain.json").write_text(json.dumps(resolved, indent=1) + "\n", encoding="utf-8")
    (out_dir / "checks.json").write_text(json.dumps(checks, indent=1, default=_json) + "\n", encoding="utf-8")
    return checks


def _json(o):
    if isinstance(o, (np.floating, np.integer)):
        return o.item()
    if isinstance(o, tuple):
        return list(o)
    raise TypeError(type(o))


def render_report(c: dict) -> str:
    L = [f"ve vocal: {c['take']} ({c['preset'] or 'custom chain'}) -> {Path(c['files']['vocal']).parent}"]
    for r in c["stages"]:
        if not r["on"]:
            L.append(f"  {r['n']:>2}. {r['stage']:<9} off")
            continue
        a = r["after_stats"]
        rep = r["report"]
        extra = []
        if r["stage"] == "cleanup":
            extra.append(f"staged {rep['staging_gain_db']:+} dB, gate closed {rep['gate_closed_share']:.0%}")
        if r["stage"] == "pitch":
            extra.append(f"{rep['key']}: median {rep['cents_before']['median_abs_cents']} c off -> "
                         f"{rep['cents_after']['median_abs_cents']} c")
        if r["stage"] == "deess":
            extra.append(f"cut up to {rep['max_cut_db']} dB on {rep['frames_cut_share']:.0%} of frames")
        if r["stage"] == "compress":
            extra.append(f"peak GR max {rep['peak']['max_gr_db']} / mean {rep['peak']['mean_gr_db']} dB, level GR "
                         f"max {rep['level']['max_gr_db']} / mean {rep['level']['mean_gr_db']} dB, makeup {rep['makeup_db']} dB")
        if r["stage"] in ("double", "harmony"):
            extra.append(f"{len(rep['voices'])} voice(s)")
        if r["stage"] == "effects":
            if "throws" in rep:
                extra.append(f"{len(rep['throws']['thrown'])} throw(s)")
            if "chops" in rep:
                extra.append(f"chops: {rep['chops'].get('cuts', rep['chops'].get('note'))}")
        L.append(f"  {r['n']:>2}. {r['stage']:<9} LUFS {a['lufs']}, TP {a['true_peak_db']} dBTP, sibilance "
                 f"{a['sib']['loudest_db']} dBFS" + ("; " + "; ".join(extra) if extra else ""))
    o = c["output"]
    s = c["sibilance"]
    L.append(f"  result: {o['lufs']} LUFS (ffmpeg {o['lufs_ffmpeg']}), true peak {o['true_peak_db']} dBTP, "
             f"clipped {o['clipped']}, L/R correlation {o['correlation']}")
    L.append(f"  sibilance 5-9 kHz, loudest 5%: {s['before']['loudest_db']} -> {s['after']['loudest_db']} dBFS; "
             f"share {s['before']['share_db']} -> {s['after']['share_db']} dB")
    for k, v in c.get("notes", {}).items():
        L.append(f"  note ({k}): {v}")
    L.append("  These are measurements and pictures, not a listening test.")
    return "\n".join(L)


# ── a synthetic voice, for tests and as a clearly labelled placeholder ───────

PLACEHOLDER_LABEL = "SYNTHETIC PLACEHOLDER VOICE (generated by ve vocal placeholder; not a person singing)"


def synthetic_take(sr: int = 44100, seed: int = 3, bpm: float = 150.0, bars: int = 4, detune_cents: float = 30.0):
    """A sung-like test voice: additive harmonics shaped by vowel formants, a melody in A minor sung up to
    `detune_cents` off pitch with vibrato and scoops, "s" sibilants between notes, breaths, a 60 Hz hum and a
    noise floor. Deterministic. Returns (mono float array, metadata)."""
    rng = np.random.default_rng(seed)
    beat = 60.0 / bpm
    mel = [(69, 1), (72, 1), (71, 0.5), (69, 1.5), None, (67, 1), (69, 1), (72, 2), None,
           (76, 1), (74, 1), (72, 0.5), (71, 1.5), None, (69, 1), (67, 1), (69, 2), None]
    vowels = {"a": (800, 1200, 2500), "i": (300, 2300, 3000), "u": (350, 800, 2400), "e": (500, 1900, 2600)}
    vn = list(vowels)
    total = bars * 4 * beat + 1.0
    n = int(total * sr)
    y = np.zeros(n)
    t0 = 0.25
    notes = []
    for k, ev in enumerate((mel * 4)[: 9 * bars // 2 + 4]):
        if t0 > total - 0.6:
            break
        if ev is None:                                     # a sibilant and a breath between phrases
            a = int(t0 * sr)
            m = int(0.12 * sr)
            s_ = rng.standard_normal(m)
            S = np.fft.rfft(s_)
            f = np.fft.rfftfreq(m, 1 / sr)
            S *= np.exp(-0.5 * ((f - 7000) / 1500) ** 2)
            s_ = np.fft.irfft(S, m)
            s_ *= np.hanning(m) * (0.25 / max(np.max(np.abs(s_)), 1e-9))
            y[a: a + m] += s_[: max(0, min(m, n - a))]
            t0 += 1.0 * beat
            continue
        midi, dur = ev
        d = dur * beat * 0.92
        a, m = int(t0 * sr), int(d * sr)
        if a + m >= n:
            break
        tt = np.arange(m) / sr
        off = rng.uniform(-detune_cents, detune_cents) / 100.0
        scoop = -0.6 * np.exp(-tt / 0.06)
        vib = 0.35 * np.sin(2 * np.pi * 5.5 * tt) * np.clip(tt / 0.3, 0, 1)
        f0 = 440.0 * 2 ** ((midi + off + scoop + vib - 69) / 12)
        ph = 2 * np.pi * np.cumsum(f0) / sr
        F = vowels[vn[k % len(vn)]]
        voice = np.zeros(m)
        for h in range(1, 60):
            fh = h * f0.mean()
            if fh > sr / 2 - 500:
                break
            amp = sum(np.exp(-0.5 * ((fh - fc) / (80 + 0.08 * fc)) ** 2) * g for fc, g in zip(F, (1.0, 0.6, 0.3)))
            voice += (amp + 0.02) / h ** 0.6 * np.sin(h * ph)
        env = np.clip(tt / 0.03, 0, 1) * np.clip((d - tt) / 0.06, 0, 1)
        voice *= env * 0.5 / max(np.max(np.abs(voice)), 1e-9) * (0.8 + 0.4 * rng.random())
        y[a: a + m] += voice
        notes.append({"t": round(t0, 3), "midi": midi, "sung_off_cents": round(off * 100, 1), "beats": dur})
        t0 += dur * beat
    tt = np.arange(n) / sr
    y += 0.01 * np.sin(2 * np.pi * 60 * tt) + 0.002 * rng.standard_normal(n)
    y *= 0.5 / max(np.max(np.abs(y)), 1e-9)
    return y, {"label": PLACEHOLDER_LABEL, "key": "A minor", "bpm": bpm, "seed": seed, "sr": sr, "notes": notes}
