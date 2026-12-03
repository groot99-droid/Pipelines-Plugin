"""au repair: every stage on damage made the way the real fault arises, with a known right answer, plus the
chain, the diagnosis, the file alignment and the command line. Synthetic sounds in temporary folders."""
from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

import _paths  # noqa: F401
import _synth as S
from audiotools.core import repair as R
from audiotools.core import tune as T

SR = S.SR
BIN = Path(__file__).resolve().parent.parent / "bin" / "au.py"


def st(name: str, **over) -> dict:
    ch = R.preset_chain("gentle")
    s = next(x for x in ch["stages"] if x["stage"] == name)
    s.update(over)
    ch["stages"] = [s if x["stage"] == name else x for x in ch["stages"]]
    return next(x for x in R.validate(ch)["stages"] if x["stage"] == name)


def rms_db(x: np.ndarray) -> float:
    return 10 * math.log10(max(float(np.mean(np.asarray(x, float) ** 2)), 1e-30))


def err_db(y: np.ndarray, ref: np.ndarray) -> float:
    n = min(y.shape[0], ref.shape[0])
    return rms_db(y[:n] - ref[:n]) - rms_db(ref[:n])


def band_db(x: np.ndarray, lo: float, hi: float) -> float:
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(x.size, 1 / SR)
    return 10 * math.log10(max(float(np.sum(np.abs(X[(f >= lo) & (f < hi)]) ** 2)), 1e-30))


def seg(x: np.ndarray, a: float, b: float) -> np.ndarray:
    return x[int(a * SR): int(b * SR)]


class Chain(unittest.TestCase):
    def test_presets_have_the_eleven_stages_in_order(self):
        for p in R.PRESETS:
            ch = R.preset_chain(p)
            self.assertEqual([s["stage"] for s in ch["stages"]], R.ORDER)
        self.assertEqual(len(R.ORDER), 11)
        self.assertEqual(set(R.WHAT), set(R.ORDER))

    def test_unknown_or_out_of_range_settings_are_refused(self):
        ch = R.preset_chain("gentle")
        ch["stages"][4]["reduse_db"] = 3
        with self.assertRaisesRegex(R.RepairError, "unknown setting 'reduse_db'"):
            R.validate(ch)
        ch = R.preset_chain("gentle")
        ch["stages"][R.ORDER.index("level")]["amount"] = 3
        with self.assertRaisesRegex(R.RepairError, "between 0 and 1"):
            R.validate(ch)
        ch = R.preset_chain("gentle")
        ch["stages"] = ch["stages"][::-1]
        with self.assertRaisesRegex(R.RepairError, "in this order"):
            R.validate(ch)
        ch = R.preset_chain("gentle")
        ch["stages"][6]["bells"] = [{"hz": 3000, "db": 4}]
        with self.assertRaisesRegex(R.RepairError, "bells"):
            R.validate(ch)
        ch = R.preset_chain("gentle")
        ch["stages"][4]["profile"] = [2, 1]
        with self.assertRaisesRegex(R.RepairError, "profile"):
            R.validate(ch)

    def test_a_chain_written_before_nasal_still_loads_with_it_off(self):
        ch = R.preset_chain("voice")
        ch["stages"] = [s for s in ch["stages"] if s["stage"] != "nasal"]
        out = R.validate(ch)
        self.assertEqual([s["stage"] for s in out["stages"]], R.ORDER)
        self.assertFalse(next(s for s in out["stages"] if s["stage"] == "nasal")["on"])

    def test_only_turns_the_named_stages_on(self):
        ch = R.preset_chain("gentle", only=["denoise", "level"])
        self.assertEqual([s["stage"] for s in ch["stages"] if s["on"]], ["denoise", "level"])


