"""The plugin's files agree with each other and name nothing outside the plugin."""

import json
import re
import unittest
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent


class PluginTests(unittest.TestCase):
    def test_names_nothing_outside_the_plugin(self):
        for path in PLUGIN.rglob("*"):
            if path.is_dir() or "__pycache__" in path.parts or path.name in ("README.md", "LICENSE", "plugin.json",
                                                                            "test_plugin.py", "NOTICE"):
                continue
            if path.suffix not in (".py", ".md", ".json", ".toml"):
                continue
            text = path.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"\.claude/|Pipelines-Plugin|\bROSW\b|\brosw\b|\bstudio/|sound-library/|videoeditor",
                                str(path.relative_to(PLUGIN)))

    def test_manifest_and_changelog_agree(self):
        manifest = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["name"], "audio")
        self.assertIn("## " + manifest["version"], (PLUGIN / "CHANGELOG.md").read_text(encoding="utf-8"))
        self.assertNotIn("${CLAUDE_PLUGIN_ROOT}", manifest["description"])

    def test_skill_paths_start_from_plugin_root(self):
        text = (PLUGIN / "skills" / "audio" / "SKILL.md").read_text(encoding="utf-8")
        front = text.split("---")[1]
        self.assertNotIn("${CLAUDE_PLUGIN_ROOT}", front)          # not substituted in frontmatter
        for ref in re.findall(r"\$\{CLAUDE_PLUGIN_ROOT\}/([^\s`\"]+)", text):
            self.assertTrue((PLUGIN / ref).exists(), ref)
        self.assertIn("references/music.md", text)

    def test_every_command_in_the_skill_exists(self):
        from audiotools import cli  # noqa: F401  (imported through _paths)
        text = (PLUGIN / "skills" / "audio" / "SKILL.md").read_text(encoding="utf-8")
        named = set(re.findall(r"`au ([a-z]+)", text))
        src = (PLUGIN / "src" / "audiotools" / "cli.py").read_text(encoding="utf-8")
        parsers = set(re.findall(r'sub\.add_parser\("([a-z]+)"', src))
        self.assertTrue(named <= parsers, named - parsers)
        self.assertEqual(parsers, {"separate", "tune", "compose", "resound", "vocal", "repair", "follow", "mix", "doctor"})

    def test_stems_copy_matches_the_video_editor_plugin(self):
        other = PLUGIN.parent / "video-editor" / "src" / "videoeditor" / "core" / "stems.py"
        if not other.is_file():
            self.skipTest("the video-editor plugin is not beside this one (installed on its own)")
        self.assertEqual((PLUGIN / "src" / "audiotools" / "core" / "stems.py").read_bytes(), other.read_bytes(),
                         "core/stems.py differs between audio and video-editor: change both together")


import _paths  # noqa: E402,F401

if __name__ == "__main__":
    unittest.main()
