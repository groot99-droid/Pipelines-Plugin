"""Tests for sound-library/resound.py, the catalog side of `ve resound`: ids and sha256 are checked against a
catalog before anything is cut, a guided cut list starts from the catalog, a render runs listen.py on every
output, and nothing is written beside the originals. Everything runs on a catalog and WAVs generated into a
temporary folder; the steps that need ffmpeg (listen.py) are skipped without it. Needs numpy."""

import hashlib
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
try:
    import numpy as np  # noqa: F401
    import resound  # noqa: E402
    HAVE_NUMPY = True
except ImportError:
    HAVE_NUMPY = False

HAVE_FFMPEG = shutil.which("ffmpeg") and shutil.which("ffprobe")
SR = 22050


@unittest.skipUnless(HAVE_NUMPY, "resound.py needs numpy")
class Resound(unittest.TestCase):
    def setUp(self):
        from videoeditor.core import tune as T

        self._td = tempfile.TemporaryDirectory()
        root = Path(self._td.name)
        self.files, self.out = root / "files", root / "rebuilt"
        t = np.arange(int(0.8 * SR)) / SR
        sounds = {"test/tone": 0.5 * np.sin(2 * np.pi * 330 * t) * np.exp(-t / 0.3),
                  "test/hiss": 0.2 * np.random.default_rng(1).standard_normal(t.size).clip(-3, 3) / 3}
        items = []
        for sid, x in sounds.items():
            path = self.files / f"{sid}.wav"
            T.save_wav(x, SR, path)
            items.append({"id": sid, "name": sid, "file": f"{sid}.wav", "duration_s": 0.8,
                          "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
        self.catalog = {"version": 1, "items": items}
        self.before = {p: p.read_bytes() for p in self.files.rglob("*") if p.is_file()}

    def tearDown(self):
        # Originals are never written, renamed or added to.
        after = {p: p.read_bytes() for p in self.files.rglob("*") if p.is_file()}
        self.assertEqual(after, self.before)
        self._td.cleanup()

    def test_source_checks_the_catalog(self):
        path, entry = resound.source("test/tone", self.catalog, self.files)
        self.assertEqual(entry["id"], "test/tone")
        with self.assertRaisesRegex(resound.Usage, "not a catalog id"):
            resound.source("test/nope", self.catalog, self.files)
        self.catalog["items"][0]["sha256"] = "0" * 64
        with self.assertRaisesRegex(resound.Usage, "sha256"):
            resound.source("test/tone", self.catalog, self.files)

    def test_missing_file_says_how_to_fetch(self):
        (self.files / "test" / "hiss.wav").rename(self.files / "test" / "hiss.bak")
        try:
            with self.assertRaisesRegex(resound.Usage, "fetch --id test/hiss --dry-run"):
                resound.source("test/hiss", self.catalog, self.files)
        finally:
            (self.files / "test" / "hiss.bak").rename(self.files / "test" / "hiss.wav")

    def test_init_writes_a_guided_skeleton_and_refuses_to_overwrite(self):
        cuts = resound.do_init("my sound", ["test/tone", "test/hiss"], self.out, self.catalog, self.files)
        cl = json.loads(cuts.read_text())
        self.assertEqual(cl["mode"], "guided")
        self.assertEqual({s["id"] for s in cl["sources"]}, {"test/tone", "test/hiss"})
        self.assertTrue(all(not Path(p).is_absolute() for p in cl["files"].values()))
        with self.assertRaisesRegex(resound.Usage, "exists"):
            resound.do_init("my sound", ["test/tone"], self.out, self.catalog, self.files)

    def test_render_refuses_a_slice_the_catalog_does_not_know(self):
        cuts = resound.do_init("x", ["test/tone"], self.out, self.catalog, self.files)
        cl = json.loads(cuts.read_text())
        sha = cl["sources"][0]["sha256"]
        cl["slices"] = [{"name": "a", "id": "test/other", "sha256": sha, "t": [0, 0.5], "band": None,
                         "layer": "full", "ops": []}]
        cl["outputs"] = [{"name": "o", "place": [{"slice": "a", "at": 0}]}]
        cuts.write_text(json.dumps(cl))
        with self.assertRaisesRegex(resound.Usage, "not a catalog id"):
            resound.do_render(cuts, None, False, self.catalog, self.files)

    @unittest.skipUnless(HAVE_FFMPEG, "listen.py needs ffmpeg")
    def test_render_listens_to_every_output_and_traces_ids(self):
        cuts = resound.do_init("x", ["test/tone", "test/hiss"], self.out, self.catalog, self.files)
        cl = json.loads(cuts.read_text())
        sha = {s["id"]: s["sha256"] for s in cl["sources"]}
        cl["slices"] = [
            {"name": "t", "id": "test/tone", "sha256": sha["test/tone"], "t": [0, 0.6], "band": None,
             "layer": "full", "ops": [{"op": "stretch", "factor": 4}]},
            {"name": "h", "id": "test/hiss", "sha256": sha["test/hiss"], "t": [0, 0.8], "band": [2000, 6000],
             "layer": "full", "ops": [{"op": "cross", "envelope_from": "t"}]}]
        cl["outputs"] = [{"name": "mix", "place": [{"slice": "t", "at": 0}, {"slice": "h", "at": 0.5}]}]
        cuts.write_text(json.dumps(cl))
        rep = resound.do_render(cuts, None, True, self.catalog, self.files)
        c = rep["checks"]["mix"]
        self.assertEqual(c["sources"], ["test/hiss", "test/tone"])
        self.assertEqual(c["clipped"], 0)
        self.assertIsNotNone(c["lufs"])
        self.assertTrue(Path(c["spectrogram"]).is_file())
        self.assertTrue((cuts.parent / "checks.json").is_file())
        self.assertTrue((cuts.parent / "lineage.png").is_file())

    @unittest.skipUnless(HAVE_FFMPEG, "listen.py needs ffmpeg")
    def test_break_uses_listens_onsets(self):
        (info,) = resound.do_break(["test/tone"], ["time", "bands"], False, self.out, listen_pieces=False,
                                   catalog=self.catalog, files=self.files)
        self.assertEqual(info["time"]["onsets_from"], "given")
        self.assertTrue(Path(info["listen_source"]).is_file())
        self.assertTrue(str(info["cuts"]).startswith(str(self.out)))


if __name__ == "__main__":
    unittest.main()
