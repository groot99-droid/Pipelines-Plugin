"""`au tune`: keys, pitch tracking, the correction curve, the report, and (when pyworld is installed) the
WORLD render and the remix. Everything runs on synthetic voices written to temporary folders; Demucs is faked."""
import _paths  # noqa: F401  (puts src/ on sys.path)

import io
import json
import shutil
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

import numpy as np

from audiotools import cli, doctor
from audiotools.core import tune as T

SR = 22050
HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
try:
    import pyworld  # noqa: F401
    HAVE_WORLD = True
except ImportError:
    HAVE_WORLD = False

C_MAJOR = (0, 2, 4, 5, 7, 9, 11)


def voice(midis, offsets_c, dur=0.5, vib_c=0.0, gap=0.08, sr=SR, formants=((700, 130), (1220, 170), (2600, 250))):
    """A sung vowel: a harmonic series shaped by three formants, one note per entry, each `offset` cents off,
    with optional 5.5 Hz vibrato. F1 at 700 Hz sits on the second harmonic of E4, the octave trap for YIN."""
    parts = []
    for m, off in zip(midis, offsets_c):
        n = int(dur * sr)
        t = np.arange(n) / sr
        f = 440.0 * 2 ** ((m - 69 + (off + vib_c * np.sin(2 * np.pi * 5.5 * t)) / 100.0) / 12.0)
        phase = 2 * np.pi * np.cumsum(f) / sr
        y = np.zeros(n)
        for k in range(1, 25):
            fk = f * k
            amp = sum(np.exp(-((fk - F) / B) ** 2) for F, B in formants) + 0.05
            y += amp / k * np.sin(k * phase) * (fk < sr / 2)
        env = np.minimum(1.0, np.minimum(t / 0.03, (dur - t) / 0.05))
        parts += [0.3 * y / np.abs(y).max() * env, np.zeros(int(gap * sr))]
    return np.concatenate(parts)


MELODY = [60, 62, 64, 65, 67, 65, 64, 62, 60]
DETUNE = [-35, 30, -20, 40, -30, 25, -40, 15, -25]


def rms_db(x):
    return 20 * np.log10(np.sqrt(np.mean(np.asarray(x) ** 2)))


class Keys(unittest.TestCase):
    def test_named_scales(self):
        self.assertEqual(T.parse_key("A minor"), ("A minor", (0, 2, 4, 5, 7, 9, 11)))
        self.assertEqual(T.parse_key("f# major")[1], (1, 3, 5, 6, 8, 10, 11))  # F# G# A# B C# D# E#
        self.assertEqual(T.parse_key("Bb dorian")[0], "A# dorian")
        self.assertEqual(T.parse_key("D minor-pentatonic")[1], (0, 2, 5, 7, 9))
        self.assertEqual(T.parse_key("chromatic")[1], tuple(range(12)))

    def test_short_forms(self):
        self.assertEqual(T.parse_key("Am")[0], "A minor")
        self.assertEqual(T.parse_key("Ebm")[0], "D# minor")
        self.assertEqual(T.parse_key("G")[0], "G major")

    def test_note_list(self):
        self.assertEqual(T.parse_key("C, D E G A"), ("C D E G A", (0, 2, 4, 7, 9)))

    def test_bad(self):
        for bad in ("", "H major", "C nonsense-scale extra"):
            with self.assertRaises(T.TuneError, msg=bad):
                T.parse_key(bad)

    def test_nearest_in_scale(self):
        got = T.nearest_in_scale(np.array([60.4, 60.6, 61.4, 66.0, np.nan]), C_MAJOR)
        self.assertEqual(list(got[:4]), [60, 60, 62, 65])  # C#4 -> C or D, F#4 (a tie) -> F
        self.assertTrue(np.isnan(got[4]))

    def test_detect_key(self):
        f0 = T.midi_to_hz(np.repeat(np.array(MELODY + [60, 64, 67, 60], float), 40))
        name, pcs, conf = T.detect_key(f0)
        self.assertEqual((name, pcs), ("C major", C_MAJOR))
        self.assertGreater(conf, 0.6)

    def test_detect_key_needs_audio(self):
        with self.assertRaises(T.TuneError):
            T.detect_key(np.zeros(100))