class Align(unittest.TestCase):
    def test_a_late_inverted_channel_is_moved_back_and_flipped(self):
        x, _ = S.voice()
        x = x + 0.003 * np.random.default_rng(2).standard_normal(x.size)
        st2 = np.stack([x, -R.shift(x, 13.4)], axis=1)
        m = R.measure_align(st2, SR)
        self.assertAlmostEqual(m["delay_ms"], 13.4 / SR * 1000, delta=0.01)
        self.assertEqual(m["polarity"], -1)
        y, rep = R.st_align(st2, st("align"), SR, None)
        self.assertTrue(rep["channels"][0]["polarity_flipped"])
        self.assertGreater(R.M.correlation(y), 0.99)
        self.assertLess(abs(R.measure_align(y, SR)["delay_ms"]), 0.01)

    def test_mono_is_left_alone(self):
        x, _ = S.voice()
        y, rep = R.st_align(x, st("align"), SR, None)
        self.assertIs(y, x)
        self.assertIn("skipped", rep)

    def test_separate_files_are_aligned_to_the_first(self):
        x, _ = S.voice()
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            T.save_wav(x * 0.5, SR, d / "a.wav")
            late = np.concatenate([np.zeros(int(0.12 * SR)), x * 0.4])[: x.size]
            T.save_wav(late, SR, d / "b.wav")
            rep = R.align_files([d / "a.wav", d / "b.wav"], d / "out")
            self.assertAlmostEqual(rep["files"][1]["moved_ms"], -120.0, delta=0.1)
            y = T.load_mono(d / "out" / "b.aligned.wav", SR)
            self.assertGreater(np.corrcoef(y[: x.size], x[: y.size])[0, 1], 0.99)
            self.assertTrue((d / "out" / "align.json").exists())


def rep_level(x: np.ndarray) -> float:
    return R.clip_runs(x)[1]


class Declip(unittest.TestCase):
    def test_clipped_peaks_are_rebuilt_closer_to_the_original(self):
        x, _ = S.voice()
        loud = x * 1.3
        lvl = 0.55
        clipped = np.clip(loud, -lvl, lvl)
        m = R.measure_clip(clipped, SR)
        self.assertGreater(m["clipped_runs"], 500)
        y, rep = R.st_declip(clipped, st("declip"), SR, None)
        mask = np.abs(loud) > lvl
        before = rms_db(clipped[mask] - loud[mask])
        after = rms_db(y[mask] - loud[mask])
        self.assertLess(after, before - 6, f"clipped error {before:.1f} dB, repaired {after:.1f} dB")
        self.assertTrue(np.all(np.abs(y[mask]) >= rep_level(clipped) - 1e-9), "a rebuilt peak stays above the clip")
        quiet = np.abs(clipped) < 0.3
        np.testing.assert_array_equal(y[quiet], clipped[quiet])

    def test_an_unclipped_sound_is_untouched(self):
        x, _ = S.voice()
        y, rep = R.st_declip(x, st("declip"), SR, None)
        self.assertEqual(R.measure_clip(x, SR)["clipped_runs"], 0)
        np.testing.assert_array_equal(y, x)


def _clicks(x: np.ndarray, n: int = 12, seed: int = 1) -> tuple[np.ndarray, list[int]]:
    """Mouth-click-like bursts: 0.2-1.4 ms of a sharp, rough spike, between and inside notes."""
    rng = np.random.default_rng(seed)
    y = x.copy()
    pos = []
    for _ in range(n):
        p = int(rng.uniform(0.3, x.size / SR - 0.3) * SR)
        L = int(rng.integers(8, 60))
        y[p:p + L] += rng.uniform(0.15, 0.35) * np.hanning(L) * np.sign(rng.standard_normal(L))
        pos.append(p)
    return y, pos


class Declick(unittest.TestCase):
    def test_clicks_are_found_and_repaired(self):
        x, w = S.voice()
        y, pos = _clicks(x)
        found = R.find_clicks(y, SR)
        hits = [p for p in pos if any(a - 0.003 * SR < p < b for a, b in found)]
        self.assertGreaterEqual(len(hits), 9, f"found {len(hits)} of {len(pos)}")
        z, rep = R.st_declick(y, st("declick"), SR, None)
        self.assertGreaterEqual(rep["channels"][0]["repaired"], 6)
        quiet = []
        for p in hits:
            i = np.arange(p - int(0.002 * SR), p + int(0.004 * SR))
            before, after = rms_db(y[i] - x[i]), rms_db(z[i] - x[i])
            self.assertLess(after, before + 0.5, f"a repair at {p / SR:.3f} s made it worse")
            if rms_db(x[i]) < before - 6:                 # a click that stands out of what is under it
                quiet.append(before - after)
        self.assertTrue(quiet)
        self.assertGreater(float(np.median(quiet)), 20, quiet)

    def test_a_clean_voice_is_barely_changed(self):
        x, _ = S.voice()
        self.assertLessEqual(len(R.find_clicks(x, SR)), 1)
        z, _ = R.st_declick(x, st("declick"), SR, None)
        self.assertLess(err_db(z, x), -40)


