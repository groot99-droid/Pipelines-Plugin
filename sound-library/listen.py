"""Listen to a sound: turn an audio file into what an assistant can read and see.

    python sound-library/listen.py <file | catalog id> [--out DIR] [--transcribe] [--model M]
                                   [--language L] [--clip] [--json]

An assistant cannot hear. This prints a report it can read, and writes pictures it can look at:

  file        format, duration, sample rate, channels, bit depth (ffprobe)
  loudness    integrated loudness (LUFS), loudness range, true peak, RMS, DC offset, crest factor,
              and the samples at full scale (clipping) (ffmpeg ebur128 and astats)
  silences    where the sound drops below -50 dBFS for 0.3 s or more (ffmpeg silencedetect)
  envelope    sixty windows of level, as numbers and as a bar line, with a rough brightness for each
              (zero crossings: high for hiss and cymbals, low for rumble and hum)
  onsets      the moments the level jumps (hits, steps, words), up to forty
  pictures    spectrogram.png (frequency over time, log scale, with axes) and waveform.png
  speech      with --transcribe: a timestamped transcript (faster-whisper on the CPU, optional)
  clip        with --clip: clip.mp3, a small mono copy for a hosted model that takes audio

Everything runs on this machine. The pictures, report.json and clip.mp3 go to --out, by default
sound-library/.listen/<slug>/, which is not versioned. Nothing is sent anywhere: the first
--transcribe of a model downloads its weights from Hugging Face, and that is the only network use.
A catalog id (`boats/deep-boat-horn`) is read from sound-library/files/ once `library.py fetch`
has put it there.

Needs ffmpeg and ffprobe on PATH. faster-whisper is optional (`pip install faster-whisper`).
Exit codes: 0 done, 1 a step failed (the report says which), 2 usage error.
"""

import argparse
import array
import json
import math
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # `python -I` leaves the script's folder off sys.path

import library  # noqa: E402  (the catalog, for ids)

OUT = HERE / ".listen"
EXIT_OK, EXIT_FAILED, EXIT_USAGE = 0, 1, 2
ENV_RATE = 16000          # the envelope and onsets read a mono 16 kHz copy
ENV_WINDOWS = 60
ONSET_HOP_S = 0.01
FLOOR_DB = -90.0
SILENCE_DB, SILENCE_S = -50, 0.3
BARS = " .:-=+*#%@"
WHISPER_HINT = "pip install faster-whisper"


class Usage(Exception):
    pass


# ── input ────────────────────────────────────────────────────────────────────

def resolve(target, catalog=None, files=library.FILES):
    """A path on disk, or a catalog id whose file is on disk. Returns (path, catalog entry or None)."""
    path = Path(target)
    if path.is_file():
        return path, None
    data = catalog if catalog is not None else library.load()
    entry = library.by_id(data).get(target)
    if entry is None:
        raise Usage(f"{target}: not a file, and not a catalog id")
    path = library.local_path(entry, files)
    if not path.is_file():
        raise Usage(f"{target}: in the catalog but not on disk; run "
                    f"python sound-library/library.py fetch --id {target}")
    return path, entry


def slug_for(path):
    return re.sub(r"[^a-z0-9]+", "-", path.stem.lower()).strip("-") or "sound"


# ── ffmpeg ───────────────────────────────────────────────────────────────────

def need_ffmpeg():
    missing = [b for b in ("ffmpeg", "ffprobe") if shutil.which(b) is None]
    if missing:
        raise Usage(f"needs {' and '.join(missing)} on PATH")


def run(cmd, binary=False):
    proc = subprocess.run(cmd, capture_output=True, text=not binary)
    if proc.returncode != 0:
        err = proc.stderr if not binary else proc.stderr.decode("utf-8", "replace")
        raise RuntimeError(f"{cmd[0]} failed: {err.strip().splitlines()[-1] if err.strip() else proc.returncode}")
    return proc


