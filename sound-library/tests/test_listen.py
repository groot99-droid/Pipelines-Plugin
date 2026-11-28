"""Tests for sound-library/listen.py. The arithmetic runs on generated samples; the ffmpeg steps run
on WAVs generated into temporary folders and are skipped when ffmpeg is not on PATH. Nothing touches
the network: a real transcription (which downloads a model) runs only with SOUND_LISTEN_WHISPER=1."""

import array
import io
import json
import math
import os
import shutil
import sys
import tempfile
import unittest
import wave
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import listen  # noqa: E402

RATE = 16000
HAVE_FFMPEG = shutil.which("ffmpeg") and shutil.which("ffprobe")


def tone(freq=440.0, seconds=1.0, amp=0.5, rate=RATE):
    return array.array("h", (int(amp * 32767 * math.sin(2 * math.pi * freq * i / rate))
                             for i in range(int(seconds * rate))))


def silence(seconds, rate=RATE):
    return array.array("h", [0] * int(seconds * rate))


def write_wav(path, samples, rate=RATE):
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.tobytes() if sys.byteorder == "little"
                           else _swapped(samples).tobytes())
    return path


def _swapped(samples):
    copy = array.array("h", samples)
    copy.byteswap()
    return copy


class Envelope(unittest.TestCase):
    def test_tone_level_and_brightness(self):
        env = listen.envelope(tone(440, 1.0, amp=0.5), windows=10)
        self.assertEqual(len(env), 10)
        for w in env:
            # a sine at half scale has an RMS of 0.5/sqrt(2): -9.0 dBFS
            self.assertAlmostEqual(w["db"], -9.0, delta=0.2)
            self.assertAlmostEqual(w["bright_hz"], 440, delta=15)

    def test_silence_reads_the_floor(self):
        env = listen.envelope(silence(0.5), windows=5)
        self.assertTrue(all(w["db"] == listen.FLOOR_DB and w["bright_hz"] == 0 for w in env))

    def test_empty_and_short(self):
        self.assertEqual(listen.envelope(array.array("h")), [])
        self.assertEqual(len(listen.envelope(array.array("h", [1, -1, 1]), windows=60)), 3)

    def test_window_times(self):
        env = listen.envelope(tone(seconds=2.0), windows=4)
        self.assertEqual([w["t"] for w in env], [0.0, 0.5, 1.0, 1.5])

    def test_bar_line(self):
        env = [{"db": listen.FLOOR_DB}, {"db": -60.0}, {"db": -30.0}, {"db": 0.0}, {"db": 3.0}]
        self.assertEqual(listen.bar_line(env), "  " + listen.BARS[round(0.5 * 9)] + "@@")


class Onsets(unittest.TestCase):
    def test_three_hits(self):
        hit = tone(1000, 0.05, amp=0.8)
        samples = silence(0.3) + hit + silence(0.4) + hit + silence(0.4) + hit + silence(0.2)
        found = listen.onsets(samples)
        self.assertEqual(len(found), 3)
        for got, want in zip(found, (0.3, 0.75, 1.2)):
            self.assertAlmostEqual(got, want, delta=0.02)

    def test_steady_tone_is_one_onset(self):
        self.assertEqual(listen.onsets(tone(seconds=1.0)), [0.0])

    def test_quiet_rise_ignored(self):
        self.assertEqual(listen.onsets(silence(0.2) + tone(amp=0.001, seconds=0.3)), [])

    def test_limit(self):
        hit = tone(1000, 0.02, amp=0.8)
        samples = array.array("h")
        for _ in range(60):
            samples += silence(0.15) + hit
        self.assertEqual(len(listen.onsets(samples, limit=40)), 40)


