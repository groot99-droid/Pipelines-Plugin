"""The audio tools (tune, compose, resound, vocal, mix) moved to the audio plugin. `ve <cmd>` says where they went
instead of failing with an argparse error, and core/stems.py stays byte-identical to the audio plugin's copy when
both plugins sit side by side in a checkout."""
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class Moved(unittest.TestCase):
    def test_each_moved_command_points_to_au(self):
        for cmd in ("tune", "compose", "resound", "vocal", "mix"):
            r = subprocess.run([sys.executable, str(ROOT / "bin" / "ve.py"), cmd, "x.wav", "--key", "A minor"],
                               capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn(f"au {cmd}", r.stderr)
            self.assertNotIn("Traceback", r.stderr)

    def test_no_audio_module_left_behind(self):
        core = ROOT / "src" / "videoeditor" / "core"
        for name in ("tune.py", "compose.py", "mix.py", "mixdsp.py", "vocal.py", "resound"):
            self.assertFalse((core / name).exists(), name)

    def test_stems_copy_matches_the_audio_plugin(self):
        other = ROOT.parent / "audio" / "src" / "audiotools" / "core" / "stems.py"
        if not other.is_file():
            self.skipTest("the audio plugin is not beside this one (installed on its own)")
        self.assertEqual((ROOT / "src" / "videoeditor" / "core" / "stems.py").read_bytes(), other.read_bytes(),
                         "core/stems.py differs between video-editor and audio: change both together")


if __name__ == "__main__":
    unittest.main()
