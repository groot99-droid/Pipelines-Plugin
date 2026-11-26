"""Pictures for `ve resound` (numpy and Pillow): a spectrogram with readable axes (seconds, Hz on a log scale),
the before-and-after strip of every operation on a slice, and the lineage diagram (which slices of which
sources made which output). These are how an assistant looks at what it cannot hear."""
from __future__ import annotations

import math

import numpy as np

from . import dsp

_ANCHORS = [(0.0, (0, 0, 4)), (0.25, (60, 10, 100)), (0.5, (180, 40, 90)), (0.75, (250, 140, 30)),
            (1.0, (252, 255, 164))]
BG, FG, DIM = (14, 14, 18), (225, 225, 230), (120, 120, 132)
PALETTE = [(240, 110, 90), (90, 170, 240), (140, 210, 120), (245, 200, 80), (200, 130, 240), (90, 220, 210),
           (240, 150, 200), (180, 180, 120)]
F_LO = 20.0


def _cmap(v: np.ndarray) -> np.ndarray:
    v = np.clip(v, 0, 1)
    out = np.zeros(v.shape + (3,))
    for (a, ca), (b, cb) in zip(_ANCHORS, _ANCHORS[1:]):
        m = (v >= a) & (v <= b)
        t = ((v - a) / (b - a))[m][:, None]
        out[m] = np.array(ca) * (1 - t) + np.array(cb) * t
    return out.astype(np.uint8)


def spec_image(x: np.ndarray, sr: int, w: int, h: int, floor_db: float = -90.0):
    """The spectrogram as an RGB array (h, w): log frequency from 20 Hz to Nyquist upwards, 0 dB = the
    loudest cell of this sound."""
    if len(x) < dsp.N_FFT:
        x = np.concatenate([x, np.zeros(dsp.N_FFT - len(x))])
    S = np.abs(dsp.stft(x)) + 1e-12
    db = 20 * np.log10(S / S.max())
    f = dsp.freqs(sr)
    nyq = sr / 2
    rows = F_LO * (nyq / F_LO) ** (np.arange(h)[::-1] / max(1, h - 1))
    bins = np.clip(np.searchsorted(f, rows), 0, len(f) - 1)
    cols = np.clip((np.arange(w) * S.shape[0] / w).astype(int), 0, S.shape[0] - 1)
    img = db[cols][:, bins].T                                          # (h, w)
    return _cmap((img - floor_db) / -floor_db)


def y_of_hz(hz: float, sr: int, h: int) -> float:
    nyq = sr / 2
    hz = min(max(hz, F_LO), nyq)
    return (1 - math.log(hz / F_LO) / math.log(nyq / F_LO)) * (h - 1)


def draw_spectrogram(d, im, x: np.ndarray, sr: int, box: tuple[int, int, int, int], title: str = "",
                     duration: float | None = None, ticks: bool = True):
    """Paste a spectrogram into `box` (x0, y0, x1, y1) of image `im` with time and frequency axes."""
    from PIL import Image

    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    im.paste(Image.fromarray(spec_image(x, sr, w, h)), (x0, y0))
    d.rectangle([x0 - 1, y0 - 1, x1, y1], outline=DIM)
    if title:
        d.text((x0, y0 - 14), title, fill=FG)
    if not ticks:
        return
    for hz in (50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000):
        if hz < sr / 2:
            y = y0 + y_of_hz(hz, sr, h)
            d.line([x0 - 4, y, x0, y], fill=DIM)
            d.text((x0 - 40, y - 6), f"{hz // 1000}k" if hz >= 1000 else str(hz), fill=DIM)
    dur = duration if duration is not None else len(x) / sr
    step = _nice_step(dur)
    t = 0.0
    while t <= dur + 1e-9:
        xx = x0 + w * t / dur if dur > 0 else x0
        d.line([xx, y1, xx, y1 + 4], fill=DIM)
        d.text((xx - 8, y1 + 5), f"{t:g}s", fill=DIM)
        t = round(t + step, 6)


def _nice_step(dur: float) -> float:
    for s in (0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60):
        if dur / s <= 10:
            return s
    return 120.0