class PitchTracking(unittest.TestCase):
    def test_accuracy_across_the_range(self):
        for midi in (45, 52, 60, 64, 69, 76):          # A2 to E5, E4 being the formant octave trap
            x = voice([midi], [0], dur=0.6)
            f0, _ = T.yin(x, SR)
            m = T.hz_to_midi(f0)
            m = m[~np.isnan(m)][5:-5]
            self.assertGreater(m.size, 30, midi)
            self.assertLess(np.max(np.abs(m - midi)) * 100, 5.0, f"midi {midi}: off by {np.max(np.abs(m - midi))}")

    def test_silence_and_noise_are_unvoiced(self):
        f0, _ = T.yin(np.zeros(SR // 2), SR)
        self.assertFalse((f0 > 0).any())
        noise = np.random.default_rng(1).normal(0, 0.2, SR // 2)
        f0, ap = T.yin(noise, SR)
        self.assertLess((f0 > 0).mean(), 0.1)

    def test_too_short(self):
        f0, ap = T.yin(np.zeros(100), SR)
        self.assertEqual((f0.size, ap.size), (0, 0))

    def test_octave_jumps_fold_back(self):
        f0 = np.full(20, 220.0)
        f0[7], f0[12] = 440.0, 110.0
        f0[15] = 0.0
        out = T.fix_octave_jumps(f0)
        self.assertTrue(np.allclose(out[out > 0], 220.0))
        self.assertEqual(out[15], 0.0)

    def test_a_real_leap_is_kept(self):
        f0 = np.array([220.0] * 10 + [440.0] * 10)       # a sung octave leap, held
        self.assertTrue(np.allclose(T.fix_octave_jumps(f0), f0))


class Curve(unittest.TestCase):
    def setUp(self):
        t = np.arange(200) * T.HOP_S
        self.vib = 30.0 * np.sin(2 * np.pi * 5.5 * t)                    # cents
        self.f0 = T.midi_to_hz(60 + (-40 + self.vib) / 100.0)             # C4, 40 cents flat, with vibrato

    def test_speed_zero_is_exact(self):
        out = T.hz_to_midi(T.target_curve(self.f0, C_MAJOR, speed_ms=0))
        self.assertLess(np.max(np.abs(out - 60)) * 100, 0.01)

    def test_slow_speed_keeps_vibrato_and_fixes_the_offset(self):
        out = T.hz_to_midi(T.target_curve(self.f0, C_MAJOR, speed_ms=120))
        late = (out[100:] - 60) * 100
        self.assertLess(abs(np.mean(late)), 6.0)             # centred on the note
        self.assertGreater(np.std(late), 10.0)               # the wobble survives (it was 21 c rms)

    def test_amount(self):
        out = T.hz_to_midi(T.target_curve(T.midi_to_hz(np.full(50, 60.4)), C_MAJOR, speed_ms=0, amount=0.5))
        self.assertAlmostEqual(float(out[0]), 60.2, places=4)

    def test_unvoiced_stays_unvoiced(self):
        f0 = self.f0.copy()
        f0[50:60] = 0
        out = T.target_curve(f0, C_MAJOR, speed_ms=40)
        self.assertTrue((out[50:60] == 0).all())
        self.assertTrue((out[:50] > 0).all())

    def test_hysteresis_holds_a_note_at_the_boundary(self):
        # Hovering around 61.0, halfway between C4 and D4: the note chosen first holds.
        f0 = T.midi_to_hz(61.0 + 0.08 * np.sin(np.arange(100)))
        out = np.round(T.hz_to_midi(T.target_curve(f0, C_MAJOR, speed_ms=0)))
        self.assertEqual(len(set(out.tolist())), 1)

    def test_a_clear_move_changes_note(self):
        f0 = T.midi_to_hz(np.array([60.1] * 30 + [62.1] * 30))
        out = np.round(T.hz_to_midi(T.target_curve(f0, C_MAJOR, speed_ms=0)))
        self.assertEqual((out[0], out[-1]), (60, 62))

    def test_bad_settings(self):
        with self.assertRaises(T.TuneError):
            T.target_curve(self.f0, C_MAJOR, amount=1.5)
        with self.assertRaises(T.TuneError):
            T.target_curve(self.f0, C_MAJOR, speed_ms=-1)

    def test_cents_off(self):
        s = T.cents_off(T.midi_to_hz(np.array([60.1] * 50 + [62.3] * 50)), C_MAJOR)
        self.assertEqual(s["median_abs_cents"], 20.0)
        self.assertEqual(s["within_25c"], 0.5)
        self.assertEqual(s["worst_cents"], 30.0)
        self.assertIsNone(T.cents_off(np.zeros(10), C_MAJOR)["median_abs_cents"])

    def test_soft_limit(self):
        y = np.array([0.1, -0.5, 0.95, -3.0])
        out = T.soft_limit(y, 0.9)
        self.assertEqual(list(out[:2]), [0.1, -0.5])          # below the knee: untouched
        self.assertTrue(np.all(np.abs(out) < 0.9))
        self.assertTrue(np.all(np.sign(out) == np.sign(y)))


class Reference(unittest.TestCase):
    def test_parse(self):
        self.assertIsNone(T.parse_ref("auto"))
        self.assertEqual(T.parse_ref("440"), 0.0)
        self.assertAlmostEqual(T.parse_ref("432"), -31.8, places=1)
        for bad in ("400", "500", "A440"):
            with self.assertRaises(T.TuneError, msg=bad):
                T.parse_ref(bad)

    def test_estimate_from_held_notes_ignores_slides(self):
        held = np.repeat(np.array([60.0, 62.0, 64.0, 65.0]), 40) - 0.38       # every held note 38 c flat
        slide = np.linspace(55.0, 70.0, 60)                                    # a long glide in between
        f0 = T.midi_to_hz(np.concatenate([held[:80], slide, held[80:]]))
        cents, used = T.estimate_reference(f0)
        self.assertAlmostEqual(cents, -38.0, delta=1.0)
        self.assertLessEqual(used, 160)

    def test_wraps_around_the_half_semitone(self):
        f0 = T.midi_to_hz(np.array([60.49] * 40 + [62.51] * 40))               # +49 and -49 agree: about 50
        self.assertAlmostEqual(abs(T.estimate_reference(f0)[0]), 50.0, delta=1.5)

    def test_no_common_grid_gives_no_reference(self):
        # Held notes spread evenly across the semitone (a singer who slides into everything): a circular mean
        # still returns an angle, but it means nothing, so the reference stays at A440 and says why.
        rng = np.random.default_rng(4)
        notes = np.repeat(rng.integers(55, 70, 60), 40) + np.repeat(rng.uniform(-0.5, 0.5, 60), 40)
        f0 = T.midi_to_hz(notes.astype(float))
        cents, used, strength = T.reference_estimate(f0)
        self.assertLess(strength, T.REF_MIN_STRENGTH)
        self.assertEqual(T.estimate_reference(f0), (0.0, used))
        rep = {"source": "x.wav", "speed_ms": 60, "amount": 1, "before": T.cents_off(f0, T.parse_key("C major")[1]),
               "key": {"name": "C major", "notes": ["C"], "detected": False},
               "reference": {"used_hz": 440.0, "used_cents": 0.0, "estimated_hz": T.ref_hz(cents),
                             "estimated_cents": cents, "strength": strength, "consistent": False, "auto": False}}
        line = next(ln for ln in T.render_report(rep).splitlines() if ln.startswith("reference"))
        self.assertIn("share no tuning", line)
        self.assertNotIn("try --ref auto", line)
        # A consistent singer keeps the strength well above the bar.
        held = T.midi_to_hz(np.repeat(np.array([60.0, 62.0, 64.0]), 40) - 0.2 + rng.normal(0, 0.1, 120))
        self.assertGreater(T.reference_estimate(held)[2], 0.5)

    def test_hz(self):
        self.assertEqual(T.ref_hz(0), 440.0)
        self.assertAlmostEqual(T.ref_hz(-38), 430.45, places=1)


class Picture(unittest.TestCase):
    def test_png(self):
        with tempfile.TemporaryDirectory() as td:
            f0 = T.midi_to_hz(np.repeat(np.array(MELODY, float), 30))
            p = T.pitch_picture(f0, f0 * 1.01, C_MAJOR, Path(td) / "p" / "x.png", title="t")
            self.assertEqual(p.read_bytes()[:8], b"\x89PNG\r\n\x1a\n")
            T.pitch_picture(np.zeros(10), None, C_MAJOR, Path(td) / "silent.png")   # no voiced frames: still draws


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg and ffprobe are not on PATH")
class Job(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.vocal = self.tmp / "vocal.wav"
        T.save_wav(voice(MELODY, DETUNE, vib_c=12.0), SR, self.vocal)

    def opts(self, **kw):
        kw.setdefault("sr", SR)
        return T.Options(**kw)

    def test_report_only_needs_no_pyworld(self):
        with mock.patch.object(T, "_pyworld", side_effect=AssertionError("pyworld was called")):
            rep = T.tune(self.vocal, self.tmp / "out.wav", self.opts(key="C major", report_only=True))
        self.assertFalse((self.tmp / "out.wav").exists())
        self.assertNotIn("after", rep)
        self.assertGreater(rep["before"]["median_abs_cents"], 15)
        self.assertEqual(json.loads(Path(rep["report"]).read_text())["key"]["name"], "C major")
        self.assertTrue(Path(rep["picture"]).exists())

    def test_a_flat_singer_with_ref_auto(self):
        flat = self.tmp / "flat.wav"
        T.save_wav(voice(MELODY, [-38] * len(MELODY)), SR, flat)            # in tune with itself, 38 c low
        at_440 = T.tune(flat, self.tmp / "a.wav", self.opts(key="C major", report_only=True))
        own = T.tune(flat, self.tmp / "b.wav", self.opts(key="C major", ref="auto", report_only=True))
        self.assertGreater(at_440["before"]["median_abs_cents"], 30)
        self.assertLess(own["before"]["median_abs_cents"], 5)
        self.assertAlmostEqual(own["reference"]["used_cents"], -38, delta=2)
        self.assertIn("try --ref auto", T.render_report(at_440))
        self.assertNotIn("try --ref auto", T.render_report(own))

    def test_weak_key_is_flagged(self):
        rep = T.tune(self.vocal, self.tmp / "w.wav", self.opts(report_only=True))
        rep["key"]["confidence"] = 0.4
        self.assertIn("weak guess", T.render_report(rep))

    def test_auto_key(self):
        rep = T.tune(self.vocal, self.tmp / "o.wav", self.opts(report_only=True))
        self.assertEqual(rep["key"]["name"], "C major")
        self.assertTrue(rep["key"]["detected"])

    def test_missing_pyworld_names_the_install(self):
        with mock.patch.dict("sys.modules", {"pyworld": None}):
            with self.assertRaisesRegex(T.TuneError, "pip install pyworld"):
                T.tune(self.vocal, self.tmp / "o.wav", self.opts(key="C"))

    def test_refuses_to_overwrite_the_input(self):
        with self.assertRaisesRegex(T.TuneError, "overwrite"):
            T.tune(self.vocal, self.vocal, self.opts(report_only=True))

    def test_missing_file(self):
        with self.assertRaisesRegex(T.TuneError, "no such file"):
            T.tune(self.tmp / "nope.wav", None, self.opts())

    def test_stereo_loads_at_the_same_level(self):
        stereo = self.tmp / "st.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(self.vocal), "-af", "pan=stereo|c0=c0|c1=c0",
                        str(stereo)], check=True)
        a, b = T.load_mono(self.vocal, SR), T.load_mono(stereo, SR)
        self.assertAlmostEqual(rms_db(a), rms_db(b), delta=0.05)

    def test_cli_report(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            cli.main(["tune", str(self.vocal), "-o", str(self.tmp / "c.wav"), "--key", "C major", "--report"])
        self.assertIn("before: median", buf.getvalue())
        self.assertIn("key: C major", buf.getvalue())

    def test_cli_error_exits_cleanly(self):
        with self.assertRaises(SystemExit) as cm:
            cli.main(["tune", str(self.vocal), "--key", "H major", "--report"])
        self.assertIn("au tune:", str(cm.exception.code))

    @unittest.skipUnless(HAVE_WORLD, "pyworld is not installed (extra: tune)")
    def test_robotic_snap(self):
        rep = T.tune(self.vocal, self.tmp / "snap.wav", self.opts(key="C major", speed_ms=0))
        self.assertLess(rep["after"]["median_abs_cents"], 3.0)
        self.assertGreater(rep["after"]["within_10c"], 0.9)
        x, y = T.load_mono(self.vocal, SR), T.load_mono(self.tmp / "snap.wav", SR)
        self.assertEqual(len(x), len(y))
        self.assertAlmostEqual(rms_db(x), rms_db(y), delta=1.0)
        self.assertLess(np.max(np.abs(y)), 0.9)

    @unittest.skipUnless(HAVE_WORLD, "pyworld is not installed (extra: tune)")
    def test_stereo_in_stereo_out_at_the_same_level(self):
        st = self.tmp / "st.wav"
        # two mics that differ a little: the right channel 3 dB down
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(self.vocal), "-af", "pan=stereo|c0=c0|c1=0.708*c0",
                        str(st)], check=True)
        T.tune(st, self.tmp / "st_out.wav", self.opts(key="C major", speed_ms=0))
        a, b = T.load_channels(st, SR), T.load_channels(self.tmp / "st_out.wav", SR)
        self.assertEqual(b.shape[1], 2)
        self.assertAlmostEqual(rms_db(a), rms_db(b), delta=0.5)

    @unittest.skipUnless(HAVE_WORLD, "pyworld is not installed (extra: tune)")
    def test_robotic_snap_at_own_reference(self):
        flat = self.tmp / "flat.wav"
        T.save_wav(voice(MELODY, [-38 + d / 3 for d in DETUNE]), SR, flat)
        rep = T.tune(flat, self.tmp / "fo.wav", self.opts(key="C major", ref="auto", speed_ms=0))
        self.assertLess(rep["after"]["median_abs_cents"], 3.0)
        # it stayed near the singer's pitch instead of moving everything 38 cents up to A440
        before, after = T.load_mono(flat, SR), T.load_mono(self.tmp / "fo.wav", SR)
        f_in, _ = T.yin(before, SR)
        f_out, _ = T.yin(after, SR)
        n = min(f_in.size, f_out.size)
        both = (f_in[:n] > 0) & (f_out[:n] > 0)
        moved = np.median(np.abs(T.hz_to_midi(f_out[:n][both]) - T.hz_to_midi(f_in[:n][both]))) * 100
        self.assertLess(moved, 20.0)

    @unittest.skipUnless(HAVE_WORLD, "pyworld is not installed (extra: tune)")
    def test_natural_keeps_vibrato(self):
        rep = T.tune(self.vocal, self.tmp / "nat.wav", self.opts(key="C major", speed_ms=120))
        after = rep["after"]["median_abs_cents"]
        self.assertLess(after, rep["before"]["median_abs_cents"] / 2)
        self.assertGreater(after, 3.0)                     # the 12-cent vibrato is still there

    @unittest.skipUnless(HAVE_WORLD, "pyworld is not installed (extra: tune)")
    def test_separate_and_remix(self):
        backing = self.tmp / "backing.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"sine=f=130.81:d=5:sample_rate={SR}",
                        "-ac", "2", "-af", "volume=0.1", str(backing)], check=True)
        stereo_vocal = self.tmp / "v2.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(self.vocal), "-af", "pan=stereo|c0=c0|c1=c0",
                        str(stereo_vocal)], check=True)
        fake = mock.Mock(return_value={"vocals": stereo_vocal, "no_vocals": backing})
        with mock.patch("audiotools.core.stems.separate", fake):
            rep = T.tune(self.vocal, self.tmp / "mix.wav",
                         self.opts(key="C major", speed_ms=0, separate=True))
        self.assertEqual(fake.call_args.args[2], ["vocals", "no_vocals"])
        mix = self.tmp / "mix.wav"
        ch = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=channels", "-of", "csv=p=0", str(mix)],
                            capture_output=True, text=True).stdout.strip()
        self.assertEqual(ch, "2")
        self.assertTrue(Path(rep["vocal"]).exists())
        # the vocal goes back in at its own level: the mix is the vocal plus a quiet backing
        self.assertAlmostEqual(rms_db(T.load_mono(mix, SR)), rms_db(T.load_mono(stereo_vocal, SR)), delta=1.0)
        self.assertLess(rep["after"]["median_abs_cents"], 3.0)


class Doctor(unittest.TestCase):
    def test_lists_pyworld(self):
        rep = doctor.report()
        self.assertIn("pyworld", rep["optional"])
        self.assertIn("demucs", rep["optional"])


if __name__ == "__main__":
    unittest.main()
