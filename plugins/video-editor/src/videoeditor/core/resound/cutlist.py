"""The cut list: the one file every `ve resound` mode writes and the only thing a render reads.

    {
      "version": 1, "kind": "resound-cutlist", "sr": 44100, "seed": 1, "mode": "guided",
      "files":   {"<sha256>": "path/to/source.wav"},          # where to find each source (relative to this file)
      "slices":  [{"name": "bell_ring", "id": "<source id>", "sha256": "<sha256 of the source file>",
                   "t": [0.05, 1.4], "band": [300, 6000], "layer": "harmonic",
                   "ops": [{"op": "stretch", "factor": 8}, {"op": "reverse"}]}],
      "outputs": [{"name": "drone", "place": [{"slice": "bell_ring", "at": 0.0, "gain_db": 0, "fade": [0.01, 0.3]}],
                   "ops": [], "peak_db": -1}]
    }

A slice is a time range (seconds) of one layer of one source, optionally cut to a frequency band, then put through
its operations in order. An output places slices on a timeline. Every slice names its source by id and sha256,
and the file's hash is checked before anything is read, so a render traces back to its sources and gives the
same samples every time (all randomness is seeded from the cut list's seed and the slice's and operation's
position).
"""
from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path

import numpy as np

from . import dsp, pictures

LAYERS = ("full", "harmonic", "percussive", "world-pitch", "world-envelope", "world-harmonic", "world-noise")
OPS = {   # op -> {param: (type, required)}
    "gain": {"db": (float, True)},
    "reverse": {},
    "stretch": {"factor": (float, True), "method": (str, False), "window_s": (float, False)},
    "freeze": {"at": (float, False), "length": (float, True)},
    "pitch": {"semitones": (float, True), "method": (str, False)},
    "crush": {"bits": (float, False), "rate": (float, False)},
    "granulate": {"grain_ms": (float, False), "density": (float, False), "length": (float, False),
                  "scan": (list, False), "spread": (float, False), "pitch_jitter": (float, False),
                  "reverse_prob": (float, False)},
    "cross": {"envelope_from": (str, True), "keep": (str, False), "amount": (float, False)},
    "world": {"f0_from": (str, False), "envelope_from": (str, False), "aperiodicity_from": (str, False),
              "f0_shift": (float, False), "f0_scale": (float, False)},
    "band": {"lo": (float, False), "hi": (float, False)},
    "fade": {"in": (float, False), "out": (float, False)},
    "trim": {"below_db": (float, False)},
    "loop": {"times": (int, True)},
    "normalize": {"peak_db": (float, False)},
    "glide": {"to": (float, True), "from": (float, False), "start": (float, False), "time": (float, False),
              "curve": (str, False)},
    "saturate": {"mode": (str, False), "drive": (float, False), "mix": (float, False)},
    "stutter": {"rate": (float, False), "bpm": (float, False), "note": (str, False), "times": (int, True),
                "length": (float, False), "start": (float, False), "shrink": (float, False),
                "gain_step_db": (float, False), "pitch_step": (float, False)},
    "formant": {"ratio": (float, True), "semitones": (float, False)},
    "filter_sweep": {"kind": (str, True), "from": (float, True), "to": (float, True), "q": (float, False),
                     "start": (float, False), "time": (float, False), "curve": (str, False), "poles": (int, False)},
}
NOTE_DIV = {"1/1": 1, "1/2": 2, "1/4": 4, "1/8": 8, "1/16": 16, "1/32": 32, "1/8t": 12, "1/16t": 24, "1/32t": 48}
_SHA = re.compile(r"^[0-9a-f]{64}$")
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
MAX_SECONDS = 600.0


class ResoundError(Exception):
    pass


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


# ── validation ───────────────────────────────────────────────────────────────

def _num(v, what):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ResoundError(f"{what} must be a number, got {v!r}")
    return float(v)


