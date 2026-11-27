"""`ve vocal` and the shared processors in mixdsp: the meters (BS.1770 loudness against ffmpeg, true peak), the
curves, the compressor and limiter, the chain (validation, presets, determinism), each stage's effect measured on
a synthetic voice, the pictures and checks, the chops written as a resound cut list, and the CLI. Everything is
synthesised into temporary folders; the WORLD stages (pitch, harmony, formant doubles) skip without pyworld."""
import _paths  # noqa: F401  (puts src/ on sys.path)

import copy
import hashlib
import io
import json
import math
import re
import shutil
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import numpy as np

from videoeditor import cli
from videoeditor.core import mixdsp as M
from videoeditor.core import tune as T
from videoeditor.core import vocal as V
from videoeditor.core.resound import cutlist as CL

SR = 22050
try:
    import pyworld  # noqa: F401
    HAVE_WORLD = True
except ImportError:
    HAVE_WORLD = False


def no_world(chain: dict) -> dict:
    """The chain with every stage that needs WORLD turned off or made WORLD-free."""
    ch = copy.deepcopy(chain)
    for st in ch["stages"]:
        if st["stage"] in ("pitch", "harmony"):
            st["on"] = False
        if st["stage"] == "double":
            for v in st["voices"]:
                v["formant"] = 1.0
        if st["stage"] == "effects":
            st["formant"] = 1.0
    return ch


def ffmpeg_ebur128(path: Path) -> tuple[float, float]:
    r = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128=peak=true",
                        "-f", "null", "-"], capture_output=True, text=True)
    return float(re.findall(r"I:\s+(-?[\d.]+) LUFS", r.stderr)[-1]), float(re.findall(r"Peak:\s+(-?[\d.]+)", r.stderr)[-1])


class Meters(unittest.TestCase):
    def test_loudness_and_true_peak_agree_with_ffmpeg(self):
        sr = 44100
        t = np.arange(sr * 4) / sr
        rng = np.random.default_rng(0)
        x = np.stack([0.3 * np.sin(2 * np.pi * 440 * t) + 0.05 * rng.standard_normal(t.size),
                      0.2 * np.sin(2 * np.pi * 1000 * t) * (t > 1)], axis=1)
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "a.wav"
            T.save_wav(x, sr, p)
            lufs, tp = ffmpeg_ebur128(p)
            y = T.load_channels(p, sr)
            self.assertAlmostEqual(M.loudness(y, sr), lufs, delta=0.3)
            self.assertAlmostEqual(M.true_peak(y), tp, delta=0.3)

    def test_true_peak_finds_the_peak_between_samples(self):
        n = np.arange(4096)
        x = 0.9 * np.sin(np.pi / 2 * n + np.pi / 4)          # samples at +-0.636, the wave peaks at 0.9 between them
        self.assertLess(M.db(np.max(np.abs(x))), -3.5)
        self.assertAlmostEqual(M.true_peak(x), 20 * math.log10(0.9), delta=0.15)

    def test_short_or_silent_has_no_loudness(self):
        self.assertIsNone(M.loudness(np.zeros(SR), SR))
        self.assertIsNone(M.loudness(np.ones(100) * 0.1, SR))

    def test_band_level_and_correlation(self):
        t = np.arange(SR) / SR
        hi, lo = 0.3 * np.sin(2 * np.pi * 7000 * t), 0.3 * np.sin(2 * np.pi * 300 * t)
        self.assertGreater(M.band_level(hi, SR, 5000, 9000)["share_db"], -1)
        self.assertLess(M.band_level(lo, SR, 5000, 9000)["share_db"], -40)
        self.assertEqual(M.correlation(np.stack([lo, lo], 1)), 1.0)
        self.assertEqual(M.correlation(np.stack([lo, -lo], 1)), -1.0)