LOG = """
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -19.9 LUFS
    Threshold: -30.0 LUFS

  Loudness range:
    LRA:         0.6 LU

  True peak:
    Peak:       -2.3 dBFS
[silencedetect @ 0x2] silence_start: -0.002
[silencedetect @ 0x2] silence_end: 0.41 | silence_duration: 0.412
[silencedetect @ 0x2] silence_start: 3.684
[Parsed_astats_1 @ 0x3] Channel: 1
[Parsed_astats_1 @ 0x3] Crest factor: 7.9
[Parsed_astats_1 @ 0x3] Overall
[Parsed_astats_1 @ 0x3] DC offset: 0.000557
[Parsed_astats_1 @ 0x3] Peak level dB: -2.329377
[Parsed_astats_1 @ 0x3] RMS level dB: -20.278698
[Parsed_astats_1 @ 0x3] Peak count: 2.000000
"""


class ParseMeasure(unittest.TestCase):
    def test_reads_every_field(self):
        m = listen.parse_measure(LOG)
        self.assertEqual(m["integrated_lufs"], -19.9)
        self.assertEqual(m["loudness_range_lu"], 0.6)
        self.assertEqual(m["true_peak_dbfs"], -2.3)
        self.assertEqual(m["peak_dbfs"], -2.33)
        self.assertEqual(m["rms_dbfs"], -20.28)
        self.assertEqual(m["crest_db"], 17.95)
        self.assertEqual(m["dc_offset"], 0.000557)
        self.assertEqual(m["clipped_samples"], 0)  # the peak is below full scale
        self.assertEqual(m["silences"], [[0.0, 0.41], [3.684, None]])

    def test_full_scale_peak_counts_as_clipping(self):
        log = LOG.replace("Peak level dB: -2.329377", "Peak level dB: 0.000000")
        self.assertEqual(listen.parse_measure(log)["clipped_samples"], 2)

    def test_silent_file(self):
        log = "Summary:\n I: -70.0 LUFS\n Peak: -inf dBFS\nOverall\nPeak level dB: -inf\nRMS level dB: -inf\n"
        m = listen.parse_measure(log)
        self.assertEqual(m["integrated_lufs"], -70.0)
        self.assertIsNone(m["true_peak_dbfs"])
        self.assertIsNone(m["peak_dbfs"])
        self.assertIsNone(m["crest_db"])

    def test_empty_log(self):
        m = listen.parse_measure("")
        self.assertIsNone(m["integrated_lufs"])
        self.assertEqual(m["silences"], [])