class Lowend(unittest.TestCase):
    def _pops(self, x):
        y = x.copy()
        times = [0.9, 4.0, 7.1]
        for t in times:
            n = int(0.08 * SR)
            tt = np.arange(n) / SR
            y[int(t * SR):int(t * SR) + n] += 0.6 * np.sin(2 * np.pi * 45 * tt) * np.exp(-tt / 0.025)
        return y, times

    def test_pops_are_found_and_cut_and_the_voice_kept(self):
        x, _ = S.voice()
        y, times = self._pops(x)
        m = R.measure_lowend(y, SR)
        self.assertGreaterEqual(m["pops"], 3)
        for t in times:
            self.assertTrue(any(abs(t - p) < 0.06 for p in m["pop_times_s"]), (t, m["pop_times_s"]))
        z, rep = R.st_lowend(y, st("lowend"), SR, None)
        for t in times:
            self.assertLess(band_db(seg(z, t, t + 0.1), 20, 100), band_db(seg(y, t, t + 0.1), 20, 100) - 10)
        self.assertLess(abs(band_db(seg(z, 1.5, 2.0), 300, 3000) - band_db(seg(x, 1.5, 2.0), 300, 3000)), 0.5)
        self.assertEqual(R.measure_lowend(x, SR)["pops"], 0)

    def test_wind_is_turned_down(self):
        x, _ = S.voice()
        rng = np.random.default_rng(4)
        n = int(2.0 * SR)
        wind = M_low(rng.standard_normal(n), 120) * 0.25 * (0.6 + 0.4 * np.sin(np.linspace(0, 9, n)))
        y = x.copy()
        y[int(2 * SR):int(2 * SR) + n] += wind
        m = R.measure_lowend(y, SR)
        self.assertGreater(m["wind_s"], 0.5)
        z, _ = R.st_lowend(y, st("lowend"), SR, None)
        self.assertLess(band_db(seg(z, 2.2, 3.8), 20, 100), band_db(seg(y, 2.2, 3.8), 20, 100) - 6)


def M_low(x: np.ndarray, hz: float) -> np.ndarray:
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(x.size, 1 / SR)
    X[f > hz] = 0
    return np.fft.irfft(X, x.size)


class Denoise(unittest.TestCase):
    def test_steady_noise_comes_down_and_the_voice_stays(self):
        x, _ = S.voice()
        noise = 10 ** (-48 / 20) * np.random.default_rng(3).standard_normal(x.size)
        y = x + noise
        before = R.measure_noise(y, SR)
        z, rep = R.st_denoise(y, st("denoise"), SR, None)
        after = R.measure_noise(z, SR)
        self.assertGreater(after["snr_db"], before["snr_db"] + 8)
        a, b = 0.3, 1.8
        self.assertLess(abs(rms_db(seg(z, a, b)) - rms_db(seg(x, a, b))), 1.0)

    def test_a_named_noise_stretch_is_the_profile(self):
        x, _ = S.voice()
        y = x + 10 ** (-50 / 20) * np.random.default_rng(3).standard_normal(x.size)
        z, rep = R.st_denoise(y, st("denoise", profile=[0.0, 0.2]), SR, None)
        self.assertIn("[0.0, 0.2]", rep["noise_profile"])
        self.assertLess(rms_db(seg(z, 0.02, 0.2)), rms_db(seg(y, 0.02, 0.2)) - 8)

    def test_bleed_from_a_reference_is_removed(self):
        x, _ = S.voice()
        rng = np.random.default_rng(9)
        backing = np.concatenate([S.note(0.5, 110 * 2 ** (rng.integers(0, 12) / 12), SR, 50 + i, 0) * 0.5
                                  for i in range(int(x.size / SR / 0.5) + 1)])[: x.size]
        leak = S.resonate(R.shift(backing, 0.02 * SR), 800, -6, 1) * 10 ** (-14 / 20)
        y = x + leak
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "backing.wav"
            T.save_wav(backing, SR, p)
            z, rep = R.st_denoise(y, st("denoise", reduce_db=0.0, bleed_from=str(p)), SR, None)
        self.assertAlmostEqual(rep["bleed"]["delay_ms"], 20.0, delta=0.5)
        gaps = np.concatenate([seg(y, 0.0, 0.25), seg(y, 2.6, 2.85)])
        gz = np.concatenate([seg(z, 0.0, 0.25), seg(z, 2.6, 2.85)])
        self.assertLess(rms_db(gz), rms_db(gaps) - 8, "the backing alone (between phrases) comes down")
        self.assertLess(err_db(z, x), err_db(y, x) - 3)