class Processors(unittest.TestCase):
    def test_curves_hit_their_numbers(self):
        f = np.array([100.0, 300.0, 1000.0])
        self.assertAlmostEqual(20 * math.log10(M.peak_curve(300, -6, 1.0)(f)[1]), -6.0, places=3)
        self.assertGreater(M.peak_curve(300, -6, 1.0)(f)[2], 0.9)
        self.assertAlmostEqual(20 * math.log10(M.highpass_curve(100, 4)(np.array([100.0]))[0]), -3.01, places=1)
        g = M.shelf_curve(11000, 6)(np.array([500.0, 20000.0]))
        self.assertAlmostEqual(20 * math.log10(g[0]), 0, delta=0.1)
        self.assertGreater(20 * math.log10(g[1]), 5)

    def test_highpass_removes_hum(self):
        t = np.arange(SR * 2) / SR
        x = 0.3 * np.sin(2 * np.pi * 50 * t) + 0.3 * np.sin(2 * np.pi * 1000 * t)
        y = M.apply_curve(x, SR, M.highpass_curve(100, 4))
        self.assertLess(M.band_level(y, SR, 40, 60)["rms_db"], M.band_level(x, SR, 40, 60)["rms_db"] - 20)
        self.assertAlmostEqual(M.band_level(y, SR, 900, 1100)["rms_db"], M.band_level(x, SR, 900, 1100)["rms_db"], delta=0.2)

    def test_compressor_reduces_only_above_threshold(self):
        t = np.arange(SR * 2) / SR
        x = np.sin(2 * np.pi * 220 * t) * np.where(t < 1, 0.05, 0.8)   # -26 dBFS then -2 dBFS
        y, rep = M.compress(x, SR, -12, 4, 1, 50, knee_db=0.1)
        self.assertGreater(rep["max_gr_db"], 6)
        quiet = slice(int(0.2 * SR), int(0.8 * SR))
        self.assertAlmostEqual(np.max(np.abs(y[quiet])), 0.05, delta=0.002)
        self.assertLess(np.max(np.abs(y[int(1.5 * SR):])), 0.8 * 10 ** (-6 / 20))

    def test_limiter_holds_the_true_peak(self):
        rng = np.random.default_rng(2)
        x = np.stack([rng.standard_normal(SR * 2), rng.standard_normal(SR * 2)], 1) * 0.6
        y, rep = M.limit(x, SR, -1.0)
        self.assertLessEqual(M.true_peak(y), -1.0 + 0.05)
        self.assertGreater(rep["max_gr_db"], 3)

    def test_saturation_keeps_level_and_adds_harmonics(self):
        t = np.arange(SR) / SR
        x = 0.4 * np.sin(2 * np.pi * 200 * t)
        for mode in M.SAT_MODES:
            y = M.saturate(x, SR, mode, 12, 1.0)
            self.assertAlmostEqual(V._rms(y), V._rms(x), delta=1e-3, msg=mode)
            self.assertGreater(M.band_level(y, SR, 500, 3000)["share_db"], -60, msg=mode)
        with self.assertRaises(M.MixError):
            M.shape(x, "nope", 1)


class Chain(unittest.TestCase):
    def test_presets_validate_and_name_every_stage_in_order(self):
        for name in V.PRESETS:
            ch = V.preset_chain(name, key="A minor", bpm=150)
            self.assertEqual([s["stage"] for s in ch["stages"]], V.ORDER)
            self.assertEqual(V.validate(json.loads(json.dumps(ch))), ch)

    def test_refusals(self):
        base = V.preset_chain("pop", bpm=120)
        bad = copy.deepcopy(base)
        bad["stages"][2]["mud_dbb"] = -3
        with self.assertRaisesRegex(V.VocalError, "unknown setting 'mud_dbb'"):
            V.validate(bad)
        bad = copy.deepcopy(base)
        bad["stages"][2], bad["stages"][3] = bad["stages"][3], bad["stages"][2]
        with self.assertRaisesRegex(V.VocalError, "in this order"):
            V.validate(bad)
        bad = copy.deepcopy(base)
        bad["stages"][0]["highpass_hz"] = 5
        with self.assertRaisesRegex(V.VocalError, "between 20 and 300"):
            V.validate(bad)
        bad = copy.deepcopy(base)
        bad["bpm"] = None
        with self.assertRaisesRegex(V.VocalError, "give the chain a bpm"):
            V.validate(bad)
        bad = copy.deepcopy(base)
        bad["stages"][8]["voices"] = [{"interval": "ninth"}]
        with self.assertRaisesRegex(V.VocalError, "interval"):
            V.validate(bad)
        with self.assertRaisesRegex(V.VocalError, "kind"):
            V.validate({"kind": "resound-cutlist"})

    def test_delay_note_values(self):
        self.assertAlmostEqual(V._delay_s("1/4", 120, "x"), 0.5)
        self.assertAlmostEqual(V._delay_s("1/8d", 120, "x"), 0.375)
        self.assertAlmostEqual(V._delay_s("1/8t", 120, "x"), 0.5 / 3)
        self.assertAlmostEqual(V._delay_s(300, None, "x"), 0.3)

    def test_diatonic_harmony_stays_in_the_key(self):
        _, pcs = T.parse_key("A minor")
        f0 = T.midi_to_hz(np.array([72.0, 71.0, 69.0, 69.3]))       # C5, B4, A4, A4 a little sharp
        third = T.hz_to_midi(V.diatonic(f0, pcs, 2))
        np.testing.assert_allclose(third, [76.0, 74.0, 72.0, 72.3], atol=1e-6)
        octave = T.hz_to_midi(V.diatonic(f0, pcs, 7))
        np.testing.assert_allclose(octave, np.array([72.0, 71.0, 69.0, 69.3]) + 12, atol=1e-6)
        self.assertEqual(V.diatonic(np.array([0.0]), pcs, 2)[0], 0.0)

    def test_warp_moves_formants(self):
        env = np.zeros((2, 513))
        env[:, 100] = 1.0
        self.assertEqual(int(np.argmax(V.warp(env, 1.5)[0])), 150)
        self.assertEqual(int(np.argmax(V.warp(env, 0.5)[0])), 50)