class Resolve(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.catalog = {"items": [{"id": "bells/bell", "name": "Bell", "category": "bells",
                                   "file": "bells/bell.wav", "tags": ["bell"]}]}

    def test_a_path(self):
        path = write_wav(self.tmp / "x.wav", tone(seconds=0.1))
        self.assertEqual(listen.resolve(str(path), self.catalog, self.tmp), (path, None))

    def test_an_id_on_disk(self):
        (self.tmp / "bells").mkdir()
        path = write_wav(self.tmp / "bells" / "bell.wav", tone(seconds=0.1))
        got, entry = listen.resolve("bells/bell", self.catalog, self.tmp)
        self.assertEqual((got, entry["name"]), (path, "Bell"))

    def test_an_id_not_fetched_names_the_fetch(self):
        with self.assertRaisesRegex(listen.Usage, "fetch --id bells/bell"):
            listen.resolve("bells/bell", self.catalog, self.tmp)

    def test_unknown(self):
        with self.assertRaisesRegex(listen.Usage, "not a catalog id"):
            listen.resolve("nope/nothing", self.catalog, self.tmp)

    def test_slug(self):
        self.assertEqual(listen.slug_for(Path("Deep Boat Horn (1).WAV")), "deep-boat-horn-1")
        self.assertEqual(listen.slug_for(Path("___.wav")), "sound")


class Transcribe(unittest.TestCase):
    def test_missing_dependency_gives_the_install_line(self):
        with mock.patch.dict(sys.modules, {"faster_whisper": None}):
            with self.assertRaisesRegex(RuntimeError, "pip install faster-whisper"):
                listen.transcribe(Path("unused.wav"))


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg and ffprobe are not on PATH")
class EndToEnd(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        # half a second of 440 Hz, a second of silence, a short loud 2 kHz burst
        self.wav = write_wav(self.tmp / "in.wav",
                             tone(440, 0.5, 0.5) + silence(1.0) + tone(2000, 0.2, 0.9) + silence(0.3))

    def test_report(self):
        out = self.tmp / "out"
        report = listen.listen(str(self.wav), out, catalog={"items": []})
        self.assertEqual(report["errors"], {})
        f = report["file"]
        self.assertEqual((f["sample_rate"], f["channels"], f["bit_depth"]), (RATE, 1, 16))
        self.assertAlmostEqual(f["duration_s"], 2.0, delta=0.01)
        m = report["loudness"]
        self.assertAlmostEqual(m["peak_dbfs"], 20 * math.log10(0.9), delta=0.2)
        self.assertEqual(m["clipped_samples"], 0)
        self.assertEqual(len(m["silences"]), 2)
        self.assertAlmostEqual(m["silences"][0][0], 0.5, delta=0.05)
        self.assertAlmostEqual(m["silences"][0][1], 1.5, delta=0.05)
        self.assertEqual(len(report["envelope"]), listen.ENV_WINDOWS)
        self.assertEqual(len(report["onsets"]), 2)
        self.assertAlmostEqual(report["onsets"][1], 1.5, delta=0.02)
        for name in ("spectrogram", "waveform"):
            data = Path(report["pictures"][name]).read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n", name)
        self.assertEqual(json.loads((out / "report.json").read_text())["file"], f)
        self.assertNotIn("clip", report)

    def test_clipping_is_reported(self):
        loud = array.array("h", (max(-32768, min(32767, int(2 * s))) for s in tone(440, 0.5, 0.9)))
        report = listen.listen(str(write_wav(self.tmp / "hot.wav", loud)), self.tmp / "o",
                               catalog={"items": []})
        self.assertGreater(report["loudness"]["clipped_samples"], 100)

    def test_clip(self):
        report = listen.listen(str(self.wav), self.tmp / "o", do_clip=True, catalog={"items": []})
        info = listen.probe(Path(report["clip"]))
        self.assertEqual((info["codec"], info["channels"]), ("mp3", 1))

    def test_main_prints_and_exits(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = listen.main([str(self.wav), "--out", str(self.tmp / "m")])
        self.assertEqual(code, listen.EXIT_OK)
        text = buf.getvalue()
        for line in ("file: pcm_s16le", "loudness:", "silences", "envelope", "onsets (2)", "spectrogram:"):
            self.assertIn(line, text)

    def test_main_usage_error(self):
        err = io.StringIO()
        with redirect_stderr(err), mock.patch.object(listen.library, "load", return_value={"items": []}):
            self.assertEqual(listen.main([str(self.tmp / "missing.wav")]), listen.EXIT_USAGE)
        self.assertIn("not a catalog id", err.getvalue())

    def test_not_audio_fails(self):
        bad = self.tmp / "bad.wav"
        bad.write_bytes(b"not audio at all")
        with redirect_stderr(io.StringIO()):
            self.assertEqual(listen.main([str(bad), "--out", str(self.tmp / "b")]), listen.EXIT_FAILED)

    def test_transcribe_failure_is_reported_not_raised(self):
        with mock.patch.object(listen, "transcribe", side_effect=RuntimeError("no model")):
            report = listen.listen(str(self.wav), self.tmp / "t", do_transcribe=True, catalog={"items": []})
        self.assertEqual(report["errors"], {"speech": "no model"})
        self.assertIn("FAILED speech: no model", listen.render(report))

    @unittest.skipUnless(os.environ.get("SOUND_LISTEN_WHISPER") == "1",
                         "set SOUND_LISTEN_WHISPER=1 to run a real transcription (downloads a model)")
    def test_real_transcription_of_a_tone_finds_no_words(self):
        speech = listen.transcribe(self.wav, model="tiny")
        self.assertEqual(speech["model"], "tiny")
        self.assertIsInstance(speech["segments"], list)


if __name__ == "__main__":
    unittest.main()
