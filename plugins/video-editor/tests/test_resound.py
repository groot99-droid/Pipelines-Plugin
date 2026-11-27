"""`ve resound`: the analysis (STFT, features, segments, bands, regions, HPSS), the stress operations, the cut list
(validation, sha256, determinism, lineage), breaking, the auto modes (concatenative match, sort), the kit and
`ve compose --kit`, and the CLI. Every sound is synthesised, at 22.05 kHz, in a temporary folder."""
import _paths  # noqa: F401  (puts src/ on sys.path)

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import numpy as np

from videoeditor import cli
from videoeditor.core import compose as C
from videoeditor.core import tune as T
from videoeditor.core.resound import auto, breaker, cutlist as CL, dsp, kit as K

SR = 22050
try:
    import pyworld  # noqa: F401
    HAVE_WORLD = True
except ImportError:
    HAVE_WORLD = False


def tone(hz=440.0, sec=1.0, amp=0.5, sr=SR, decay=None):
    t = np.arange(int(sec * sr)) / sr
    y = amp * np.sin(2 * np.pi * hz * t)
    return y * np.exp(-t / decay) if decay else y


def noise(sec=1.0, amp=0.3, seed=0, sr=SR):
    return amp * np.random.default_rng(seed).standard_normal(int(sec * sr)).clip(-3, 3) / 3


def clicks(times, sec=1.0, sr=SR):
    y = np.zeros(int(sec * sr))
    for t in times:
        i = int(t * sr)
        n = int(0.03 * sr)
        y[i:i + n] += 0.8 * np.random.default_rng(int(t * 1000)).standard_normal(n) * np.exp(-np.arange(n) / (0.005 * sr))
    return np.clip(y, -1, 1)


def centroid(x, sr=SR):
    return dsp.summarise(dsp.frame_features(x, sr))["centroid_hz"]


