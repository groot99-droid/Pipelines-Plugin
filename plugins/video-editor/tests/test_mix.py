"""Tests for `ve mix`: synthetic stems (a pulsing beat and a sung-like vocal) in a temporary folder. Checks that the
master hits its loudness target with the true peak under the ceiling, that the beat ducks only while the vocal sings,
that a stem's sha256 is pinned, that nothing is written over a stem, and that the spec is validated. Needs ffmpeg."""

import json
import math
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from videoeditor.core import mix as MX  # noqa: E402
from videoeditor.core import mixdsp as M  # noqa: E402
from videoeditor.core import tune as T  # noqa: E402

HAVE_FFMPEG = bool(shutil.which("ffmpeg"))
SR = 44100


def beat(seconds=8.0, bpm=150):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    x = np.zeros(n)
    step = 60 / bpm
    for k in range(int(seconds / step)):
        a = int(k * step * SR)
        m = min(n - a, int(0.25 * SR))
        tt = np.arange(m) / SR
        x[a:a + m] += 0.8 * np.sin(2 * np.pi * (50 + 120 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 9)
    pad = 0.12 * np.sin(2 * np.pi * 220 * t) + 0.08 * np.sin(2 * np.pi * 330 * t)
    return np.stack([x + pad, x + 0.9 * pad], axis=1)


def vocal(seconds=8.0, on=(2.0, 5.0)):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    f = 330 * (1 + 0.01 * np.sin(2 * np.pi * 5 * t))
    ph = 2 * np.pi * np.cumsum(f) / SR
    x = sum(0.3 / k * np.sin(k * ph) for k in range(1, 8))
    env = ((t >= on[0]) & (t < on[1])).astype(float)
    env = np.convolve(env, np.ones(441) / 441, mode="same")
    return x * env


@unittest.skipUnless(HAVE_FFMPEG, "ve mix needs ffmpeg")
class Mix(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.dir = Path(self._td.name)
        T.save_wav(beat(), SR, self.dir / "beat.wav", 2)
        T.save_wav(vocal(), SR, self.dir / "vox.wav")
        self.before = {p.name: p.read_bytes() for p in self.dir.glob("*.wav")}
        self.spec = {"kind": "mix-spec", "stems": [
            {"name": "beat", "wav": "beat.wav", "role": "beat", "gain_db": -2},
            {"name": "vox", "wav": "vox.wav", "role": "vocal", "pan": 0.1}], "target_lufs": "hyperpop"}

    def tearDown(self):
        self.assertEqual({p.name: p.read_bytes() for p in self.dir.glob("*.wav")}, self.before)
        self._td.cleanup()

    def test_master_hits_target_under_ceiling(self):
        for target in ("hyperpop", "streaming"):
            spec = dict(self.spec, target_lufs=target)
            rep = MX.mix(spec, self.dir / f"out-{target}", base=self.dir)
            r = rep["result"]
            self.assertAlmostEqual(r["lufs"], MX.TARGETS[target], delta=0.5)
            self.assertLessEqual(r["true_peak_db"], -1.0 + 0.1)
            self.assertEqual(r["clipped"], 0)
            self.assertAlmostEqual(r["lufs_ffmpeg"], r["lufs"], delta=0.5)
            for f in ("mix", "scope", "spectrum", "mix_json"):
                self.assertTrue(Path(rep["files"][f]).is_file(), f)
            self.assertTrue((self.dir / f"out-{target}" / "report.json").is_file())

    def test_a_squashed_master_is_named(self):
        loud = MX.mix(dict(self.spec, target_lufs="hyperpop"), self.dir / "loud", base=self.dir)
        self.assertTrue(any("sound squashed" in w for w in loud["warnings"]), loud["warnings"])
        calm = MX.mix(dict(self.spec, target_lufs="streaming"), self.dir / "calm", base=self.dir)
        self.assertFalse(any("squashed" in w for w in calm["warnings"]), calm["warnings"])

    def test_beat_ducks_only_while_vocal_sings(self):
        rep = MX.mix(self.spec, self.dir / "out", base=self.dir)
        self.assertGreater(rep["duck"]["max_db"], 2.0)
        self.assertLessEqual(rep["duck"]["max_db"], 4.0 + 1e-6)
        self.assertLess(rep["duck"]["ducking_share"], 0.6)      # the vocal sings 3 of 8 seconds
        off = MX.mix(dict(self.spec, duck={"on": False}), self.dir / "out2", base=self.dir)
        self.assertIsNone(off["duck"])

    def test_sha256_is_pinned_and_stems_are_never_overwritten(self):
        rep = MX.mix(self.spec, self.dir / "out", base=self.dir)
        used = json.loads(Path(rep["files"]["mix_json"]).read_text())
        self.assertTrue(all(len(s["sha256"]) == 64 for s in used["stems"]))
        bad = json.loads(json.dumps(self.spec))
        bad["stems"][0]["sha256"] = "0" * 64
        with self.assertRaisesRegex(MX.MixSpecError, "changed"):
            MX.mix(bad, self.dir / "out3", base=self.dir)
        # an output folder whose mix.wav is a stem
        T.save_wav(vocal(), SR, self.dir / "sub" / "mix.wav")
        spec = {"stems": [{"name": "m", "wav": "sub/mix.wav"}]}
        with self.assertRaisesRegex(MX.MixSpecError, "overwrite"):
            MX.mix(spec, self.dir / "sub", base=self.dir)
        (self.dir / "sub" / "mix.wav").unlink()

    def test_validation(self):
        for bad, msg in [({"stems": []}, "at least one"),
                         ({"stems": [{"name": "a b", "wav": "x"}]}, "name"),
                         ({"stems": [{"name": "a", "wav": "x", "role": "drums"}]}, "role"),
                         ({"stems": [{"name": "a", "wav": "x", "pan": 2}]}, "pan"),
                         ({"stems": [{"name": "a", "wav": "x"}], "target_lufs": "loud"}, "target_lufs"),
                         ({"stems": [{"name": "a", "wav": "x"}], "duck": {"deep": 3}}, "unknown"),
                         ({"stems": [{"name": "a", "wav": "x"}], "bogus": 1}, "unknown")]:
            with self.assertRaisesRegex(MX.MixSpecError, msg):
                MX.validate(bad)
        self.assertEqual(MX.parse_stem("v=a.wav,role=vocal,gain=-2,pan=0.5"),
                         {"name": "v", "wav": "a.wav", "role": "vocal", "gain_db": -2.0, "pan": 0.5})

    def test_pan_balance(self):
        mono = M.pan(np.ones(10), 1.0)
        self.assertLess(abs(mono[0, 0]), 1e-9)
        st = MX._place(np.ones((10, 2)), -0.5)
        self.assertEqual(st[0, 0], 1.0)
        self.assertAlmostEqual(st[0, 1], 0.5)

    def test_cli_init_and_run(self):
        spec = self.dir / "song.mix.json"
        env_py = [sys.executable, str(ROOT / "bin" / "ve.py")]
        r = subprocess.run(env_py + ["mix", "init", str(spec), "--stem", f"beat={self.dir / 'beat.wav'},role=beat",
                                     "--stem", f"vox={self.dir / 'vox.wav'},role=vocal", "--target", "hyperpop"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        js = json.loads(spec.read_text())
        self.assertEqual(js["stems"][0]["wav"], "beat.wav")
        self.assertEqual(js["target_lufs"], -9.0)
        r = subprocess.run(env_py + ["mix", "run", str(spec), "-o", str(self.dir / "m"), "--target", "-14"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("result:", r.stdout)
        rep = json.loads((self.dir / "m" / "report.json").read_text())
        self.assertAlmostEqual(rep["result"]["lufs"], -14, delta=0.5)
        r = subprocess.run(env_py + ["mix", "init", str(spec), "--stem", "a=b.wav"], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("exists", r.stderr)

    def test_cli_run_without_a_spec_says_so(self):
        r = subprocess.run([sys.executable, str(ROOT / "bin" / "ve.py"), "mix", "run", str(self.dir / "none.json"),
                            "-o", str(self.dir / "m")], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("no mix spec", r.stderr)
        self.assertNotIn("Traceback", r.stderr)


if __name__ == "__main__":
    unittest.main()