def relative_files(cl: dict, base: Path) -> dict:
    """Write the cut list's file paths relative to the folder it is saved in, so the folder can move."""
    import os
    base = Path(base).resolve()
    cl["files"] = {sha: os.path.relpath(Path(p).resolve(), base) for sha, p in cl["files"].items()}
    return cl


def validate(cl: dict) -> dict:
    """Check a cut list and fill its defaults. Raises ResoundError naming the first problem."""
    if not isinstance(cl, dict) or cl.get("kind", "resound-cutlist") != "resound-cutlist":
        raise ResoundError("not a resound cut list (kind must be 'resound-cutlist')")
    if cl.get("version", 1) != 1:
        raise ResoundError(f"unsupported cut list version {cl.get('version')!r}")
    cl.setdefault("kind", "resound-cutlist")
    cl.setdefault("version", 1)
    cl["sr"] = int(cl.get("sr", 44100))
    if not 8000 <= cl["sr"] <= 192000:
        raise ResoundError("sr must be 8000 to 192000")
    cl["seed"] = int(cl.get("seed", 1))
    files = cl.get("files") or {}
    if not isinstance(files, dict):
        raise ResoundError("files must map sha256 -> path")
    for k in files:
        if not _SHA.match(str(k)):
            raise ResoundError(f"files: {k!r} is not a sha256")
    slices = cl.get("slices") or []
    if not isinstance(slices, list) or not slices:
        raise ResoundError("a cut list needs at least one slice")
    names = set()
    for i, s in enumerate(slices):
        where = f"slice {i + 1}"
        if not isinstance(s, dict):
            raise ResoundError(f"{where}: must be an object")
        name = s.get("name")
        if not isinstance(name, str) or not _NAME.match(name):
            raise ResoundError(f"{where}: name must be 1-64 letters, digits, _ . - (got {name!r})")
        if name in names:
            raise ResoundError(f"slice name {name!r} is used twice")
        names.add(name)
        where = f"slice {name!r}"
        if not _SHA.match(str(s.get("sha256", ""))):
            raise ResoundError(f"{where}: sha256 of its source is required")
        if s["sha256"] not in files:
            raise ResoundError(f"{where}: no entry in files for its sha256")
        if not isinstance(s.get("id"), str) or not s["id"]:
            raise ResoundError(f"{where}: id (the source's catalog id, or a label) is required")
        t = s.get("t")
        if not (isinstance(t, list) and len(t) == 2):
            raise ResoundError(f"{where}: t must be [start, end] in seconds")
        a, b = _num(t[0], f"{where} t"), _num(t[1], f"{where} t")
        if not 0 <= a < b:
            raise ResoundError(f"{where}: t must satisfy 0 <= start < end")
        s["t"] = [a, b]
        bd = s.get("band")
        if bd is not None:
            if not (isinstance(bd, list) and len(bd) == 2):
                raise ResoundError(f"{where}: band must be [lo_hz, hi_hz] or null")
            lo, hi = _num(bd[0], f"{where} band"), _num(bd[1], f"{where} band")
            if not 0 <= lo < hi:
                raise ResoundError(f"{where}: band must satisfy 0 <= lo < hi")
            s["band"] = [lo, hi]
        else:
            s["band"] = None
        layer = s.setdefault("layer", "full")
        if layer not in LAYERS and not (isinstance(layer, str) and re.match(r"^stem:[a-z_]+$", layer)):
            raise ResoundError(f"{where}: layer must be one of {', '.join(LAYERS)} or stem:<name>")
        ops = s.setdefault("ops", [])
        if not isinstance(ops, list):
            raise ResoundError(f"{where}: ops must be a list")
        for j, o in enumerate(ops):
            _check_op(o, f"{where} op {j + 1}")
    for s in slices:
        for o in s["ops"]:
            for key in ("envelope_from", "f0_from", "aperiodicity_from"):
                ref = o.get(key)
                if ref not in (None, "self") and ref not in names:
                    raise ResoundError(f"slice {s['name']!r}: {o['op']}.{key} names no slice: {ref!r}")
    _check_cycles(slices)
    outputs = cl.get("outputs") or []
    if not isinstance(outputs, list) or not outputs:
        raise ResoundError("a cut list needs at least one output")
    onames = set()
    for o in outputs:
        name = o.get("name") if isinstance(o, dict) else None
        if not isinstance(name, str) or not _NAME.match(name) or name in onames:
            raise ResoundError(f"output name {name!r} is missing, invalid or used twice")
        onames.add(name)
        place = o.get("place")
        if not isinstance(place, list) or not place:
            raise ResoundError(f"output {name!r}: place must list at least one slice")
        for p in place:
            if not isinstance(p, dict) or p.get("slice") not in names:
                raise ResoundError(f"output {name!r}: places an unknown slice {p.get('slice') if isinstance(p, dict) else p!r}")
            p["at"] = _num(p.get("at", 0.0), f"output {name!r} at")
            if p["at"] < 0:
                raise ResoundError(f"output {name!r}: at must be >= 0")
            p["gain_db"] = _num(p.get("gain_db", 0.0), f"output {name!r} gain_db")
            fd = p.get("fade")
            if fd is not None and not (isinstance(fd, list) and len(fd) == 2):
                raise ResoundError(f"output {name!r}: fade must be [in_s, out_s]")
        o.setdefault("ops", [])
        for j, op in enumerate(o["ops"]):
            _check_op(op, f"output {name!r} op {j + 1}")
            if op["op"] in ("cross", "world"):
                raise ResoundError(f"output {name!r}: {op['op']} belongs on a slice, not an output")
        if o.get("peak_db", -1.0) is not None:
            o["peak_db"] = _num(o.get("peak_db", -1.0), f"output {name!r} peak_db")
            if o["peak_db"] > 0:
                raise ResoundError(f"output {name!r}: peak_db must be <= 0")
    return cl


