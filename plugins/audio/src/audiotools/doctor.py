"""`au doctor`: what is installed, by name. Required: ffmpeg, ffprobe, numpy, Pillow. Optional: pyworld (WORLD:
tuning, formant shifts, voice parts) and Demucs (stems). It installs nothing and reads no credentials (there are none)."""
from __future__ import annotations

import importlib.util
import shutil

REQUIRED_PY = (("numpy", "numpy"), ("PIL", "Pillow"))
OPTIONAL_PY = (
    ("pyworld", "pyworld", "au tune, au vocal's pitch and harmony stages, formant shifts, resound's WORLD parts"),
    ("demucs", "demucs>=4.1", "au separate, au tune --separate, resound's stem layers (several GB with torch)"),
)


def report() -> dict:
    tools = {n: bool(shutil.which(n)) for n in ("ffmpeg", "ffprobe")}
    required = {pkg: importlib.util.find_spec(mod) is not None for mod, pkg in REQUIRED_PY}
    optional = {mod: {"installed": importlib.util.find_spec(mod) is not None, "pip": pip, "for": why}
                for mod, pip, why in OPTIONAL_PY}
    problems = [f"{n} not found on PATH" for n, ok in tools.items() if not ok]
    problems += [f"{pkg} is not installed: pip install {pkg}" for pkg, ok in required.items() if not ok]
    return {"tools": tools, "required": required, "optional": optional, "problems": problems}


def render(rep: dict) -> str:
    L = ["au doctor"]
    for n, ok in rep["tools"].items():
        L.append(f"  {'ok     ' if ok else 'MISSING'}  {n}")
    for n, ok in rep["required"].items():
        L.append(f"  {'ok     ' if ok else 'MISSING'}  {n}")
    for n, o in rep["optional"].items():
        L.append(f"  {'ok     ' if o['installed'] else 'absent '}  {n} (optional: {o['for']})"
                 + ("" if o["installed"] else f"  ->  pip install '{o['pip']}'"))
    L += [f"  problem: {p}" for p in rep["problems"]] or ["  ready"]
    return "\n".join(L)