def spectrogram_png(x: np.ndarray, sr: int, path, title: str = "", marks: list[dict] | None = None,
                    w: int = 1100, h: int = 420) -> None:
    """One sound's spectrogram with axes; `marks` are {t: [a, b], band: [lo, hi] | None, label} rectangles
    drawn on top (the regions a cut list names)."""
    from PIL import Image, ImageDraw

    W, H = w + 110, h + 60
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    box = (60, 24, 60 + w, 24 + h)
    draw_spectrogram(d, im, x, sr, box, title)
    dur = len(x) / sr
    for i, m in enumerate(marks or []):
        col = PALETTE[i % len(PALETTE)]
        a, b = m["t"]
        lo, hi = (m.get("band") or [F_LO, sr / 2])
        ya, yb = box[1] + y_of_hz(hi, sr, h), box[1] + y_of_hz(lo, sr, h)
        if m.get("edge"):                                   # a band: a bar at the right edge, not a box
            d.rectangle([box[2] + 4, ya + 1, box[2] + 10, yb - 1], fill=col)
            d.text((box[2] + 12, (ya + yb) / 2 - 6), str(m.get("label", i + 1)), fill=col)
            continue
        xa, xb = box[0] + w * a / dur, box[0] + w * b / dur
        if m.get("band") is None:                           # a time segment: a strip along the bottom
            d.rectangle([xa, box[3] - 10, max(xa + 1, xb - 1), box[3] - 2], fill=col)
            d.line([xa, box[1], xa, box[3]], fill=col)
            d.text((xa + 3, box[1] + 2), str(m.get("label", i + 1)), fill=col)
            continue
        d.rectangle([xa, ya, xb, yb], outline=col, width=2)
        d.text((xa + 3, ya + 2), str(m.get("label", i + 1)), fill=col)
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def stages_png(stages: list[tuple[str, np.ndarray]], sr: int, path, title: str = "") -> None:
    """Before and after every operation of a slice: one spectrogram row per stage, the first the cut as taken
    from the source, each next one after the operation named on it. Rows share no time scale: each is drawn
    over its own length, which is printed."""
    from PIL import Image, ImageDraw

    w, h = 900, 150
    W, H = w + 90, 30 + len(stages) * (h + 34)
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    d.text((10, 8), title, fill=FG)
    for i, (label, x) in enumerate(stages):
        y0 = 40 + i * (h + 34)
        peak = float(np.max(np.abs(x))) if len(x) else 0.0
        pk = f"{20 * math.log10(peak):.1f} dBFS" if peak > 0 else "silent"
        draw_spectrogram(d, im, x, sr, (60, y0, 60 + w, y0 + h),
                         f"{i}. {label}   ({len(x) / sr:.2f} s, peak {pk})")
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def lineage_png(sources: list[dict], slices: list[dict], outputs: list[dict], path) -> None:
    """Sources on the left, each with a small spectrogram and its cut regions boxed and numbered; the slices
    in the middle with their operations; the outputs on the right; a line for every use.
    sources: {key, label, audio, sr}; slices: {name, key, t, band, ops}; outputs: {name, slices}."""
    from PIL import Image, ImageDraw

    sw, sh, gap = 420, 110, 46
    row_h = sh + gap
    H = max(len(sources) * row_h, len(slices) * 26 + 80, len(outputs) * 60 + 80) + 60
    W = 1500
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    d.text((20, 10), "lineage: source regions (left) -> slices and their operations (middle) -> outputs (right)",
           fill=FG)
    src_box, slice_pos, out_pos = {}, {}, {}
    for i, s in enumerate(sources):
        x0, y0 = 70, 50 + i * row_h
        draw_spectrogram(d, im, s["audio"], s["sr"], (x0, y0 + 14, x0 + sw, y0 + 14 + sh), s["label"], ticks=False)
        src_box[s["key"]] = (x0, y0 + 14, sw, sh, len(s["audio"]) / s["sr"], s["sr"])
    for j, sl in enumerate(slices):
        col = PALETTE[j % len(PALETTE)]
        y = 60 + j * 26
        xm = 640
        ops = " > ".join(o.get("op", "?") for o in sl.get("ops", [])) or "as cut"
        d.text((xm, y), f"[{j + 1}] {sl['name']}: {ops}"[:62], fill=col)
        slice_pos[sl["name"]] = (xm - 4, y + 6)
        if sl["key"] in src_box:
            x0, y0, w, h, dur, sr = src_box[sl["key"]]
            a, b = sl["t"]
            lo, hi = sl.get("band") or [F_LO, sr / 2]
            xa, xb = x0 + w * a / dur, x0 + w * min(b, dur) / dur
            ya, yb = y0 + y_of_hz(hi, sr, h), y0 + y_of_hz(lo, sr, h)
            d.rectangle([xa, ya, max(xa + 2, xb), max(ya + 2, yb)], outline=col, width=2)
            d.text((xa + 2, ya + 1), str(j + 1), fill=col)
            d.line([max(xa + 2, xb), (ya + yb) / 2, xm - 6, y + 6], fill=col)
    for k, o in enumerate(outputs):
        xo, yo = 1180, 60 + k * 60
        d.rectangle([xo, yo, xo + 290, yo + 40], outline=FG)
        d.text((xo + 8, yo + 6), o["name"][:34], fill=FG)
        d.text((xo + 8, yo + 22), f"{len(set(o['slices']))} slices", fill=DIM)
        out_pos[o["name"]] = (xo, yo + 20)
        for name in set(o["slices"]):
            if name in slice_pos:
                j = [s["name"] for s in slices].index(name)
                d.line([1060, slice_pos[name][1], xo, yo + 20], fill=PALETTE[j % len(PALETTE)])
                d.line([slice_pos[name][0] + 420, slice_pos[name][1], 1060, slice_pos[name][1]],
                       fill=PALETTE[j % len(PALETTE)])
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)
