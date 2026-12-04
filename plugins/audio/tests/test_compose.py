"""`au compose`: chords and keys, the arrangement, the MIDI file, the synthesiser, the render and its checks, the
song.json round trip and the CLI. Renders are short and at 22.05 kHz, in temporary folders."""
import _paths  # noqa: F401  (puts src/ on sys.path)

import io
import json
import shutil
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

import numpy as np

from audiotools import cli
from audiotools.core import compose as C
from audiotools.core import tune as T

HAVE_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
SR = 22050


def read_midi(data: bytes) -> dict:
    """A minimal reader: the header and, per track, its name, program and note-on count."""
    assert data[:4] == b"MThd"
    fmt, ntrk, tpq = (int.from_bytes(data[i:i + 2], "big") for i in (8, 10, 12))
    pos, tracks = 14, []
    while pos < len(data):
        assert data[pos:pos + 4] == b"MTrk"
        ln = int.from_bytes(data[pos + 4:pos + 8], "big")
        body, i, run = data[pos + 8:pos + 8 + ln], 0, None
        tr = {"name": None, "program": None, "on": 0, "off": 0, "channels": set(), "end": False, "tempo": None}
        while i < len(body):
            while body[i] & 0x80:                                   # delta time (VLQ)
                i += 1
            i += 1
            st = body[i]
            if st == 0xFF:
                typ, n = body[i + 1], body[i + 2]
                val = body[i + 3:i + 3 + n]
                if typ == 0x03:
                    tr["name"] = val.decode()
                elif typ == 0x51:
                    tr["tempo"] = int.from_bytes(val, "big")
                elif typ == 0x2F:
                    tr["end"] = True
                i += 3 + n
            elif st & 0xF0 == 0xC0:
                tr["program"] = body[i + 1]
                i += 2
            elif st & 0xF0 in (0x80, 0x90):
                tr["channels"].add(st & 0x0F)
                tr["on" if st & 0xF0 == 0x90 else "off"] += 1
                i += 3
            else:
                raise AssertionError(f"unexpected status byte {st:#x}")
        tracks.append(tr)
        pos += 8 + ln
    assert len(tracks) == ntrk
    return {"format": fmt, "tpq": tpq, "tracks": tracks}


class TestKeysAndChords(unittest.TestCase):
    def test_key(self):
        k = C.parse_compose_key("A minor")
        self.assertEqual((k.tonic, k.mode, k.pcs), (9, "minor", (0, 2, 4, 5, 7, 9, 11)))
        self.assertEqual(C.parse_compose_key("Em").name, "E minor")
        self.assertEqual(C.parse_compose_key("Bb aeolian").mode, "minor")
        for bad in ("C D E", "chromatic", "H minor", ""):
            with self.assertRaises(C.ComposeError):
                C.parse_compose_key(bad)

    def test_chord_symbols(self):
        k = C.parse_compose_key("C major")
        self.assertEqual(C.parse_chord("Am", k), (9, (9, 0, 4)))
        self.assertEqual(C.parse_chord("G7", k), (7, (7, 11, 2, 5)))
        self.assertEqual(C.parse_chord("Bbmaj7", k), (10, (10, 2, 5, 9)))
        self.assertEqual(C.parse_chord("F#dim", k)[1], (6, 9, 0))
        with self.assertRaises(C.ComposeError):
            C.parse_chord("Hx", k)

    def test_numerals(self):
        c = C.parse_compose_key("C major")
        self.assertEqual(C.parse_chord("vi", c), (9, (9, 0, 4)))
        self.assertEqual(C.parse_chord("V7", c), (7, (7, 11, 2, 5)))
        self.assertEqual(C.parse_chord("bVII", c), (10, (10, 2, 5)))
        self.assertEqual(C.parse_chord("vii°", c)[1], (11, 2, 5))
        a = C.parse_compose_key("A minor")
        self.assertEqual([C.parse_chord(s, a)[0] for s in "i VI III VII".split()], [9, 5, 0, 7])
        with self.assertRaises(C.ComposeError):
            C.parse_chord("I", C.parse_compose_key("A minor-pentatonic"))

    def test_notes(self):
        self.assertEqual(C.note_to_midi("A4"), 69)
        self.assertEqual(C.note_to_midi("C#3"), 49)
        self.assertEqual(C.note_to_midi("Bb2"), 46)
        self.assertEqual(C.note_to_midi(60), 60)
        self.assertEqual(C.midi_name(61), "C#4")
        with self.assertRaises(C.ComposeError):
            C.note_to_midi("X9")