def _check_op(o, where):
    if not isinstance(o, dict) or o.get("op") not in OPS:
        raise ResoundError(f"{where}: unknown op {o.get('op') if isinstance(o, dict) else o!r}; "
                           f"ops are {', '.join(OPS)}")
    spec = OPS[o["op"]]
    for k in o:
        if k != "op" and k not in spec:
            raise ResoundError(f"{where} ({o['op']}): unknown parameter {k!r}; it takes {', '.join(spec) or 'none'}")
    for k, (typ, req) in spec.items():
        if req and k not in o:
            raise ResoundError(f"{where} ({o['op']}): {k} is required")
        if k in o:
            v = o[k]
            if typ is float:
                _num(v, f"{where} ({o['op']}).{k}")
            elif typ is int and (isinstance(v, bool) or not isinstance(v, int)):
                raise ResoundError(f"{where} ({o['op']}).{k} must be an integer")
            elif typ is str and not isinstance(v, str):
                raise ResoundError(f"{where} ({o['op']}).{k} must be text")
            elif typ is list and not (isinstance(v, list) and len(v) == 2):
                raise ResoundError(f"{where} ({o['op']}).{k} must be [a, b]")
    lim = {"stretch": [("factor", 0.05, 1000)], "pitch": [("semitones", -60, 60)], "freeze": [("length", 0.01, 300)],
           "loop": [("times", 1, 64)], "granulate": [("length", 0.01, 300)],
           "glide": [("to", -48, 48), ("from", -48, 48), ("start", 0, 600), ("time", 0.001, 600)],
           "saturate": [("drive", 0, 48), ("mix", 0, 1)],
           "stutter": [("times", 1, 128), ("rate", 0.25, 64), ("bpm", 40, 300), ("length", 0.005, 10),
                       ("start", 0, 600), ("shrink", 0, 0.9), ("gain_step_db", -24, 6), ("pitch_step", -12, 12)],
           "formant": [("ratio", 0.4, 2.5), ("semitones", -36, 36)],
           "filter_sweep": [("from", 20, 20000), ("to", 20, 20000), ("q", 0.3, 30), ("start", 0, 600),
                            ("time", 0.001, 600)]}
    for k, lo, hi in lim.get(o["op"], []):
        if k in o and not lo <= o[k] <= hi:
            raise ResoundError(f"{where} ({o['op']}): {k} must be {lo} to {hi}")
    if o.get("curve", "linear") not in ("linear", "exp", "log"):
        raise ResoundError(f"{where} ({o['op']}): curve is linear, exp or log")
    if o["op"] == "saturate":
        from .. import mixdsp
        if o.get("mode", "soft") not in mixdsp.SAT_MODES:
            raise ResoundError(f"{where} (saturate): mode is {', '.join(mixdsp.SAT_MODES)}")
    if o["op"] == "stutter":
        if ("rate" in o) == ("note" in o or "bpm" in o):
            raise ResoundError(f"{where} (stutter): give rate (repeats per second), or bpm and note (e.g. 1/16)")
        if "note" in o and ("bpm" not in o or o["note"] not in NOTE_DIV):
            raise ResoundError(f"{where} (stutter): note is one of {', '.join(NOTE_DIV)}, with bpm")
    if o["op"] == "filter_sweep":
        if o["kind"] not in ("lowpass", "highpass"):
            raise ResoundError(f"{where} (filter_sweep): kind is lowpass or highpass")
        if o.get("poles", 4) not in (2, 4):
            raise ResoundError(f"{where} (filter_sweep): poles is 2 or 4")
    if o["op"] == "crush" and not (o.get("bits") or o.get("rate")):
        raise ResoundError(f"{where} (crush): give bits, rate or both")
    if o["op"] == "stretch" and o.get("method", "auto") not in ("auto", "pv", "paul"):
        raise ResoundError(f"{where} (stretch): method is auto, pv or paul")
    if o["op"] == "cross" and o.get("keep", "all") not in ("all", "pitch", "noise"):
        raise ResoundError(f"{where} (cross): keep is all, pitch or noise")