def probe(path):
    out = run(["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)]).stdout
    data = json.loads(out)
    audio = [s for s in data.get("streams", []) if s.get("codec_type") == "audio"]
    if not audio:
        raise RuntimeError("no audio stream")
    s, fmt = audio[0], data.get("format", {})
    bits = s.get("bits_per_raw_sample") or s.get("bits_per_sample") or None
    return {
        "codec": s.get("codec_name"),
        "container": fmt.get("format_name"),
        "duration_s": round(float(s.get("duration") or fmt.get("duration") or 0), 3),
        "sample_rate": int(s.get("sample_rate", 0)),
        "channels": int(s.get("channels", 0)),
        "bit_depth": int(bits) if bits and int(bits) else None,
        "bytes": int(fmt.get("size", 0)) or None,
    }


def _num(text):
    try:
        v = float(text)
    except ValueError:
        return None
    return None if math.isinf(v) or math.isnan(v) else v


def parse_measure(stderr):
    """Read ebur128's summary, astats' Overall block and silencedetect's lines from ffmpeg's log."""
    out = {"integrated_lufs": None, "loudness_range_lu": None, "true_peak_dbfs": None,
           "peak_dbfs": None, "rms_dbfs": None, "dc_offset": None, "crest_db": None,
           "clipped_samples": None, "silences": []}
    summary = stderr[stderr.rfind("Summary:"):] if "Summary:" in stderr else ""
    for key, pat in (("integrated_lufs", r"I:\s+(-?[\d.]+|-inf) LUFS"),
                     ("loudness_range_lu", r"LRA:\s+(-?[\d.]+) LU"),
                     ("true_peak_dbfs", r"Peak:\s+(-?[\d.]+|-inf) dBFS")):
        m = re.search(pat, summary)
        if m:
            out[key] = _num(m.group(1))
    overall = stderr[stderr.rfind("Overall"):] if "Overall" in stderr else ""
    for key, label in (("peak_dbfs", "Peak level dB"), ("rms_dbfs", "RMS level dB"),
                       ("dc_offset", "DC offset")):
        m = re.search(re.escape(label) + r":\s+(\S+)", overall)
        if m:
            v = _num(m.group(1))
            out[key] = None if v is None else round(v, 2 if key != "dc_offset" else 6)
    if out["peak_dbfs"] is not None and out["rms_dbfs"] is not None:
        out["crest_db"] = round(out["peak_dbfs"] - out["rms_dbfs"], 2)  # astats gives it per channel only
    # Peak count is how many samples sit at the peak level; at full scale that is clipping.
    m = re.search(r"Peak count:\s+(\d+)", overall)
    if m and out["peak_dbfs"] is not None and out["peak_dbfs"] >= -0.01:
        out["clipped_samples"] = int(m.group(1))
    elif out["peak_dbfs"] is not None:
        out["clipped_samples"] = 0
    start = None
    for m in re.finditer(r"silence_(start|end): (-?[\d.]+)", stderr):
        if m.group(1) == "start":
            start = max(0.0, float(m.group(2)))
        elif start is not None:
            out["silences"].append([round(start, 3), round(float(m.group(2)), 3)])
            start = None
    if start is not None:
        out["silences"].append([round(start, 3), None])  # silent to the end
    return out


def measure(path):
    af = f"ebur128=peak=true,astats=metadata=0,silencedetect=n={SILENCE_DB}dB:d={SILENCE_S}"
    proc = run(["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-i", str(path), "-af", af, "-f", "null", "-"])
    return parse_measure(proc.stderr)


def decode_mono(path, rate=ENV_RATE, channels=1):
    """The average of the channels, as 16-bit samples. ffmpeg's own `-ac 1` keeps energy rather than
    amplitude, which would read a centred stereo sound 3 dB hot."""
    mix = "+".join(f"{1 / channels:.6f}*c{i}" for i in range(channels))
    raw = run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-af", f"pan=mono|c0={mix}", "-ar", str(rate),
               "-f", "s16le", "-"], binary=True).stdout
    samples = array.array("h")
    samples.frombytes(raw[: len(raw) // 2 * 2])
    if sys.byteorder == "big":
        samples.byteswap()
    return samples


def pictures(path, out_dir):
    spec, wave = out_dir / "spectrogram.png", out_dir / "waveform.png"
    run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(path), "-lavfi",
         "aformat=channel_layouts=mono,showspectrumpic=s=1200x480:legend=1:fscale=log:color=intensity:gain=2",
         str(spec)])
    run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(path), "-lavfi",
         "showwavespic=s=1200x300:split_channels=1:colors=0x3b82f6|0xf97316", "-frames:v", "1", str(wave)])
    return {"spectrogram": str(spec), "waveform": str(wave)}


def clip(path, out_dir, seconds=60):
    dest = out_dir / "clip.mp3"
    run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(path), "-t", str(seconds), "-ac", "1",
         "-ar", "22050", "-b:a", "64k", str(dest)])
    return str(dest)


# ── the envelope, from samples (pure, tested) ────────────────────────────────

