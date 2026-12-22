import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import saved_check  # noqa: E402

A, B = "a" * 64, "b" * 64


class SavedCheck(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def ready(self, box, saved, **options):
        for name, text in (("box", box), ("saved", saved)):
            if text is not None:
                (self.dir / name).write_text(text, encoding="utf-8")
        return saved_check.check(self.dir / "box", self.dir / "saved", **options)[0]

    def test_everything_saved(self):
        self.assertTrue(self.ready(f"{A}\t5\tout/a b.blend\n", f"{A}\t5\tout/a b.blend\n{B}\t1\tother\n"))

    def test_empty_or_missing_box_list_is_not_ready(self):
        # this is how a box was destroyed with nothing saved: "0 files unsaved" out of an empty list
        self.assertFalse(self.ready("", f"{A}\t5\tx\n"))
        (self.dir / "box").unlink()
        self.assertFalse(self.ready(None, f"{A}\t5\tx\n"))

    def test_nothing_saved(self):
        self.assertFalse(self.ready(f"{A}\t5\tx\n", ""))

    def test_missing_or_changed_file(self):
        self.assertFalse(self.ready(f"{A}\t5\tx\n{B}\t5\ty\n", f"{A}\t5\tx\n"))
        self.assertFalse(self.ready(f"{A}\t5\tx\n", f"{B}\t5\tx\n"))

    def test_garbage_and_short_lists(self):
        self.assertFalse(self.ready("Have fun!\n", f"{A}\t5\tx\n"))
        self.assertFalse(self.ready(f"{A}\t5\tx\n", f"{A}\t5\tx\n", min_files=2))


if __name__ == "__main__":
    unittest.main()