class Dereverb(unittest.TestCase):
    def test_rt60_is_estimated_and_the_tail_comes_down(self):
        x, w = S.voice(breaths=False, sibilants=False)
        wet = np.convolve(x, S.reverb_ir(0.8))[: x.size + int(0.5 * SR)]
        rt = R.estimate_rt60(wet, SR)
        self.assertIsNotNone(rt)
        self.assertGreater(rt, 0.45)
        self.assertLess(rt, 1.3)
        dry_rt = R.estimate_rt60(x, SR)
        self.assertLess(dry_rt or 0, 0.3)
        z, rep = R.st_dereverb(wet, st("dereverb", amount=1.0), SR, None)
        tails = [(b + 0.06, b + 0.35) for _, b in w["phrases"]]
        t_wet = np.mean([rms_db(seg(wet, a, b)) for a, b in tails])
        t_z = np.mean([rms_db(seg(z, a, b)) for a, b in tails])
        self.assertLess(t_z, t_wet - 4, f"tails {t_wet:.1f} -> {t_z:.1f} dB")
        body = [(a + 0.1, a + 0.5) for a, _ in w["phrases"]]
        self.assertLess(abs(np.mean([rms_db(seg(z, a, b)) - rms_db(seg(wet, a, b)) for a, b in body])), 3.0)

    def test_a_slapback_echo_is_found_and_cancelled(self):
        x, _ = S.voice(breaths=False)
        d = int(0.12 * SR)
        y = x.copy()
        y[d:] += 0.5 * x[:-d]
        e = R.find_echo(y, SR, 0.25)
        self.assertIsNotNone(e)
        self.assertAlmostEqual(e[0], 0.12, delta=0.002)
        self.assertAlmostEqual(e[1], 0.5, delta=0.12)
        z, rep = R.st_dereverb(y, st("dereverb", amount=0.0), SR, None)
        self.assertIn("echo_removed", rep)
        self.assertLess(err_db(z, x), err_db(y, x) - 10)
        self.assertIsNone(R.find_echo(x, SR, 0.25), "a held note's periodicity is not an echo")


class Resonance(unittest.TestCase):
    def test_a_band_that_rings_in_one_phrase_is_cut_there(self):
        x, w = S.voice()
        a, b = w["phrases"][2]
        y = x.copy()
        y[int(a * SR):int(b * SR)] = S.resonate(x[int(a * SR):int(b * SR)], 4500, 10, 8)
        m = R.measure_resonance(y, SR)
        self.assertGreater(m["ringing_share"], 0.1)
        self.assertLess(abs(m["worst_hz"] - 4500), 300)
        self.assertLess(R.measure_resonance(x, SR)["ringing_share"], 0.05)
        z, rep = R.st_resonance(y, st("resonance", depth=1.0, max_cut_db=12), SR, None)
        self.assertLess(band_db(seg(z, a, b), 4200, 4800), band_db(seg(y, a, b), 4200, 4800) - 3)
        a0, b0 = w["phrases"][0]
        self.assertLess(abs(band_db(seg(z, a0, b0), 4200, 4800) - band_db(seg(y, a0, b0), 4200, 4800)), 1.5)

    def test_a_confirmed_bell_is_a_fixed_cut(self):
        x, _ = S.voice()
        z, rep = R.st_resonance(x, st("resonance", depth=0.0, bells=[{"hz": 3000, "db": -6, "q": 4}]), SR, None)
        self.assertAlmostEqual(band_db(z, 2950, 3050) - band_db(x, 2950, 3050), -6, delta=0.8)