def _deps(s):
    return {o.get(k) for o in s["ops"] for k in ("envelope_from", "f0_from", "aperiodicity_from")} - {None, "self"}


def _check_cycles(slices):
    by = {s["name"]: s for s in slices}
    state = {}

    def visit(n, path):
        if state.get(n) == 1:
            raise ResoundError("slices refer to each other in a loop: " + " -> ".join(path + [n]))
        if state.get(n) == 2:
            return
        state[n] = 1
        for d in _deps(by[n]):
            visit(d, path + [n])
        state[n] = 2

    for n in by:
        visit(n, [])


def load(path: Path) -> dict:
    try:
        cl = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ResoundError(f"cannot read {path}: {exc}") from None
    return validate(cl)


# ── rendering ────────────────────────────────────────────────────────────────

def _load_audio(path: Path, sr: int) -> np.ndarray:
    from videoeditor.core import tune as T

    try:
        return T.load_mono(path, sr)
    except T.TuneError as exc:
        raise ResoundError(str(exc)) from None


def op_label(o: dict) -> str:
    args = ", ".join(f"{k}={v}" for k, v in o.items() if k != "op")
    return f"{o['op']}({args})" if args else o["op"]


class Renderer:
    def __init__(self, cl: dict, base_dir: Path, cache_dir: Path | None = None):
        self.cl = cl
        self.sr = cl["sr"]
        self.base = Path(base_dir)
        self.cache_dir = Path(cache_dir) if cache_dir else None
        self.paths: dict[str, Path] = {}
        self._src: dict[str, np.ndarray] = {}
        self._layers: dict[tuple[str, str], np.ndarray] = {}
        self._slices: dict[str, np.ndarray] = {}
        self.stages: dict[str, list[tuple[str, np.ndarray]]] = {}
        self.by_name = {s["name"]: s for s in cl["slices"]}
        self.index = {s["name"]: i for i, s in enumerate(cl["slices"])}
        self.scaled: dict[str, float] = {}

    def path(self, sha: str) -> Path:
        if sha not in self.paths:
            p = Path(self.cl["files"][sha])
            p = p if p.is_absolute() else (self.base / p)
            if not p.is_file():
                raise ResoundError(f"source file not found: {p}")
            got = sha256_file(p)
            if got != sha:
                raise ResoundError(f"{p}: sha256 is {got[:12]}..., the cut list expects {sha[:12]}...: "
                                   "the source changed or the wrong file is named")
            self.paths[sha] = p
        return self.paths[sha]

    def source(self, sha: str) -> np.ndarray:
        if sha not in self._src:
            self._src[sha] = _load_audio(self.path(sha), self.sr)
        return self._src[sha]

    def layer(self, sha: str, layer: str) -> np.ndarray:
        key = (sha, layer)
        if key in self._layers:
            return self._layers[key]
        x = self.source(sha)
        if layer == "full":
            y = x
        elif layer in ("harmonic", "percussive"):
            h, p = dsp.hpss(x)
            self._layers[(sha, "harmonic")], self._layers[(sha, "percussive")] = h, p
            return self._layers[key]
        elif layer.startswith("world-"):
            from . import world

            try:
                y = world.layer(x, self.sr, layer[6:])
            except world.WorldMissing as exc:
                raise ResoundError(str(exc)) from None
        elif layer.startswith("stem:"):
            y = self._stem(sha, layer[5:])
        else:
            raise ResoundError(f"unknown layer {layer!r}")
        self._layers[key] = y
        return y

    def _stem(self, sha: str, name: str) -> np.ndarray:
        from videoeditor.core import stems

        out = (self.cache_dir or self.base / ".stems")
        try:
            got = stems.separate(self.path(sha), out, [name])
        except SystemExit as exc:                     # stems.separate exits with the install hint
            raise ResoundError(f"stem layers need Demucs: {exc}") from None
        return _load_audio(got[name], self.sr)

    def rng(self, slice_name: str, op_index: int):
        return np.random.default_rng([self.cl["seed"], self.index.get(slice_name, 999), op_index])

    def slice(self, name: str) -> np.ndarray:
        if name in self._slices:
            return self._slices[name]
        s = self.by_name[name]
        src = self.layer(s["sha256"], s["layer"])
        dur = len(src) / self.sr
        a, b = s["t"]
        if a >= dur:
            raise ResoundError(f"slice {name!r}: starts at {a} s but {s['id']} lasts {dur:.3f} s")
        x = src[int(a * self.sr): int(min(b, dur) * self.sr)].copy()
        if s["band"]:
            # Fade the cut before filtering too: an abrupt edge is broadband, and would leak through any band.
            x = dsp.band(dsp.fade(x, self.sr, 0.005, 0.005), self.sr, *s["band"])
        x = dsp.fade(x, self.sr, 0.005 if s["band"] else 0.002, 0.005 if s["band"] else 0.002)
        if not np.all(np.isfinite(x)):
            raise ResoundError(f"slice {name!r}: the {s['layer']} layer of {s['id']} has non-finite samples")
        where = f"{s['id']} {a:g}-{min(b, dur):g} s" + (f", {s['band'][0]:g}-{s['band'][1]:g} Hz" if s["band"] else "") \
            + ("" if s["layer"] == "full" else f", {s['layer']}")
        stages = [(f"cut: {where}", x)]
        for j, o in enumerate(s["ops"]):
            x = self.apply(o, x, name, j)
            if not np.all(np.isfinite(x)):
                raise ResoundError(f"slice {name!r}: {o['op']} produced non-finite samples")
            if len(x) > MAX_SECONDS * self.sr:
                raise ResoundError(f"slice {name!r}: longer than {MAX_SECONDS:g} s after {o['op']}")
            stages.append((op_label(o), x))
        self._slices[name] = x
        self.stages[name] = stages
        return x

    def apply(self, o: dict, x: np.ndarray, name: str, j: int) -> np.ndarray:
        from ..mixdsp import MixError

        try:
            return self._apply(o, x, name, j)
        except (dsp.DSPError, MixError) as exc:
            raise ResoundError(f"{name}: {o['op']}: {exc}") from None

    def _apply(self, o: dict, x: np.ndarray, name: str, j: int) -> np.ndarray:
        sr, op = self.sr, o["op"]
        if len(x) == 0:
            return x
        if op == "gain":
            return x * 10 ** (o["db"] / 20)
        if op == "reverse":
            return x[::-1].copy()
        if op == "stretch":
            f = float(o["factor"])
            method = o.get("method", "auto")
            if method == "paul" or (method == "auto" and f >= 3):
                return dsp.stretch_paul(x, sr, f, self.rng(name, j), o.get("window_s", 0.25))
            return dsp.stretch_pv(x, f)
        if op == "freeze":
            at = o.get("at", len(x) / sr / 2)
            return dsp.freeze(x, sr, min(max(0.0, at), len(x) / sr), o["length"], self.rng(name, j))
        if op == "pitch":
            return dsp.pitch(x, o["semitones"], sr, self.rng(name, j), o.get("method", "auto"))
        if op == "crush":
            return dsp.crush(x, sr, o.get("bits"), o.get("rate"))
        if op == "granulate":
            return dsp.granulate(x, sr, self.rng(name, j), o.get("grain_ms", 40.0), o.get("density", 80.0),
                                 o.get("length"), tuple(o.get("scan", (0.0, 1.0))), o.get("spread", 0.05),
                                 o.get("pitch_jitter", 0.0), o.get("reverse_prob", 0.0))
        if op == "cross":
            keep = o.get("keep", "all")
            carrier = x
            if keep in ("pitch", "noise"):
                h, p = dsp.hpss(x)
                carrier = h if keep == "pitch" else p
            return dsp.cross(carrier, self.slice(o["envelope_from"]), o.get("amount", 1.0))
        if op == "world":
            from . import world

            def donor(key):
                ref = o.get(key)
                return None if ref in (None, "self") else self.slice(ref)

            try:
                return world.swap(x, sr, donor("f0_from"), donor("envelope_from"), donor("aperiodicity_from"),
                                  o.get("f0_shift", 0.0), o.get("f0_scale", 1.0))
            except world.WorldMissing as exc:
                raise ResoundError(str(exc)) from None
        if op == "band":
            return dsp.band(x, sr, o.get("lo"), o.get("hi"))
        if op == "fade":
            return dsp.fade(x, sr, o.get("in", 0.002), o.get("out", 0.002))
        if op == "trim":
            lev, hop_s = dsp.level_curve(x, sr)
            alive = np.nonzero(lev > o.get("below_db", -60.0))[0]
            if not alive.size:
                return x[:0]
            return dsp.fade(x[int(alive[0] * hop_s * sr): int((alive[-1] + 2) * hop_s * sr)], sr)
        if op == "loop":
            return np.tile(x, int(o["times"]))
        if op == "normalize":
            pk = float(np.max(np.abs(x)))
            return x * (10 ** (o.get("peak_db", -1.0) / 20) / pk) if pk > 0 else x
        if op == "glide":
            return dsp.glide(x, sr, o["to"], o.get("from", 0.0), o.get("start", 0.0), o.get("time"),
                             o.get("curve", "exp"))
        if op == "saturate":
            from .. import mixdsp
            return mixdsp.saturate(x, sr, o.get("mode", "soft"), o.get("drive", 12.0), o.get("mix", 1.0))
        if op == "stutter":
            rate = o["rate"] if "rate" in o else o["bpm"] / 60.0 * NOTE_DIV[o["note"]] / 4.0
            return dsp.stutter(x, sr, rate, o["times"], o.get("length"), o.get("start", 0.0), o.get("shrink", 0.0),
                               o.get("gain_step_db", 0.0), o.get("pitch_step", 0.0))
        if op == "formant":
            from . import world
            try:
                return world.formant(x, sr, o["ratio"], o.get("semitones", 0.0))
            except world.WorldMissing as exc:
                raise ResoundError(str(exc)) from None
        if op == "filter_sweep":
            return dsp.filter_sweep(x, sr, o["kind"], o["from"], o["to"], o.get("q", 4.0), o.get("start", 0.0),
                                    o.get("time"), o.get("curve", "linear"), o.get("poles", 4))
        raise ResoundError(f"unknown op {op!r}")

    def output(self, o: dict) -> np.ndarray:
        parts = []
        for p in o["place"]:
            y = self.slice(p["slice"])
            if p.get("fade"):
                y = dsp.fade(y, self.sr, float(p["fade"][0]), float(p["fade"][1]))
            parts.append((int(round(p["at"] * self.sr)), y * 10 ** (p["gain_db"] / 20)))
        n = max(a + len(y) for a, y in parts)
        if n > MAX_SECONDS * self.sr:
            raise ResoundError(f"output {o['name']!r} is longer than {MAX_SECONDS:g} s")
        mix = np.zeros(n)
        for a, y in parts:
            mix[a:a + len(y)] += y
        for j, op in enumerate(o["ops"]):
            mix = self.apply(op, mix, "out:" + o["name"], j)
        pk = float(np.max(np.abs(mix))) if len(mix) else 0.0
        if o.get("peak_db") is not None:
            if pk > 0:
                mix = mix * (10 ** (o["peak_db"] / 20) / pk)
        elif pk > 10 ** (-0.1 / 20):                 # left at its own level, but never written clipped
            mix = mix * (10 ** (-1 / 20) / pk)
            self.scaled[o["name"]] = round(20 * math.log10(pk) + 1, 1)
        return mix