def db(rms):
    return round(20 * math.log10(rms), 1) if rms > 0 else FLOOR_DB


def _rms(chunk):
    return math.sqrt(sum(s * s for s in chunk) / len(chunk)) / 32768.0 if chunk else 0.0


def envelope(samples, rate=ENV_RATE, windows=ENV_WINDOWS):
    """Split the sound into `windows` equal spans: level (dBFS) and rough brightness for each.
    Brightness is half the zero-crossing rate, in Hz: a pure tone of f Hz reads f."""
    n = len(samples)
    if n == 0:
        return []
    windows = max(1, min(windows, n))
    out = []
    for i in range(windows):
        a, b = i * n // windows, (i + 1) * n // windows
        chunk = samples[a:b]
        crossings = sum(1 for x, y in zip(chunk, chunk[1:]) if (x < 0) != (y < 0))
        out.append({"t": round(a / rate, 3), "db": db(_rms(chunk)),
                    "bright_hz": round(crossings / 2 / (len(chunk) / rate)) if len(chunk) > 1 else 0})
    return out


def bar_line(env, floor=-60.0):
    """One character per window, from ' ' (at or below `floor` dBFS) to '@' (full scale)."""
    chars = []
    for w in env:
        level = min(1.0, max(0.0, (w["db"] - floor) / -floor))
        chars.append(BARS[round(level * (len(BARS) - 1))])
    return "".join(chars)


def onsets(samples, rate=ENV_RATE, hop_s=ONSET_HOP_S, rise_db=9.0, min_db=-45.0, gap_s=0.1, limit=40):
    """Times where the level rises `rise_db` above the quietest of the previous 100 ms, above
    `min_db`, at least `gap_s` apart. A rough mark of hits, steps and syllables, not a beat tracker."""
    hop = max(1, int(rate * hop_s))
    levels = [db(_rms(samples[i:i + hop])) for i in range(0, len(samples) - hop + 1, hop)]
    back = max(1, round(0.1 / hop_s))
    found, last = [], -1e9
    for i, level in enumerate(levels):
        t = i * hop_s
        before = levels[max(0, i - back):i]
        base = min(before) if before else FLOOR_DB
        if level >= min_db and level - base >= rise_db and t - last >= gap_s:
            found.append(round(t, 2))
            last = t
            if len(found) >= limit:
                break
    return found


# ── speech ───────────────────────────────────────────────────────────────────

def transcribe(path, model="base", language=None):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        raise RuntimeError(f"faster-whisper is not installed: {WHISPER_HINT}")
    import numpy as np  # a dependency of faster-whisper
    # Decode with ffmpeg rather than faster-whisper's own PyAV reader, whose versions drift apart.
    pcm = np.frombuffer(decode_mono(path, 16000).tobytes(), dtype="<i2").astype(np.float32) / 32768.0
    whisper = WhisperModel(model, device="cpu", compute_type="int8")
    segments, info = whisper.transcribe(pcm, language=language, vad_filter=True)
    segs = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segments]
    return {"model": model, "language": info.language,
            "language_probability": round(info.language_probability, 2), "segments": segs}


# ── the report ───────────────────────────────────────────────────────────────

def _fmt(v, unit="", none="n/a"):
    return none if v is None else f"{v}{unit}"