class Run(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._td = tempfile.TemporaryDirectory()
        cls.root = Path(cls._td.name)
        x, cls.meta = V.synthetic_take(sr=SR, bars=2)
        cls.take = cls.root / "take.wav"
        T.save_wav(x, SR, cls.take)
        cls.take_bytes = cls.take.read_bytes()
        ch = no_world(V.preset_chain("pop", key="A minor", bpm=150, sr=SR))
        cls.checks = V.run(cls.take, cls.root / "pop", ch)

    @classmethod
    def tearDownClass(cls):
        cls._td.cleanup()

    def tearDown(self):
        self.assertEqual(self.take.read_bytes(), self.take_bytes)          # the take is never written

    def stage(self, name):
        return next(r for r in self.checks["stages"] if r["stage"] == name)

    def test_writes_audio_checks_pictures_and_the_chain(self):
        out = self.root / "pop"
        for f in ("vocal.wav", "lead.wav", "chain.json", "checks.json"):
            self.assertTrue((out / f).is_file(), f)
        self.assertEqual(len(self.checks["stages"]), 10)
        for r in self.checks["stages"]:
            if r["on"]:
                self.assertTrue(Path(r["picture"]).is_file(), r["stage"])
        self.assertEqual(V.validate(json.loads((out / "chain.json").read_text()))["preset"], "pop")
        self.assertEqual(T._channels(out / "vocal.wav"), 2)

    def test_result_is_under_the_ceiling_and_unclipped(self):
        o = self.checks["output"]
        self.assertLessEqual(o["true_peak_db"], -1.0 + 0.1)
        self.assertEqual(o["clipped"], 0)
        self.assertIsNotNone(o["lufs"])
        if shutil.which("ffmpeg"):
            self.assertAlmostEqual(o["lufs"], o["lufs_ffmpeg"], delta=0.3)

    def test_cleanup_takes_the_hum_out(self):
        before = M.band_level(T.load_mono(self.take, SR), SR, 50, 70)["share_db"]
        lead = T.load_mono(self.root / "pop" / "lead.wav", SR)
        self.assertLess(M.band_level(lead, SR, 50, 70)["share_db"], before - 12)

    def test_deesser_cuts_the_sibilance_band(self):
        air, de = self.stage("air")["after_stats"]["sib"], self.stage("deess")["after_stats"]["sib"]
        self.assertLess(de["loudest_db"], air["loudest_db"] - 3)
        self.assertGreater(self.stage("deess")["report"]["max_cut_db"], 3)
        self.assertLess(self.checks["sibilance"]["after"]["loudest_db"], self.checks["sibilance"]["before"]["loudest_db"])

    def test_compressors_report_their_gain_reduction(self):
        c = self.checks["compression"]
        self.assertGreater(c["peak"]["max_gr_db"], 0.5)
        self.assertGreater(c["level"]["max_gr_db"], 0.1)
        self.assertIn("mean_gr_db", c["parallel"])

    def test_doubles_widen_and_throws_land_on_phrase_ends(self):
        self.assertLess(self.checks["output"]["correlation"], 0.98)
        thr = self.stage("effects")["report"]["throws"]
        self.assertGreaterEqual(len(thr["thrown"]), 1)
        self.assertAlmostEqual(thr["delay_s"], 0.4)

    def test_same_take_same_chain_same_file(self):
        ch = json.loads((self.root / "pop" / "chain.json").read_text())
        V.run(self.take, self.root / "again", ch, pictures=False)
        self.assertEqual(hashlib.sha256((self.root / "again" / "vocal.wav").read_bytes()).hexdigest(),
                         hashlib.sha256((self.root / "pop" / "vocal.wav").read_bytes()).hexdigest())

    def test_refuses_to_write_over_the_take(self):
        d = self.root / "here"
        d.mkdir(exist_ok=True)
        t = d / "vocal.wav"
        shutil.copy(self.take, t)
        with self.assertRaisesRegex(V.VocalError, "overwrite the take"):
            V.run(t, d, no_world(V.preset_chain("natural", sr=SR)))

    def test_pitch_stage_needs_pyworld_or_says_how(self):
        if HAVE_WORLD:
            self.skipTest("pyworld is installed")
        ch = V.preset_chain("natural", key="A minor", sr=SR)
        with self.assertRaisesRegex(V.VocalError, "pip install pyworld"):
            V.run(self.take, self.root / "nw", ch, pictures=False)


@unittest.skipUnless(HAVE_WORLD, "the pitch, harmony and formant stages need pyworld")
class RunWorld(unittest.TestCase):
    def test_hyperpop_tunes_harmonises_and_writes_chops(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            x, _ = V.synthetic_take(sr=SR, bars=2)
            take = root / "take.wav"
            T.save_wav(x, SR, take)
            c = V.run(take, root / "hp", V.preset_chain("hyperpop", key="A minor", bpm=150, sr=SR))
            p = c["pitch"]
            self.assertLess(p["cents_after"]["median_abs_cents"], p["cents_before"]["median_abs_cents"] - 5)
            self.assertTrue(Path(p["picture"]).is_file())
            harm = next(r for r in c["stages"] if r["stage"] == "harmony")
            self.assertEqual(harm["report"]["voices"][0]["interval"], "octave")
            dbl = next(r for r in c["stages"] if r["stage"] == "double")
            self.assertEqual({v["how"] for v in dbl["report"]["voices"]}, {"world"})
            chops = next(r for r in c["stages"] if r["stage"] == "effects")["report"]["chops"]
            cl = CL.load(Path(chops["cuts"]))
            self.assertGreater(len(cl["slices"]), 2)
            self.assertTrue(Path(chops["output"]).is_file())
            self.assertLessEqual(c["output"]["true_peak_db"], -0.9)

    def test_formant_shift_moves_the_envelope_not_the_pitch(self):
        x, _ = V.synthetic_take(sr=SR, bars=1)
        x = x[: SR * 2]
        up = V.formant_shift(x, SR, 1.4)
        f0a, _ = T.yin(x, SR)
        f0b, _ = T.yin(up, SR)
        both = (f0a > 0) & (f0b > 0)
        self.assertLess(np.median(np.abs(1200 * np.log2(f0b[both] / f0a[both]))), 30)
        from videoeditor.core.resound import dsp
        ca = np.median(dsp.frame_features(x, SR)["centroid_hz"])
        cb = np.median(dsp.frame_features(up, SR)["centroid_hz"])
        self.assertGreater(cb, ca * 1.1)


class Cli(unittest.TestCase):
    def run_cli(self, *args):
        buf = io.StringIO()
        with redirect_stdout(buf):
            cli.main(list(args))
        return buf.getvalue()

    def test_init_placeholder_and_run(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self.assertIn("hyperpop", self.run_cli("vocal", "presets"))
            ph = root / "ph.wav"
            self.assertIn("SYNTHETIC PLACEHOLDER", self.run_cli("vocal", "placeholder", "-o", str(ph), "--bars", "2"))
            self.assertIn("SYNTHETIC", json.loads(ph.with_suffix(".json").read_text())["label"])
            chain = root / "chain.json"
            self.run_cli("vocal", "init", str(chain), "--preset", "natural", "--key", "A minor")
            with self.assertRaises(SystemExit):
                self.run_cli("vocal", "init", str(chain))
            ch = no_world(json.loads(chain.read_text()))
            chain.write_text(json.dumps(ch))
            out = self.run_cli("vocal", "run", str(ph), "--chain", str(chain), "-o", str(root / "o"), "--no-pictures")
            self.assertIn("not a listening test", out)
            self.assertTrue((root / "o" / "vocal.wav").is_file())
            with self.assertRaises(SystemExit):
                self.run_cli("vocal", "run", str(ph), "--chain", str(chain), "--preset", "pop")

    def test_preset_takes_bpm_from_the_command_line(self):
        # hyperpop's throws are in note values: --bpm must reach the preset before it is checked.
        from unittest import mock

        seen = {}

        def fake_run(take, out, chain, **kw):
            seen.update(chain)
            raise V.VocalError("stop here")

        with mock.patch.object(V, "run", fake_run), self.assertRaises(SystemExit) as cm:
            self.run_cli("vocal", "run", "take.wav", "--preset", "hyperpop", "--key", "A minor", "--bpm", "160")
        self.assertIn("stop here", str(cm.exception))
        self.assertEqual((seen["bpm"], seen["key"]), (160.0, "A minor"))
        with self.assertRaises(SystemExit) as cm:          # without a tempo, the refusal says what is missing
            self.run_cli("vocal", "run", "take.wav", "--preset", "hyperpop")
        self.assertIn("bpm", str(cm.exception))


if __name__ == "__main__":
    unittest.main()
