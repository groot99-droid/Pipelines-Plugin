"""comfy_batch.py: the lessons of the 2026-11 esc-ZINE99 run stay in the code. No server, no Blender."""
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import comfy_batch as cb  # noqa: E402


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        img = self.root / "games/g1/assets/objects/chair.jpg"
        img.parent.mkdir(parents=True)
        img.write_bytes(b"jpeg bytes")
        self.reqs = self.root / "reqs.json"
        self.reqs.write_text(json.dumps([{"game": "g1", "id": "chair", "name": "Chair",
                                          "image": "games/g1/assets/objects/chair.jpg", "size_m": [0.5, 0.5, 0.9]}]))

    def tearDown(self):
        self.tmp.cleanup()

    def run_batch(self, *extra):
        return cb.main(["run", "--root", str(self.root), "--requests", str(self.reqs),
                        "--stop-epoch", str(time.time() + 99999), *extra])

    def ledger(self):
        p = self.root / "games/g1/assets/models.json"
        return json.loads(p.read_text())["models"] if p.exists() else []


class Classify(unittest.TestCase):
    def test_kinds(self):
        self.assertEqual(cb.classify("No connection could be made because the target machine actively refused it"), "server_down")
        self.assertEqual(cb.classify("error ... The prompt abc is done on the server; run `status abc`"), "download")
        self.assertEqual(cb.classify("torch.OutOfMemoryError: CUDA out of memory"), "oom")
        self.assertEqual(cb.classify("something else"), "other")


class Run(Base):
    def test_dry_run_sends_nothing(self):
        with mock.patch.object(cb, "client_run") as client:
            self.assertEqual(self.run_batch(), 0)
        client.assert_not_called()
        self.assertEqual(self.ledger(), [])

    def test_server_down_is_never_a_model_failure(self):
        with mock.patch.object(cb, "client_run", return_value=(1, "actively refused")), mock.patch.object(cb.time, "sleep"):
            self.run_batch("--confirm", "--max-waits", "2")
        self.assertEqual(self.ledger(), [])

    def test_cut_off_download_is_retried(self):
        calls = []

        def fake(image, raw_dir, port, timeout):
            calls.append(1)
            return 1, "The prompt p1 is done on the server; run `status p1` and download again."
        with mock.patch.object(cb, "client_run", side_effect=fake):
            self.run_batch("--confirm")
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.ledger()[0]["status"], "failed")
        self.assertIn("download", self.ledger()[0]["problems"][0])

    def test_out_of_memory_is_named(self):
        with mock.patch.object(cb, "client_run", return_value=(1, "CUDA out of memory")):
            self.run_batch("--confirm")
        self.assertIn("GPU out of memory", self.ledger()[0]["problems"][0])

    def test_nothing_starts_near_the_deadline(self):
        with mock.patch.object(cb, "client_run") as client:
            cb.main(["run", "--root", str(self.root), "--requests", str(self.reqs),
                     "--stop-epoch", str(time.time() + 60), "--confirm"])
        client.assert_not_called()

    def test_skip_file_records_a_reason(self):
        skip = self.root / "skip.json"
        skip.write_text(json.dumps({"chair": "the image shows a figure"}))
        with mock.patch.object(cb, "client_run") as client:
            self.run_batch("--confirm", "--skip", str(skip))
        client.assert_not_called()
        self.assertEqual(self.ledger()[0]["status"], "skipped")


class Finalize(Base):
    def test_records_not_built_and_leaves_images_alone(self):
        img = self.root / "games/g1/assets/objects/chair.jpg"
        cb.main(["finalize", "--root", str(self.root), "--requests", str(self.reqs)])
        self.assertTrue(img.exists())
        self.assertEqual(img.read_bytes(), b"jpeg bytes")
        self.assertEqual(self.ledger()[0]["status"], "not_built")
        cb.main(["finalize", "--root", str(self.root), "--requests", str(self.reqs)])
        self.assertEqual(len(self.ledger()), 1)


if __name__ == "__main__":
    unittest.main()