def render(report):
    f, m = report["file"], report.get("loudness") or {}
    lines = [f"listen: {report['source']}"]
    if report.get("entry"):
        e = report["entry"]
        lines.append(f"catalog: {e['id']}  \"{e['name']}\"  tags: {', '.join(e.get('tags', []))}")
    lines.append(f"file: {f['codec']} in {f['container']}, {f['duration_s']} s, {f['sample_rate']} Hz, "
                 f"{f['channels']} ch, {_fmt(f['bit_depth'], '-bit')}")
    if m:
        lines.append(f"loudness: {_fmt(m['integrated_lufs'], ' LUFS')} integrated, range "
                     f"{_fmt(m['loudness_range_lu'], ' LU')}, true peak {_fmt(m['true_peak_dbfs'], ' dBFS')}")
        lines.append(f"levels: peak {_fmt(m['peak_dbfs'], ' dBFS')}, RMS {_fmt(m['rms_dbfs'], ' dBFS')}, "
                     f"crest {_fmt(m['crest_db'], ' dB')}, DC {_fmt(m['dc_offset'])}, "
                     f"clipped samples {_fmt(m['clipped_samples'])}")
        sil = m["silences"]
        lines.append("silences (< %d dBFS, >= %s s): %s" % (SILENCE_DB, SILENCE_S, ", ".join(
            f"{a}-{'end' if b is None else b} s" for a, b in sil) if sil else "none"))
    env = report.get("envelope") or []
    if env:
        span = f["duration_s"] / len(env) if len(env) else 0
        lines.append(f"envelope ({len(env)} windows of {span:.2f} s, -60 to 0 dBFS):")
        lines.append(f"  |{bar_line(env)}|")
        loud = max(env, key=lambda w: w["db"])
        lines.append(f"  loudest window at {loud['t']} s ({loud['db']} dBFS); brightness ranges "
                     f"{min(w['bright_hz'] for w in env)}-{max(w['bright_hz'] for w in env)} Hz")
        lines.append("  " + "  ".join(f"{w['t']}s:{w['db']}dB/{w['bright_hz']}Hz" for w in env[::6]))
    if "onsets" in report:
        o = report["onsets"]
        lines.append(f"onsets ({len(o)}{'+' if len(o) >= 40 else ''}): " + (", ".join(map(str, o)) or "none"))
    for name, p in (report.get("pictures") or {}).items():
        lines.append(f"{name}: {p}")
    if report.get("clip"):
        lines.append(f"clip: {report['clip']}")
    sp = report.get("speech")
    if sp:
        lines.append(f"speech ({sp['model']}, language {sp['language']} p={sp['language_probability']}):")
        lines.extend(f"  [{s['start']:>7.2f}-{s['end']:>7.2f}] {s['text']}" for s in sp["segments"])
        if not sp["segments"]:
            lines.append("  no speech found")
    for step, err in report.get("errors", {}).items():
        lines.append(f"FAILED {step}: {err}")
    return "\n".join(lines)


def listen(target, out_dir=None, do_transcribe=False, model="base", language=None, do_clip=False,
           catalog=None, files=library.FILES):
    need_ffmpeg()
    path, entry = resolve(target, catalog, files)
    out_dir = Path(out_dir) if out_dir else OUT / slug_for(path)
    out_dir.mkdir(parents=True, exist_ok=True)
    report = {"source": str(path), "out": str(out_dir), "errors": {}}
    if entry:
        report["entry"] = {k: entry[k] for k in ("id", "name", "category", "tags") if k in entry}
    report["file"] = probe(path)  # without this nothing else makes sense: let it raise
    steps = [("loudness", lambda: measure(path)), ("pictures", lambda: pictures(path, out_dir))]
    for name, fn in steps:
        try:
            report[name] = fn()
        except RuntimeError as exc:
            report["errors"][name] = str(exc)
    try:
        samples = decode_mono(path, channels=max(1, report["file"]["channels"]))
        report["envelope"] = envelope(samples)
        report["onsets"] = onsets(samples)
    except RuntimeError as exc:
        report["errors"]["envelope"] = str(exc)
    if do_clip:
        try:
            report["clip"] = clip(path, out_dir)
        except RuntimeError as exc:
            report["errors"]["clip"] = str(exc)
    if do_transcribe:
        try:
            report["speech"] = transcribe(path, model, language)
        except Exception as exc:  # the model download and decoder can fail many ways
            report["errors"]["speech"] = str(exc)
    (out_dir / "report.json").write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    return report


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("target", help="an audio file, or a catalog id whose file is on disk")
    ap.add_argument("--out", help="where the pictures and report.json go (default sound-library/.listen/<slug>/)")
    ap.add_argument("--transcribe", action="store_true", help="add a transcript (faster-whisper)")
    ap.add_argument("--model", default="base", help="whisper model: tiny, base, small, medium (default base)")
    ap.add_argument("--language", help="the language code, if known (otherwise detected)")
    ap.add_argument("--clip", action="store_true", help="also write clip.mp3, a small mono copy (first 60 s)")
    ap.add_argument("--json", action="store_true", help="print the report as JSON")
    args = ap.parse_args(argv)
    try:
        report = listen(args.target, args.out, args.transcribe, args.model, args.language, args.clip)
    except Usage as exc:
        print(f"listen: {exc}", file=sys.stderr)
        return EXIT_USAGE
    except RuntimeError as exc:
        print(f"listen: {exc}", file=sys.stderr)
        return EXIT_FAILED
    print(json.dumps(report, indent=1) if args.json else render(report))
    return EXIT_FAILED if report["errors"] else EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