def _measure(x: np.ndarray, sr: int) -> dict:
    pk = float(np.max(np.abs(x))) if len(x) else 0.0
    rms = float(np.sqrt(np.mean(x ** 2))) if len(x) else 0.0
    feat = dsp.summarise(dsp.frame_features(x, sr)) if len(x) >= dsp.N_FFT else {}
    return {"seconds": round(len(x) / sr, 3), "peak_db": round(20 * math.log10(pk), 1) if pk > 0 else None,
            "rms_db": round(20 * math.log10(rms), 1) if rms > 0 else None,
            "clipped": int(np.sum(np.abs(x) >= 0.9999)), **{k: v for k, v in feat.items() if k != "rms_db"}}


def render(cutlist_path: Path, out_dir: Path, write_slices: bool = True, slice_pictures: bool = True,
           cache_dir: Path | None = None) -> dict:
    """Render every output of a cut list into out_dir: outputs/<name>.wav, .png (spectrogram) and .json (report
    and lineage); slices/<name>.wav; pictures/<slice>.png (before and after each operation); lineage.png; and
    render.json, the summary."""
    from videoeditor.core import tune as T

    cutlist_path = Path(cutlist_path)
    cl = load(cutlist_path)
    r = Renderer(cl, cutlist_path.resolve().parent, cache_dir)
    sr = cl["sr"]
    out_dir = Path(out_dir)
    (out_dir / "outputs").mkdir(parents=True, exist_ok=True)
    reports = {}
    for o in cl["outputs"]:
        y = r.output(o)
        wav = out_dir / "outputs" / f"{o['name']}.wav"
        T.save_wav(y, sr, wav)
        png = out_dir / "outputs" / f"{o['name']}.png"
        pictures.spectrogram_png(y, sr, png, f"{o['name']}  ({len(y) / sr:.2f} s)")
        lineage = []
        for p in o["place"]:
            s = r.by_name[p["slice"]]
            lineage.append({"slice": s["name"], "id": s["id"], "sha256": s["sha256"], "t": s["t"], "band": s["band"],
                            "layer": s["layer"], "ops": [op_label(x) for x in s["ops"]]
                            + [f"{k}<-{x[k]}" for x in s["ops"] for k in ("envelope_from", "f0_from", "aperiodicity_from")
                               if x.get(k) not in (None, "self")],
                            "at": p["at"], "gain_db": p["gain_db"]})
        used, stack = [], [p["slice"] for p in o["place"]]          # placed slices and every donor they used
        while stack:
            n = stack.pop()
            if n not in used:
                used.append(n)
                stack.extend(_deps(r.by_name[n]))
        rep = {"name": o["name"], "wav": str(wav), "spectrogram": str(png), **_measure(y, sr),
               "scaled_down_db": r.scaled.get(o["name"]),
               "sources": sorted({(r.by_name[n]["id"], r.by_name[n]["sha256"]) for n in used}), "lineage": lineage}
        rep["sources"] = [{"id": i, "sha256": h} for i, h in rep["sources"]]
        (out_dir / "outputs" / f"{o['name']}.json").write_text(json.dumps(rep, indent=1) + "\n", encoding="utf-8")
        reports[o["name"]] = rep
    slice_files = {}
    for name in r.stages:
        if write_slices:
            p = out_dir / "slices" / f"{name}.wav"
            T.save_wav(r._slices[name], sr, p)
            slice_files[name] = str(p)
        if slice_pictures:
            s = r.by_name[name]
            pictures.stages_png(r.stages[name], sr, out_dir / "pictures" / f"{name}.png",
                                f"slice {name}: {s['id']} (sha256 {s['sha256'][:12]}...)")
    # Lineage: every source used, the slices cut from it, and which outputs used them (directly or as donors).
    used = [s for s in cl["slices"] if s["name"] in r.stages]
    srcs, seen = [], set()
    for s in used:
        if s["sha256"] not in seen:
            seen.add(s["sha256"])
            srcs.append({"key": s["sha256"], "label": s["id"], "audio": r.source(s["sha256"]), "sr": sr})
    lin_png = out_dir / "lineage.png"
    outs = []
    for o in cl["outputs"]:
        names, stack = [], [p["slice"] for p in o["place"]]
        while stack:
            n = stack.pop()
            if n not in names:
                names.append(n)
                stack.extend(_deps(r.by_name[n]))
        outs.append({"name": o["name"], "slices": names})
    pictures.lineage_png(srcs, [{"name": s["name"], "key": s["sha256"], "t": s["t"], "band": s["band"], "ops": s["ops"]}
                                for s in used], outs, lin_png)
    summary = {"cutlist": str(cutlist_path), "out": str(out_dir), "sr": sr, "seed": cl["seed"],
               "mode": cl.get("mode", "guided"), "outputs": reports, "slices": slice_files,
               "lineage_png": str(lin_png),
               "sources": [{"id": s["label"], "sha256": s["key"], "path": str(r.paths[s["key"]])} for s in srcs]}
    (out_dir / "render.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")
    return summary


def render_report(rep: dict) -> str:
    lines = [f"ve resound render: {rep['cutlist']} -> {rep['out']} (seed {rep['seed']}, {rep['mode']})"]
    for name, o in rep["outputs"].items():
        lines.append(f"  {name}: {o['seconds']} s, peak {o['peak_db']} dB, rms {o['rms_db']} dB, "
                     f"centroid {o.get('centroid_hz')} Hz, flatness {o.get('flatness')}"
                     + (f", CLIPPED {o['clipped']}" if o["clipped"] else ""))
        lines.append("      from " + "; ".join(sorted({x['id'] for x in o['sources']})))
    lines.append(f"  pictures: outputs/*.png, pictures/<slice>.png (before/after each op), {Path(rep['lineage_png']).name}")
    return "\n".join(lines)
