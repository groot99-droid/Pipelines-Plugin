#!/usr/bin/env python3
"""Run the audio tools from a plugin checkout or an installed plugin cache, without pip-installing them.

    python <plugin-root>/bin/au.py doctor
    python <plugin-root>/bin/au.py tune take.wav --report --key "A minor"
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from audiotools.cli import main  # noqa: E402

if __name__ == "__main__":
    main()