class Tmp(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.dir = Path(self._td.name)

    def tearDown(self):
        self._td.cleanup()

    def wav(self, name, x):
        p = self.dir / "src" / name
        T.save_wav(x, SR, p)
        return p

    def cutlist(self, cl, name="cuts.json"):
        p = self.dir / name
        p.write_text(json.dumps(cl), encoding="utf-8")
        return p


class Analysis(unittest.TestCase):
    def test_stft_round_trip_is_exact(self):
        x = noise(0.7)
        y = dsp.istft(dsp.stft(x), len(x))
        self.assertLess(float(np.max(np.abs(x - y))), 1e-9)

    def test_features_tell_tone_from_noise(self):
        ft, fn = dsp.summarise(dsp.frame_features(tone(1000), SR)), dsp.summarise(dsp.frame_features(noise(), SR))
        self.assertAlmostEqual(ft["centroid_hz"], 1000, delta=60)
        self.assertLess(ft["flatness"], 0.01)
        self.assertGreater(fn["flatness"], 0.3)
        self.assertAlmostEqual(ft["rms_db"], -9.0, delta=0.5)        # a 0.5 sine is -9 dBFS RMS

    def test_segment_orders_hit_body_tail(self):
        x = np.concatenate([np.zeros(int(0.1 * SR)), tone(300, 1.2, 0.8, decay=0.25)])
        s = dsp.segment(x, SR, [0.1])[0]
        self.assertLessEqual(s["hit"][0], 0.11)
        self.assertLessEqual(s["hit"][1], s["body"][0] + 1e-6)
        self.assertLessEqual(s["body"][1], s["tail"][0] + 1e-6)
        self.assertTrue(0.02 <= s["hit"][1] - s["hit"][0] <= 0.2)

    def test_energy_bands_split_energy_and_survive_a_pure_tone(self):
        bands = dsp.energy_bands(noise(), SR, 4)
        self.assertEqual(len(bands), 4)
        self.assertTrue(all(b[1] > b[0] for b in bands))
        for b in dsp.energy_bands(tone(500), SR, 4):
            self.assertGreaterEqual(b[1] / b[0], 1.12)

    def test_regions_find_a_tone_burst(self):
        x = np.zeros(SR)
        x[int(0.4 * SR):int(0.6 * SR)] = tone(2000, 0.2, 0.5)
        r = dsp.regions(x, SR, 2)[0]
        self.assertTrue(0.3 <= r["t"][0] <= 0.45 and 0.55 <= r["t"][1] <= 0.7, r)
        self.assertTrue(r["band"][0] <= 2000 <= r["band"][1], r)

    def test_hpss_separates_tone_from_clicks(self):
        tn, ck = tone(440, 1.0, 0.3), clicks([0.2, 0.5, 0.8])
        h, p = dsp.hpss(tn + ck)
        self.assertGreater(np.dot(h, tn) / np.linalg.norm(h) / np.linalg.norm(tn), 0.9)
        self.assertGreater(np.dot(p, ck) / np.linalg.norm(p) / np.linalg.norm(ck), 0.6)


class Stress(unittest.TestCase):
    def rng(self):
        return np.random.default_rng(3)

    def test_stretch_paul_and_freeze_lengths(self):
        x = tone(440, 0.5)
        self.assertAlmostEqual(len(dsp.stretch_paul(x, SR, 8, self.rng())) / SR, 4.0, delta=0.1)
        self.assertAlmostEqual(len(dsp.freeze(x, SR, 0.25, 3.0, self.rng())) / SR, 3.0, delta=0.05)
        self.assertAlmostEqual(len(dsp.stretch_pv(x, 1.5)) / len(x), 1.5, delta=0.02)

    def test_pitch_moves_the_centroid_far(self):
        up = dsp.pitch(tone(300, 1.0), 24, SR, self.rng())
        self.assertAlmostEqual(centroid(up), 1200, delta=120)
        self.assertAlmostEqual(len(up), SR, delta=SR * 0.02)

    def test_crush_quantises_and_holds(self):
        y = dsp.crush(tone(440, 0.2), SR, bits=3, rate=2000)
        self.assertLessEqual(len(np.unique(np.round(y, 6))), 2 ** 3 + 1)
        self.assertTrue(np.all(y[1:5] == y[0]))                      # sample-and-hold at 2 kHz

    def test_granulate_is_seeded(self):
        x = noise(0.5)
        a = dsp.granulate(x, SR, np.random.default_rng(5), length=1.0)
        b = dsp.granulate(x, SR, np.random.default_rng(5), length=1.0)
        self.assertTrue(np.array_equal(a, b))
        self.assertAlmostEqual(len(a) / SR, 1.0, delta=0.05)

    def test_cross_gives_noise_the_tones_colour(self):
        y = dsp.cross(noise(1.0), tone(1500, 1.0), 1.0)
        self.assertAlmostEqual(centroid(y), 1500, delta=500)

    @unittest.skipUnless(HAVE_WORLD, "pyworld not installed")
    def test_world_layers_and_swap(self):
        from videoeditor.core.resound import world
        t = np.arange(SR) / SR                                       # a buzzy note with vibrato, like a voice
        f = 220 * 2 ** (0.3 * np.sin(2 * np.pi * 5 * t) / 12)
        ph = 2 * np.pi * np.cumsum(f) / SR
        x = 0.3 * sum(np.sin(k * ph) / k for k in range(1, 12))
        for part in ("envelope", "harmonic", "noise"):
            self.assertTrue(np.all(np.isfinite(world.layer(x, SR, part))), part)
        p = world.layer(x, SR, "pitch")
        self.assertEqual(len(p), len(x))
        fp, _ = T.yin(p, SR)
        self.assertAlmostEqual(float(np.median(fp[fp > 0])), 220, delta=10)
        y = world.swap(x, SR, f0_shift=7)
        f0, _ = T.yin(y, SR)
        self.assertAlmostEqual(float(np.median(f0[f0 > 0])), 330, delta=12)


class CutList(Tmp):
    def base(self):
        p = self.wav("tone.wav", tone(440, 1.0, 0.5))
        q = self.wav("noise.wav", noise(1.0))
        sp, sq = CL.sha256_file(p), CL.sha256_file(q)
        return {"version": 1, "kind": "resound-cutlist", "sr": SR, "seed": 7,
                "files": {sp: "src/tone.wav", sq: "src/noise.wav"},
                "slices": [
                    {"name": "a", "id": "lib/tone", "sha256": sp, "t": [0.1, 0.5], "band": None, "layer": "full",
                     "ops": [{"op": "stretch", "factor": 6}, {"op": "crush", "bits": 6}]},
                    {"name": "b", "id": "lib/noise", "sha256": sq, "t": [0, 1], "band": [1000, 3000],
                     "layer": "full", "ops": [{"op": "granulate", "length": 1.0}, {"op": "reverse"}]},
                    {"name": "c", "id": "lib/noise", "sha256": sq, "t": [0, 1], "band": None, "layer": "full",
                     "ops": [{"op": "cross", "envelope_from": "a"}]}],
                "outputs": [{"name": "piece", "place": [{"slice": "a", "at": 0}, {"slice": "b", "at": 0.5},
                                                        {"slice": "c", "at": 1.0, "gain_db": -6}]}]}

    def test_validation_names_the_problem(self):
        cl = self.base()
        cl["slices"][0]["ops"][0] = {"op": "stretch"}
        with self.assertRaisesRegex(CL.ResoundError, "factor"):
            CL.validate(cl)
        cl = self.base()
        cl["slices"][0]["ops"].append({"op": "explode"})
        with self.assertRaisesRegex(CL.ResoundError, "explode"):
            CL.validate(cl)
        cl = self.base()
        cl["slices"][0]["ops"] = [{"op": "cross", "envelope_from": "c"}]
        with self.assertRaisesRegex(CL.ResoundError, "loop"):
            CL.validate(cl)
        cl = self.base()
        cl["slices"][0]["sha256"] = "zz"
        with self.assertRaises(CL.ResoundError):
            CL.validate(cl)

    def test_render_is_deterministic_and_traces_sources(self):
        cuts = self.cutlist(self.base())
        r1 = CL.render(cuts, self.dir / "r1")
        r2 = CL.render(cuts, self.dir / "r2", write_slices=False, slice_pictures=False)
        w1, w2 = (Path(r["outputs"]["piece"]["wav"]).read_bytes() for r in (r1, r2))
        self.assertEqual(w1, w2)
        o = json.loads((self.dir / "r1" / "outputs" / "piece.json").read_text())
        self.assertEqual({s["id"] for s in o["sources"]}, {"lib/tone", "lib/noise"})
        self.assertIn("envelope_from<-a", o["lineage"][2]["ops"])
        for f in ("lineage.png", "render.json", "pictures/a.png", "pictures/b.png", "slices/a.wav", "outputs/piece.png"):
            self.assertTrue((self.dir / "r1" / f).is_file(), f)
        self.assertAlmostEqual(len(T.load_mono(Path(r1["slices"]["a"]), SR)) / SR, 2.4, delta=0.1)

    def test_a_changed_source_is_refused(self):
        cuts = self.cutlist(self.base())
        T.save_wav(tone(450, 1.0), SR, self.dir / "src" / "tone.wav")
        with self.assertRaisesRegex(CL.ResoundError, "sha256"):
            CL.render(cuts, self.dir / "r")

    def test_band_keeps_its_band(self):
        cl = self.base()
        cl["outputs"] = [{"name": "b", "place": [{"slice": "b", "at": 0}]}]
        cl["slices"][1]["ops"] = []
        rep = CL.render(self.cutlist(cl), self.dir / "r", write_slices=False, slice_pictures=False)
        y = T.load_mono(Path(rep["outputs"]["b"]["wav"]), SR)
        S = np.abs(np.fft.rfft(y)) ** 2
        f = np.fft.rfftfreq(len(y), 1 / SR)
        inside = S[(f > 1100) & (f < 2900)].sum()
        self.assertGreater(inside / S.sum(), 0.9)

    def test_output_never_clips(self):
        cl = self.base()
        cl["outputs"] = [{"name": "loud", "place": [{"slice": "a", "at": 0, "gain_db": 18}], "peak_db": None}]
        rep = CL.render(self.cutlist(cl), self.dir / "r", write_slices=False, slice_pictures=False)
        self.assertEqual(rep["outputs"]["loud"]["clipped"], 0)
        self.assertIsNotNone(rep["outputs"]["loud"]["scaled_down_db"])


class Break(Tmp):
    def test_break_writes_every_piece_and_a_relative_cut_list(self):
        x = np.concatenate([clicks([0.1, 0.6], 1.0) + tone(660, 1.0, 0.2, decay=0.4), noise(0.5, 0.1)])
        p = self.wav("thing.wav", x)
        info = breaker.break_sound(p, self.dir / "out", "lib/thing", ways=("time", "bands", "regions", "hpss"),
                                   analysis={"onsets": [0.1, 0.6], "envelope": []})
        self.assertEqual(info["time"]["onsets_from"], "given")
        names = set(info["pieces"])
        self.assertTrue({"hpss_harmonic", "hpss_percussive", "time_s01_hit"} <= names, names)
        self.assertEqual(sum(n.startswith("band_") for n in names), 4)
        cl = json.loads((self.dir / "out" / "cuts.json").read_text())
        self.assertFalse(any(Path(v).is_absolute() for v in cl["files"].values()))
        self.assertTrue(all(s["id"] == "lib/thing" for s in cl["slices"]))
        self.assertTrue((self.dir / "out" / "spectrogram.png").is_file())
        for piece in info["pieces"].values():
            self.assertTrue(Path(piece["wav"]).is_file())

    def test_unpitched_sound_skips_world_with_a_reason(self):
        p = self.wav("hiss.wav", noise(0.8))
        info = breaker.break_sound(p, self.dir / "out", ways=("world", "hpss"))
        self.assertIn("world", info["skipped"])


class Auto(Tmp):
    def test_match_rebuilds_a_target_from_the_nearest_source(self):
        a = self.wav("low.wav", tone(200, 2.0, 0.4))
        b = self.wav("hiss.wav", noise(2.0))
        target = self.wav("target.wav", noise(1.0, seed=9))
        cl = auto.match([(a, "lib/low"), (b, "lib/hiss")], self.dir / "m" / "cuts.json", target=target, sr=SR)
        self.assertEqual(cl["mode"], "auto-match")
        self.assertGreater(cl["auto"]["steps_by_source"].get("lib/hiss", 0), 0.8 * cl["auto"]["steps"])
        rep = CL.render(self.dir / "m" / "cuts.json", self.dir / "m", write_slices=False, slice_pictures=False)
        self.assertGreater(rep["outputs"]["match"]["flatness"], 0.2)

    def test_contour_needs_a_length_and_follows_brightness(self):
        a = self.wav("low.wav", tone(150, 2.0, 0.4))
        b = self.wav("high.wav", tone(5000, 2.0, 0.4))
        with self.assertRaisesRegex(CL.ResoundError, "length"):
            auto.match([(a, "l")], self.dir / "x.json", contour={"centroid": [200, 4000]}, sr=SR)
        cl = auto.match([(a, "l"), (b, "h")], self.dir / "c.json", contour={"centroid": [150, 5000]}, length=2.0, sr=SR)
        ids = [s["id"] for s in cl["slices"]]
        self.assertEqual(ids[0], "l")
        self.assertEqual(ids[-1], "h")

    def test_sort_orders_pieces_by_brightness(self):
        srcs = [(self.wav(f"t{hz}.wav", np.concatenate([np.zeros(2205), tone(hz, 0.6, 0.6, decay=0.15)])), f"t{hz}")
                for hz in (3000, 300, 1200)]
        cl = auto.sort(srcs, self.dir / "s.json", by="centroid", parts=("body",), sr=SR)
        vals = [o["centroid"] for o in cl["auto"]["order"]]
        self.assertEqual(vals, sorted(vals))
        self.assertEqual([o["id"] for o in cl["auto"]["order"]], ["t300", "t1200", "t3000"])

    def test_sort_refuses_an_unknown_part(self):
        src = self.wav("t.wav", tone(440, 0.6, 0.6, decay=0.15))
        with self.assertRaisesRegex(CL.ResoundError, "parts are hit, body, tail"):
            auto.sort([(src, "t")], self.dir / "s.json", parts=("60",), sr=SR)


class Kit(Tmp):
    def test_kit_measures_a_root_and_compose_plays_it(self):
        lead = self.wav("lead.wav", tone(220, 1.0, 0.5, decay=0.5))
        kick = self.wav("kick.wav", clicks([0.0], 0.3))
        kit = K.write_kit(self.dir / "kit" / "kit.json", [K.parse_slot(f"lead={lead}"), K.parse_slot(f"kick={kick}")])
        self.assertEqual(kit["slots"]["lead"]["root"], "A3")
        self.assertFalse(Path(kit["slots"]["lead"]["wav"]).is_absolute())
        rep = C.compose(self.dir / "song", C.Options(bars=4, sr=SR, kit=self.dir / "kit" / "kit.json"))
        self.assertEqual(rep["kit"], ["kick", "lead"])
        sj = json.loads((self.dir / "song" / "song.json").read_text())
        self.assertEqual(set(sj["kit"]["slots"]), {"kick", "lead"})
        self.assertTrue(rep["null_test"]["ok"])

    def test_root_given_and_changed_file_refused(self):
        bass = self.wav("bass.wav", noise(0.5))
        self.assertEqual(K.parse_slot(f"bass={bass}:A1"), ("bass", bass, "A1"))
        K.write_kit(self.dir / "kit.json", [K.parse_slot(f"bass={bass}:A1")])
        with self.assertRaisesRegex(K.ResoundError, "no clear pitch"):
            K.write_kit(self.dir / "k2.json", [("lead", bass, None)])
        T.save_wav(noise(0.5, seed=4), SR, bass)
        with self.assertRaisesRegex(C.ComposeError, "changed"):
            C.load_kit(self.dir / "kit.json", SR)

    def test_sampled_note_follows_the_pitch(self):
        slot = {"audio": tone(220, 1.0, 1.0), "root_hz": 220.0, "gain": 1.0}
        y = C.sampled_note(slot, 69 + 12, 0.5, 1.0, SR)              # A5 = 880 Hz, two octaves up
        f0, _ = T.yin(y, SR)
        self.assertAlmostEqual(float(np.median(f0[f0 > 0])), 880, delta=15)


class HyperpopOps(Tmp):
    """glide, saturate, stutter, formant and filter_sweep: each measured on a synthetic sound, then through a cut list."""

    def test_glide_slides_the_pitch_like_a_sampler(self):
        x = tone(55, 2.0, 0.6, decay=1.5)
        y = dsp.glide(x, SR, 12, 0.0, 0.1, 0.3)
        f0, _ = T.yin(y, SR, fmin=40)
        early, late = f0[2:8], f0[60:90]
        self.assertAlmostEqual(float(np.median(early[early > 0])), 55, delta=1.5)
        self.assertAlmostEqual(float(np.median(late[late > 0])), 110, delta=3)
        self.assertLess(len(y), len(x))                      # up a slide, the rest plays faster
        self.assertGreater(len(dsp.glide(x, SR, -12, 0.0)), len(x))

    def test_stutter_repeats_and_speeds_up(self):
        x = noise(1.0, seed=4)
        y = dsp.stutter(x, SR, 8, 4)
        self.assertAlmostEqual(len(y) / SR, 3 / 8 + 1 / 8, delta=0.01)
        g = x[: SR // 8]
        np.testing.assert_allclose(y[SR // 8 + 200: SR // 8 + 400], g[200:400], atol=1e-9)
        roll = dsp.stutter(x, SR, 8, 8, shrink=0.2)
        self.assertLess(len(roll), len(dsp.stutter(x, SR, 8, 8)))
        with self.assertRaises(dsp.DSPError):
            dsp.stutter(x, SR, 8, 4, shrink=0.95)

    def test_filter_sweep_moves_the_brightness(self):
        x = noise(2.0, seed=5)
        up = dsp.filter_sweep(x, SR, "lowpass", 200, 8000, q=6)
        c = dsp.frame_features(up, SR)["centroid_hz"]
        self.assertLess(c[5], 600)
        self.assertGreater(c[-10], 2500)
        down = dsp.filter_sweep(x, SR, "highpass", 4000, 100)
        c = dsp.frame_features(down, SR)["centroid_hz"]
        self.assertGreater(c[5], c[-10])

    def test_resonance_peaks_at_the_cutoff(self):
        x = noise(1.0, seed=6)
        flat = dsp.filter_sweep(x, SR, "lowpass", 1000, 1000, q=0.7, poles=2)
        res = dsp.filter_sweep(x, SR, "lowpass", 1000, 1000, q=8, poles=2)
        f = dsp.freqs(SR)
        k = int(np.argmin(np.abs(f - 1000)))
        S0, S1 = np.abs(dsp.stft(flat)).mean(axis=0), np.abs(dsp.stft(res)).mean(axis=0)
        self.assertGreater(20 * np.log10(S1[k] / S0[k]), 12)

    def test_cut_list_validates_and_renders_the_new_ops(self):
        src = self.wav("bass.wav", tone(55, 2.0, 0.6, decay=1.2))
        hit = self.wav("hit.wav", clicks([0.05], 0.5))
        sha_b, sha_h = CL.sha256_file(src), CL.sha256_file(hit)
        ops = [{"op": "glide", "to": 7, "time": 0.2}, {"op": "saturate", "mode": "fold", "drive": 9, "mix": 0.6},
               {"op": "filter_sweep", "kind": "lowpass", "from": 300, "to": 6000, "q": 5, "curve": "exp"}]
        cl = {"sr": SR, "files": {sha_b: "src/bass.wav", sha_h: "src/hit.wav"},
              "slices": [{"name": "b", "id": "bass", "sha256": sha_b, "t": [0, 2], "ops": ops},
                         {"name": "h", "id": "hit", "sha256": sha_h, "t": [0, 0.3],
                          "ops": [{"op": "stutter", "bpm": 160, "note": "1/16", "times": 6, "shrink": 0.1,
                                   "pitch_step": 1}]}],
              "outputs": [{"name": "o", "place": [{"slice": "b", "at": 0}, {"slice": "h", "at": 0.5}]}]}
        rep = CL.render(self.cutlist(cl), self.dir / "out")
        self.assertEqual(rep["outputs"]["o"]["clipped"], 0)
        lin = rep["outputs"]["o"]["lineage"]
        self.assertTrue(any(op.startswith("stutter(") for row in lin for op in row["ops"]))
        for bad, msg in (({"op": "stutter", "times": 4}, "rate"), ({"op": "stutter", "rate": 8, "bpm": 120, "times": 2}, "rate"),
                         ({"op": "glide", "to": 99}, "-48 to 48"), ({"op": "saturate", "mode": "nope"}, "mode"),
                         ({"op": "filter_sweep", "kind": "bandpass", "from": 100, "to": 200}, "kind"),
                         ({"op": "glide", "to": 3, "curve": "wiggly"}, "curve"), ({"op": "formant"}, "ratio")):
            c2 = json.loads(json.dumps(cl))
            c2["slices"][0]["ops"] = [bad]
            with self.assertRaisesRegex(CL.ResoundError, msg):
                CL.validate(c2)

    @unittest.skipUnless(HAVE_WORLD, "formant needs pyworld")
    def test_formant_op_raises_the_envelope_and_keeps_the_pitch(self):
        t = np.arange(int(1.5 * SR)) / SR
        f0 = 220 * 2 ** (0.2 * np.sin(2 * np.pi * 5 * t) / 12)
        ph = 2 * np.pi * np.cumsum(f0) / SR
        x = sum(np.sin(h * ph) / h * np.exp(-0.5 * ((h * 220 - 900) / 400) ** 2) for h in range(1, 40)) * 0.3
        from videoeditor.core.resound import world
        y = world.formant(x, SR, 1.5)
        a, _ = T.yin(x, SR)
        b, _ = T.yin(y, SR)
        ok = (a > 0) & (b > 0)
        self.assertLess(np.median(np.abs(1200 * np.log2(b[ok] / a[ok]))), 30)
        self.assertGreater(centroid(y), centroid(x) * 1.15)


class Cli(Tmp):
    def run_cli(self, *args):
        buf = io.StringIO()
        with redirect_stdout(buf):
            ns = cli.build_parser().parse_args(list(args)) if hasattr(cli, "build_parser") else None
            if ns is None:
                cli.main(list(args))
            else:
                ns.fn(ns)
        return buf.getvalue()

    def test_break_and_features(self):
        p = self.wav("t.wav", tone(500, 0.6, 0.4, decay=0.3))
        out = self.run_cli("resound", "features", str(p))
        self.assertIn("centroid_hz", out)
        out = self.run_cli("resound", "break", str(p), "-o", str(self.dir / "b"), "--ways", "time,bands")
        self.assertIn("ve resound break", out)
        self.assertTrue((self.dir / "b" / "cuts.json").is_file())

    def test_errors_exit_with_the_reason(self):
        bad = self.cutlist({"kind": "nope"})
        with self.assertRaises(SystemExit) as cm:
            self.run_cli("resound", "render", str(bad))
        self.assertIn("ve resound render", str(cm.exception.code))


if __name__ == "__main__":
    unittest.main()
