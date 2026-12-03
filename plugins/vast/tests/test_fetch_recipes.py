import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import remote  # noqa: E402

RECIPES = json.loads((ROOT / "recipes.json").read_text(encoding="utf-8"))
URL = "https://github.com/someone/thing"


class FetchRecipes(unittest.TestCase):
    def test_repo_fetch_renders_in_the_background(self):
        command, background = remote.render("repo_fetch", {"repo": URL, "name": "thing"}, RECIPES)
        self.assertTrue(background)
        self.assertIn("git clone --depth 1 " + URL + " thing", command)

    def test_repo_fetch_refuses_other_hosts_tokens_and_paths(self):
        for repo, name in (("https://example.com/a/b", "b"), ("https://tok@github.com/a/b", "b"),
                           (URL, "../x"), (URL, ".."), (URL, "-x")):
            with self.assertRaises(Exception, msg=(repo, name)):
                remote.render("repo_fetch", {"repo": repo, "name": name}, RECIPES)

    def test_comfy_update_takes_no_input(self):
        command, background = remote.render("comfy_update", {}, RECIPES)
        self.assertTrue(background)
        self.assertIn("sort -V", command)
        self.assertIn("[.][0-9]+$'", command)


if __name__ == "__main__":
    unittest.main()