class TestArrangement(unittest.TestCase):
    def song(self, **kw):
        return C.build_song(C.Options(**kw))

    def test_default_sections_and_ending(self):
        s = self.song()
        self.assertEqual([x["name"] for x in s.sections], ["intro", "main", "outro", "end"])
        self.assertEqual(sum(x["bars"] for x in s.sections), 17)
        key, bars, notes, kept = C.arrange(s)
        self.assertEqual(bars[-1].symbol, "Am")                    # it ends on the tonic
        self.assertEqual(kept, [])
        short = self.song(bars=4)
        self.assertEqual([x["name"] for x in short.sections], ["main", "end"])
        amb = self.song(style="ambient")
        self.assertNotIn("drums", amb.sections[1]["parts"])

    def test_parts_stay_in_range_and_key(self):
        for style in C.STYLES:
            for seed in (1, 2, 3):
                s = self.song(style=style, seed=seed, key="E minor")
                key, bars, notes, _ = C.arrange(s)
                for part in ("lead", "chords"):
                    lo, hi = C.RANGE[part]
                    for n in notes[part]:
                        self.assertTrue(lo <= n.pitch <= hi, (style, part, n))
                self.assertTrue(all(n.pitch % 12 in key.pcs for n in notes["lead"]), style)
                self.assertTrue(notes["lead"], style)
                ends = max(n.start + n.dur for p in notes.values() for n in p)
                self.assertLessEqual(ends, len(bars) * 4 + 1e-6)

    def test_lead_ends_phrases_on_the_tonic(self):
        key, bars, notes, _ = C.arrange(self.song(key="G major", seed=5))
        main = [b for b in bars if b.section == "main"]
        for b in (main[3], main[7]):
            in_bar = [n for n in notes["lead"] if b.index * 4 <= n.start < b.index * 4 + 4]
            self.assertEqual(in_bar[-1].pitch % 12, key.tonic)

    def test_deterministic_and_seeded(self):
        a = C.arrange(self.song(seed=4))[2]
        b = C.arrange(self.song(seed=4))[2]
        c = C.arrange(self.song(seed=5))[2]
        self.assertEqual([n.row("lead") for n in a["lead"]], [n.row("lead") for n in b["lead"]])
        self.assertNotEqual([n.row("lead") for n in a["lead"]], [n.row("lead") for n in c["lead"]])

    def test_voice_leading(self):
        key, bars, notes, _ = C.arrange(self.song(progression="C G Am F", key="C major", bars=4))
        firsts = []
        for b in bars[:4]:
            firsts.append(sorted(n.pitch for n in notes["chords"] if n.start == b.index * 4))
        for v1, v2 in zip(firsts, firsts[1:]):
            self.assertLessEqual(sum(min(abs(a - p) for p in v1) for a in v2), 6)   # small moves, no leaps

    def test_swing_moves_off_sixteenths(self):
        self.assertEqual(C._step_beat(1, 0.5), 0.25)
        self.assertAlmostEqual(C._step_beat(1, 0.6), 0.3)
        self.assertEqual(C._step_beat(2, 0.6), 0.5)

    def test_validation(self):
        for kw in ({"style": "jazz"}, {"swing": 0.9}, {"tempo": 5}, {"parts": "drums,flute"}, {"ref": 300.0},
                   {"progression": "C Q"}, {"bars": 0}):
            with self.assertRaises(C.ComposeError, msg=kw):
                C.arrange(self.song(**kw))