class Nasal(unittest.TestCase):
    """A melody whose top notes gain a +9 dB peak at 2.2 kHz (the way a voice gets nasal as it climbs)."""

    @staticmethod
    def melody(nasal_db: float) -> tuple[np.ndarray, list, list]:
        parts, t, hi, lo = [np.zeros(int(0.2 * SR))], 0.2, [], []
        for k, semis in enumerate([0, 2, 4, 5, 0, 12, 14, 2, 4, 12, 14, 5, 0, 12, 4, 14]):
            y = S.note(0.6, 196 * 2 ** (semis / 12), seed=k, vibrato=0.15) * 0.5
            if semis >= 12:
                y = S.resonate(y, 2200, nasal_db, 3)
                hi.append((t + 0.1, t + 0.5))
            else:
                lo.append((t + 0.1, t + 0.5))
            parts += [y, np.zeros(int(0.05 * SR))]
            t += 0.65
        return np.concatenate(parts), hi, lo

    @staticmethod
    def band(x, spans):
        return float(np.mean([band_db(seg(x, a, b), 1900, 2500) for a, b in spans]))

    def test_the_high_notes_lose_their_excess_and_the_low_notes_are_left(self):
        x, hi, lo = self.melody(9)
        s = st("nasal", amount=1.0, max_cut_db=12)
        m = R.measure_nasal(x, SR, s)
        self.assertGreater(m["excess_db"], 6)
        self.assertLess(abs(m["excess_hz"] - 2200), 450)
        on, why = R.recommend("nasal", m)
        self.assertTrue(on, why)
        z, rep = R.st_nasal(x, s, SR, None)
        self.assertGreater(rep["max_cut_db"], 4)
        self.assertLess(self.band(z, hi), self.band(x, hi) - 4)
        self.assertLess(abs(self.band(z, lo) - self.band(x, lo)), 0.5)
        self.assertLess(R.measure_nasal(z, SR, s)["excess_db"], m["excess_db"] - 3)

    def test_an_even_voice_is_left_alone(self):
        x, _, _ = self.melody(0)
        s = st("nasal", amount=1.0)
        on, why = R.recommend("nasal", R.measure_nasal(x, SR, s))
        self.assertFalse(on, why)
        z, rep = R.st_nasal(x, s, SR, None)
        # an octave up the harmonics sample the same formants half as densely, so a small cut remains when forced on
        self.assertLess(rep["max_cut_db"], 2.5)


class Deess(unittest.TestCase):
    def test_sibilants_come_down_and_the_notes_stay(self):
        x, w = S.voice()
        y = x.copy()
        loud = []
        for a, b in w["phrases"]:
            loud.append((b - 0.15, b))
        for a, b in loud:
            y[int(a * SR):int(b * SR)] *= 3.0
        z, rep = R.st_deess(y, st("deess"), SR, None)
        sib = [p for p in loud if band_db(seg(y, *p), 5000, 9000) > band_db(seg(y, *p), 200, 3000)]
        self.assertTrue(sib)
        for p in sib:
            self.assertLess(band_db(seg(z, *p), 5000, 9000), band_db(seg(y, *p), 5000, 9000) - 3)
        a, b = w["phrases"][1]
        self.assertLess(abs(rms_db(seg(z, a, a + 1)) - rms_db(seg(y, a, a + 1))), 0.5)


class Breath(unittest.TestCase):
    def test_breaths_are_found_and_turned_down(self):
        x, w = S.voice()
        x = x + 10 ** (-70 / 20) * np.random.default_rng(1).standard_normal(x.size)
        d = R.find_breaths(x, SR)
        found = [(a * R.HOP_S, b * R.HOP_S) for a, b in d["breaths"]]
        for a, b in w["breaths"]:
            self.assertTrue(any(fa < b and fb > a for fa, fb in found), (a, found))
        z, rep = R.st_breath(x, st("breath", breath_db=-12, silence_db=0), SR, None)
        for a, b in w["breaths"]:
            self.assertAlmostEqual(rms_db(seg(z, a + 0.08, b - 0.08)) - rms_db(seg(x, a + 0.08, b - 0.08)), -12, delta=1.5)
        for a, b in w["phrases"]:
            self.assertLess(abs(rms_db(seg(z, a + 0.1, b - 0.2)) - rms_db(seg(x, a + 0.1, b - 0.2))), 0.5)

    def test_long_silences_can_be_shortened(self):
        x, _ = S.voice(breaths=False)
        x = np.concatenate([x, np.zeros(2 * SR), x]) + 10 ** (-70 / 20) * np.random.default_rng(1).standard_normal(2 * x.size + 2 * SR)
        z, rep = R.st_breath(x, st("breath", shorten_over_s=0.6), SR, None)
        self.assertGreater(rep["shortened_s"], 1.2)
        self.assertEqual(z.shape[0], x.shape[0] - int(round(rep["shortened_s"] * SR)) or z.shape[0])


