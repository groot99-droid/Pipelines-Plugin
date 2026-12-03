"""`au follow`: a pulse that speeds up and slows down is followed; a steady one stays steady; the CLI writes its files."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

import _paths  # noqa: F401
import _synth as S
from audiotools.core import follow as F
from audiotools.core import tune as T

SR = S.SR
BIN = Path(__file__).resolve().parent.parent / "bin" / "au.py"


def rubato_take(seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """Sung notes on a pulse that slows from 0.5 s to 0.85 s and back, with a weaker note between some beats."""
    rng = np.random.default_rng(seed)
    k = np.arange(40)
    iv = 0.675 - 0.175 * np.cos(2 * np.pi * k / 40)
    beats = 0.3 + np.concatenate([[0.0], np.cumsum(iv[:-1])])
    x = np.zeros(int((beats[-1] + 1.0) * SR))
    for i, b in enumerate(beats):
        d = min(iv[i] * 0.9, 0.7)
        y = S.note(d, 196 * 2 ** (int(rng.integers(0, 8)) / 12), seed=seed + i, vibrato=0.1) * 0.5
        a = int(b * SR)
        x[a:a + y.size] += y[: x.size - a]
        if i % 3 == 1 and iv[i] > 0.6:                      # an off-beat syllable, softer
            z = S.note(0.2, 247, seed=100 + i, vibrato=0.0) * 0.2
            c = int((b + iv[i] / 2) * SR)
            x[c:c + z.size] += z[: x.size - c]
    return x, beats


class Follow(unittest.TestCase):
    def test_a_rubato_pulse_is_followed(self):
        x, truth = rubato_take()
        res = F.follow_signal(x, SR, F.settings())
        got = np.array(res["beats"])
        near = [np.min(np.abs(got - t)) <= 0.04 for t in truth]
        self.assertGreaterEqual(np.mean(near), 0.85, f"{np.mean(near):.2f} of true beats found")
        self.assertLessEqual(abs(len(got) - len(truth)), 3)
        bpm = np.array(res["bpm"])
        n = len(bpm)
        self.assertGreater(bpm[: n // 8].mean(), bpm[3 * n // 8: 5 * n // 8].mean() + 15)   # slows in the middle
        self.assertGreater(res["stats"]["on_onset_share"], 0.8)

    def test_a_steady_pulse_stays_steady(self):
        x = np.zeros(int(20 * SR))
        for i, b in enumerate(np.arange(0.3, 19.0, 0.6)):
            y = S.note(0.5, 220, seed=i, vibrato=0.1) * 0.5
            x[int(b * SR):int(b * SR) + y.size] += y
        res = F.follow_signal(x, SR, F.settings())
        self.assertLess(np.std(np.diff(res["beats"])), 0.02)
        self.assertAlmostEqual(res["stats"]["bpm_median"], 100.0, delta=2)

    def test_settings_are_checked(self):
        with self.assertRaisesRegex(F.FollowError, "unknown setting"):
            F.settings(tempo=3)
        with self.assertRaisesRegex(F.FollowError, "hi_s must be longer"):
            F.settings(lo_s=1.0, hi_s=0.8, pref_s=0.9)
        with self.assertRaisesRegex(F.FollowError, "between"):
            F.settings(lam=-1)

    def test_too_little_is_refused(self):
        with self.assertRaises(F.FollowError):
            F.follow_signal(np.zeros(SR // 2), SR, F.settings())

    def test_cli_writes_beats_click_and_picture(self):
        x, _ = rubato_take(1)
        with tempfile.TemporaryDirectory() as d:
            take = Path(d) / "take.wav"
            T.save_wav(x[: 12 * SR], SR, take)
            out = Path(d) / "out"
            r = subprocess.run([sys.executable, str(BIN), "follow", str(take), "-o", str(out)],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("beats from", r.stdout)
            data = json.loads((out / "beats.json").read_text())
            self.assertEqual(data["kind"], "beat-follow")
            self.assertEqual(len(data["bpm"]), len(data["beats"]) - 1)
            self.assertNotIn(d, json.dumps(data))                    # no path in the JSON
            self.assertTrue((out / "click.wav").exists() and (out / "beats.png").exists())
            r = subprocess.run([sys.executable, str(BIN), "follow", str(take), "-o", str(Path(d))],
                               capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0)


if __name__ == "__main__":
    unittest.main()