class TestMidi(unittest.TestCase):
    def test_file_reads_back(self):
        s = C.build_song(C.Options(bars=4, tempo=120))
        key, bars, notes, _ = C.arrange(s)
        parts = [p for p in C.PARTS if notes[p]]
        m = read_midi(C.midi_file(s, notes, parts))
        self.assertEqual((m["format"], m["tpq"]), (1, C.TPQ))
        self.assertEqual(m["tracks"][0]["tempo"], 500000)
        self.assertEqual([t["name"] for t in m["tracks"][1:]], parts)
        for t, p in zip(m["tracks"][1:], parts):
            self.assertEqual(t["on"], len(notes[p]))
            self.assertEqual(t["on"], t["off"])
            self.assertTrue(t["end"])
        drums = m["tracks"][1 + parts.index("drums")]
        self.assertEqual(drums["channels"], {9})
        self.assertIsNone(drums["program"])
        self.assertEqual(m["tracks"][1 + parts.index("bass")]["program"], C.GM_PROGRAM["bass"])

    def test_vlq(self):
        self.assertEqual(C._vlq(0), b"\x00")
        self.assertEqual(C._vlq(127), b"\x7f")
        self.assertEqual(C._vlq(128), b"\x81\x00")
        self.assertEqual(C._vlq(0x3FFF), b"\xff\x7f")