class Level(unittest.TestCase):
    def test_phrases_are_brought_together_without_lifting_the_gaps(self):
        x, w = S.voice(levels_db=(0, -9, 0, 5))
        x = x + 10 ** (-65 / 20) * np.random.default_rng(1).standard_normal(x.size)
        before = R.measure_level(x, SR)
        z, rep = R.st_level(x, st("level", amount=1.0, max_boost_db=12, max_cut_db=12), SR, None)
        after = R.measure_level(z, SR)
        self.assertLess(after["spread_db"], before["spread_db"] * 0.6)
        lv = [rms_db(seg(z, a + 0.15, b - 0.15)) for a, b in w["phrases"]]
        self.assertLess(max(lv) - min(lv), 6)
        self.assertLessEqual(rms_db(seg(z, 0.02, 0.2)), rms_db(seg(x, 0.02, 0.2)) + 0.5)


class RunAndDiagnose(unittest.TestCase):
    def _damaged(self) -> np.ndarray:
        x, _ = S.voice()
        y, _ = _clicks(x, 6, 7)
        y = y + 10 ** (-50 / 20) * np.random.default_rng(3).standard_normal(y.size)
        y = np.clip(y * 1.3, -0.55, 0.55)                 # the converter clips last
        return np.stack([y, R.shift(y, 6.0)], axis=1)

    def test_diagnosis_finds_the_damage_and_not_on_a_clean_voice(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            x, _ = S.voice()
            T.save_wav(x * 0.8, SR, d / "clean.wav")
            T.save_wav(np.clip(self._damaged(), -1, 1), SR, d / "bad.wav", 2)
            clean = {r["stage"]: r["recommend"] for r in R.diagnose(d / "clean.wav")["stages"]}
            bad = {r["stage"]: r["recommend"] for r in R.diagnose(d / "bad.wav")["stages"]}
        for s in ("align", "declip", "lowend", "dereverb"):
            self.assertFalse(clean[s], s)
        for s in ("align", "declip", "declick", "denoise"):
            self.assertTrue(bad[s], s)

    def test_the_command_line_runs_a_chain_from_a_diagnosis_with_solo_files(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            T.save_wav(np.clip(self._damaged(), -1, 1), SR, d / "bad.wav", 2)
            r = subprocess.run([sys.executable, str(BIN), "repair", "init", str(d / "chain.json"), "--from",
                                str(d / "bad.wav")], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            ch = json.loads((d / "chain.json").read_text())
            self.assertIn("diagnosis", ch)
            self.assertTrue(next(s for s in ch["stages"] if s["stage"] == "declip")["on"])
            r = subprocess.run([sys.executable, str(BIN), "repair", "run", str(d / "bad.wav"), "--chain",
                                str(d / "chain.json"), "-o", str(d / "out"), "--solo"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("not a listening test", r.stdout)
            c = json.loads((d / "out" / "checks.json").read_text())
            on = [s for s in c["stages"] if s["on"]]
            self.assertTrue(on)
            for s in on:
                self.assertTrue(Path(s["picture"]).exists())
                self.assertTrue(Path(s["solo"]["wav"]).exists())
            self.assertTrue((d / "out" / "repaired.wav").exists())
            self.assertEqual(c["output"]["clipped"], 0)
            self.assertAlmostEqual(c["output"]["lufs"], -16.0, delta=1.0)
            r = subprocess.run([sys.executable, str(BIN), "repair", "diagnose", str(d / "bad.wav")],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("declip", r.stdout)
            r = subprocess.run([sys.executable, str(BIN), "repair", "run", str(d / "bad.wav"), "-o", str(d)],
                               capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0)
            self.assertNotIn("Traceback", r.stderr)


if __name__ == "__main__":
    unittest.main()