class TestSynth(unittest.TestCase):
    def test_tables_are_band_limited(self):
        t = C._table(5000.0, SR, C._saw(40))
        spec = np.abs(np.fft.rfft(t))
        self.assertLessEqual(int(np.max(np.nonzero(spec > 1e-6 * spec.max())[0])), int(0.45 * SR / 5000))

    def test_note_pitch(self):
        for inst in ("bass", "keys", "pad", "lead", "power"):
            y = C.render_note(inst, 57, 0.5, 1.0, SR)              # A3 = 220 Hz
            self.assertTrue(np.all(np.isfinite(y)) and np.max(np.abs(y)) <= 1.2, inst)
            self.assertLess(abs(y[-1]), 1e-3, inst)                # the release ends at silence
            if inst in ("power",):
                continue
            spec = np.abs(np.fft.rfft(y[: SR // 2] * np.hanning(SR // 2)))
            f = np.fft.rfftfreq(SR // 2, 1 / SR)
            self.assertAlmostEqual(f[np.argmax(spec[: len(f) // 8])], 220, delta=4, msg=inst)

    def test_piano_and_violin(self):
        for inst in ("piano", "violin"):
            y = C.render_note(inst, 57, 0.8, 0.8, SR)              # A3 = 220 Hz
            self.assertTrue(np.all(np.isfinite(y)) and np.max(np.abs(y)) <= 1.0, inst)
            self.assertLess(abs(y[-1]), 1e-3, inst)                # the damper / bow release ends at silence
            # the pitch heard, not the tallest partial: a violin's body lifts the second harmonic above the first
            f0, _ = T.yin(y[int(0.3 * SR): int(0.8 * SR)], SR)
            cents = 1200 * np.log2(np.median(f0[f0 > 0]) / 220.0)
            self.assertLess(abs(cents), 10, inst)                  # the piano's stretched partials read a few cents sharp
        soft, hard = (C.render_note("piano", 69, 0.5, v, SR) for v in (0.2, 1.0))
        self.assertGreater(np.max(np.abs(hard)), np.max(np.abs(soft)))
        def centroid(y):
            sp = np.abs(np.fft.rfft(y[: SR // 4]))
            return float(np.sum(sp * np.arange(sp.size)) / np.sum(sp))
        self.assertGreater(centroid(hard), centroid(soft))         # a harder strike is brighter
        self.assertIn("piano", C.GM_PROGRAM)
        self.assertIn("violin", C.GM_PROGRAM)

    def test_cello_and_sax(self):
        for inst in ("cello", "sax"):
            y = C.render_note(inst, 57, 0.8, 0.8, SR)              # A3 = 220 Hz
            self.assertTrue(np.all(np.isfinite(y)) and np.max(np.abs(y)) <= 1.0, inst)
            self.assertLess(abs(y[-1]), 1e-3, inst)                # the bow lift / breath release ends at silence
            f0, _ = T.yin(y[int(0.3 * SR): int(0.7 * SR)], SR)
            cents = 1200 * np.log2(np.median(f0[f0 > 0]) / 220.0)
            self.assertLess(abs(cents), 15, inst)                  # vibrato and three detuned players widen it
            self.assertIn(inst, C.GM_PROGRAM)
        # a spiccato stroke is over well before a bowed note of the same pitch
        def tail(y):
            e = np.abs(y) / np.max(np.abs(y))
            return int(np.nonzero(e > 0.05)[0][-1])
        self.assertLess(tail(C.render_note("cello", 50, 0.2, 0.8, SR)), tail(C.render_note("cello", 50, 1.0, 0.8, SR)))
        # the sax: louder is brighter, and a line holds its notes in order
        def centroid(y):
            sp = np.abs(np.fft.rfft(y[int(0.2 * SR): int(0.6 * SR)]))
            return float(np.sum(sp * np.arange(sp.size)) / np.sum(sp))
        soft, hard = (C.render_note("sax", 57, 0.8, v, SR) for v in (0.25, 1.0))
        self.assertGreater(centroid(hard), centroid(soft))
        line = C.render_sax_line([(57, 0.0, 0.5, 0.8), (60, 0.5, 0.5, 0.8)], SR)
        f1, _ = T.yin(line[int(0.25 * SR): int(0.45 * SR)], SR)
        f2, _ = T.yin(line[int(0.75 * SR): int(0.95 * SR)], SR)
        self.assertLess(np.median(f1[f1 > 0]), np.median(f2[f2 > 0]))
        self.assertEqual(C.render_sax_line([], SR).size, 0)

    def test_ref_shifts_pitch(self):
        y = C.render_note("bass", 69, 0.5, 1.0, SR, ref=432.0)
        spec = np.abs(np.fft.rfft(y[: SR // 2] * np.hanning(SR // 2)))
        self.assertAlmostEqual(np.fft.rfftfreq(SR // 2, 1 / SR)[np.argmax(spec)], 432, delta=4)

    def test_kit_and_pan(self):
        kit = C.drum_kit(SR)
        self.assertEqual(set(kit), set(C.DRUM_NOTES.values()))
        x = np.ones(10)
        np.testing.assert_allclose(C._pan(x, 0.0)[:, 0], C._pan(x, 0.0)[:, 1])
        hard = C._pan(x, -1.0)
        self.assertAlmostEqual(float(hard[0, 1]), 0.0, places=9)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg and ffprobe are needed")
class TestRender(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.rep = C.compose(cls.tmp / "a", C.Options(bars=4, seed=2, key="E minor", tempo=120, sr=SR))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_files(self):
        f = self.rep["files"]
        self.assertEqual(set(f["stems"]), set(C.PARTS))
        for p in [*f["stems"].values(), *f["midi"].values(), f["mix"], f["song_mid"], f["song_json"], f["scope"]]:
            self.assertTrue(Path(p).is_file(), p)
        self.assertTrue(self.rep["stem_lengths_equal"])

    def test_checks_pass(self):
        r = self.rep
        self.assertEqual(r["warnings"], [])
        self.assertTrue(r["null_test"]["ok"])
        self.assertLess(r["null_test"]["residual_db"], -70)
        self.assertAlmostEqual(r["mix"]["peak_db"], -1.0, delta=0.15)
        self.assertEqual(r["mix"]["clipped"], 0)
        self.assertGreater(r["mix"]["correlation"], 0.5)
        self.assertIsNotNone(r["mix"]["lufs"])
        kc = r["key_check"]
        self.assertTrue(kc["checked"])
        self.assertGreaterEqual(kc["in_key_share"], 0.97)
        self.assertLess(kc["lead_cents_off_key"], 10)

    def test_text_report(self):
        txt = C.render_report(self.rep)
        self.assertIn("null test", txt)
        self.assertIn("E minor", txt)

    def test_rerender_from_song_json_is_identical(self):
        rep = C.compose(self.tmp / "b", C.Options(spec=Path(self.rep["files"]["song_json"]), sr=SR))
        self.assertEqual(rep["kept_by_hand"], [])
        self.assertEqual(Path(rep["files"]["mix"]).read_bytes(), Path(self.rep["files"]["mix"]).read_bytes())

    def test_hand_edit_is_kept_and_the_rest_follows_the_flags(self):
        d = json.loads(Path(self.rep["files"]["song_json"]).read_text())
        d["parts"]["lead"]["notes"] = [[0, "E5", 2, 0.8], [2, "G5", 2, 0.8]]
        spec = self.tmp / "edited.json"
        spec.write_text(json.dumps(d))
        rep = C.compose(self.tmp / "c", C.Options(spec=spec, seed=9, sr=SR))
        self.assertEqual(rep["kept_by_hand"], ["lead"])
        out = json.loads(Path(rep["files"]["song_json"]).read_text())
        self.assertEqual(out["parts"]["lead"]["notes"], [[0, "E5", 2, 0.8], [2, "G5", 2, 0.8]])
        self.assertFalse(out["parts"]["lead"]["auto"])
        self.assertNotEqual(out["parts"]["bass"]["notes"], d["parts"]["bass"]["notes"])   # seed 9 applies

    def test_bad_hand_note(self):
        d = json.loads(Path(self.rep["files"]["song_json"]).read_text())
        d["parts"]["bass"]["notes"] = [[0, "E2", 1]]
        spec = self.tmp / "bad.json"
        spec.write_text(json.dumps(d))
        with self.assertRaises(C.ComposeError):
            C.compose(self.tmp / "d", C.Options(spec=spec, sr=SR))

    def test_out_of_key_lead_is_flagged(self):
        d = json.loads(Path(self.rep["files"]["song_json"]).read_text())
        d["parts"]["lead"]["notes"] = [[i * 0.5, n, 0.45, 0.8] for i, n in enumerate(["F5", "G#5", "A#5", "C#5"] * 4)]
        spec = self.tmp / "ook.json"
        spec.write_text(json.dumps(d))
        rep = C.compose(self.tmp / "e", C.Options(spec=spec, sr=SR))
        self.assertTrue(any("of the lead sounds on" in w for w in rep["warnings"]), rep["warnings"])

    def test_cli(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            cli.main(["compose", "-o", str(self.tmp / "cli"), "--bars", "2", "--style", "lofi", "--key", "D dorian",
                      "--parts", "bass,lead", "--sr", str(SR), "--json"])
        rep = json.loads(buf.getvalue())
        self.assertEqual(set(rep["stems"]), {"bass", "lead"})
        self.assertEqual(rep["key"], "D dorian")
        with self.assertRaises(SystemExit) as cm:
            cli.main(["compose", "-o", str(self.tmp / "x"), "--key", "C D E"])
        self.assertIn("au compose:", str(cm.exception.code))


class TestHyperpop(unittest.TestCase):
    """The hyperpop style: tempo, sections that stop dead, hat rolls, the sliding distorted 808, supersaw
    chords, the kick sidechain, and a beat built only from a kit."""

    def song(self, **kw):
        kw.setdefault("style", "hyperpop")
        kw.setdefault("bars", 16)
        return C.build_song(C.Options(**kw))

    def test_defaults_and_sections(self):
        s = self.song()
        self.assertEqual(s.tempo, 160)
        self.assertEqual([x["name"] for x in s.sections], ["intro", "drop", "half", "drop2", "end"])
        self.assertNotIn("drums", s.sections[0]["parts"])

    def test_stops_before_each_section_and_hat_rolls(self):
        s = self.song(seed=4)
        key, bars, notes, _ = C.arrange(s)
        starts = [b.index * 4.0 for b in bars if b.first_of_section and b.index > 0]
        for part, ns in notes.items():
            for n in ns:
                for a in starts:
                    self.assertFalse(a - 1.0 <= n.start < a, f"{part} note at {n.start} sounds in the stop before {a}")
                    self.assertFalse(n.start < a - 1.0 < n.start + n.dur - 1e-6, f"{part} rings into the stop")
        hats = sorted(n.start for n in notes["drums"] if n.pitch == C.DRUM_NOTES["hat"])
        gaps = {round(b - a, 4) for a, b in zip(hats, hats[1:])}
        self.assertTrue(gaps & {0.125, round(1 / 6, 4)}, "no 32nd or triplet roll found")

    def test_808_slides_from_the_last_note(self):
        # A slow slide, so YIN's 50 ms windows can follow it: from A1 (55 Hz) up to A2 (110 Hz).
        y = C.render_note("808", 45, 1.2, 1.0, SR, glide_from=33, glide_s=0.6)
        from audiotools.core import tune as T
        f0, _ = T.yin(y, SR, fmin=40)
        early = f0[1:3][f0[1:3] > 0]
        late = f0[80:100][f0[80:100] > 0]
        self.assertLess(float(np.median(early)), 75)
        self.assertAlmostEqual(float(np.median(late)), 110, delta=4)
        plain = C.render_note("808", 45, 0.6, 1.0, SR)
        self.assertGreater(np.mean(np.abs(plain) > 0.9 * np.max(np.abs(plain))), 0.05)   # driven: a squared-off wave

    def test_supersaw_is_wide(self):
        y = C.render_supersaw(57, 0.5, 1.0, SR)
        self.assertEqual(y.shape[1], 2)
        l, r = y[:, 0], y[:, 1]
        self.assertLess(float(np.corrcoef(l, r)[0, 1]), 0.9)

    def test_render_ducks_chords_and_bass_under_the_kick(self):
        with tempfile.TemporaryDirectory() as td:
            rep = C.compose(Path(td) / "hp", C.Options(style="hyperpop", bars=8, seed=2, sr=SR))
            self.assertEqual(set(rep["sidechain"]), {"chords", "bass"})
            self.assertGreater(rep["sidechain"]["chords"]["max_db"], 3)
            self.assertTrue(rep["null_test"]["ok"])
            self.assertFalse([w for w in rep["warnings"] if "clipped" in w])
            slow = C.compose(Path(td) / "slow", C.Options(style="hyperpop", bars=8, seed=2, sr=SR, tempo=120))
            self.assertTrue(any("150-170" in w for w in slow["warnings"]))

    def test_kit_only_refuses_a_missing_slot_and_keeps_lineage(self):
        from audiotools.core import tune as T
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            t = np.arange(int(0.4 * SR)) / SR
            sounds = {"kick": np.sin(2 * np.pi * 50 * t) * np.exp(-t / 0.1),
                      "snare": np.random.default_rng(1).standard_normal(t.size) * np.exp(-t / 0.05) * 0.3,
                      "hat": np.random.default_rng(2).standard_normal(t.size) * np.exp(-t / 0.02) * 0.2,
                      "bass": np.sin(2 * np.pi * 55 * np.arange(SR) / SR) * 0.5}
            slots = {}
            for k, x in sounds.items():
                T.save_wav(x, SR, d / f"{k}.wav")
                slots[k] = {"wav": f"{k}.wav", **({"root": "A1"} if k == "bass" else {})}
            (d / "bass.json").write_text(json.dumps({"sources": [{"id": "src/one", "sha256": "a" * 64}]}))
            (d / "kit.json").write_text(json.dumps({"version": 1, "slots": slots}))
            with self.assertRaisesRegex(C.ComposeError, "kit-only.*chords"):
                C.compose(d / "o1", C.Options(style="hyperpop", bars=8, sr=SR, kit=d / "kit.json", kit_only=True))
            rep = C.compose(d / "o2", C.Options(style="hyperpop", bars=8, sr=SR, kit=d / "kit.json", kit_only=True,
                                                parts="drums,bass"))
            self.assertTrue(rep["kit_only"])
            self.assertEqual(rep["kit_sources"]["bass"], [{"id": "src/one", "sha256": "a" * 64}])
            sj = json.loads(Path(rep["files"]["song_json"]).read_text())
            self.assertTrue(sj["kit"]["only"])


if __name__ == "__main__":
    unittest.main()
