import datetime as dt
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
SCRIPT = ROOT / ".claude" / "skills" / "session-review" / "session_scan.py"
SKILL = SCRIPT.with_name("SKILL.md")

spec = importlib.util.spec_from_file_location("session_scan", SCRIPT)
scan_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scan_mod)

REPO = "C:\\work\\repo"
T0 = dt.datetime(2026, 1, 10, 12, 0, tzinfo=dt.timezone.utc)
SINCE = T0 - dt.timedelta(days=1)
FAKE_KEY = "sk-" + "a" * 24


class Session:
    """Builds one transcript in the shape Claude Code writes."""

    def __init__(self, sid, cwd=REPO):
        self.sid, self.cwd, self.n, self.rows = sid, cwd, 0, []

    def _add(self, kind, content, **extra):
        self.n += 1
        ts = (T0 + dt.timedelta(minutes=self.n)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        self.rows.append({"type": kind, "sessionId": self.sid, "cwd": self.cwd, "uuid": f"{self.sid}-{self.n}",
                          "timestamp": ts, "message": {"role": kind, "content": content}, **extra})
        return self

    def user(self, text, **extra):
        return self._add("user", text, **extra)

    def says(self, text, **extra):
        return self._add("assistant", [{"type": "text", "text": text}], **extra)

    def tool(self, name, tool_id="t1", **inp):
        return self._add("assistant", [{"type": "tool_use", "id": tool_id, "name": name, "input": inp}])

    def result(self, tool_id="t1", text="ok", error=False):
        return self._add("user", [{"type": "tool_result", "tool_use_id": tool_id, "content": text, "is_error": error}])

    def write(self, projects, folder="proj"):
        d = Path(projects) / folder
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{self.sid}.jsonl").write_text("\n".join(json.dumps(r) for r in self.rows) + "\nnot json\n", encoding="utf-8")


class ScanTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.projects = Path(self.tmp.name) / "projects"

    def scan(self, roots=(REPO,), **kw):
        return scan_mod.scan(self.projects, list(roots), SINCE, now=T0 + dt.timedelta(hours=1), **kw)

    def test_correction_is_found_with_its_skill_and_files(self):
        (Session("s1").user("draft the palette note")
         .tool("Skill", skill="studio-pipeline").result()
         .tool("Edit", "t2", file_path="studio/pipeline/spec.yaml").result("t2")
         .says("I wrote the note in a formal register.")
         .user("No, that's not what I asked for. I said keep it short.")).write(self.projects)
        rep = self.scan()
        self.assertEqual(rep["sessions_scanned"], 1)
        self.assertEqual(len(rep["corrections"]), 1)
        c = rep["corrections"][0]
        self.assertEqual(c["skill"], "studio-pipeline")
        self.assertEqual(c["files"], ["studio/pipeline/spec.yaml"])
        self.assertIn("formal register", c["claude_said"])
        self.assertIn("keep it short", c["author_said"])

    def test_plain_follow_up_and_first_prompt_are_not_corrections(self):
        (Session("s1").user("No idea where the wrong file went, I said so earlier")
         .says("Found it.").user("Great, now run the tests")).write(self.projects)
        self.assertEqual(self.scan()["corrections"], [])

    def test_interrupt_raises_the_next_prompt(self):
        (Session("s1").user("build the page").says("Building.")
         .user([{"type": "text", "text": "[Request interrupted by user]"}])
         .user("use the other template")).write(self.projects)
        rep = self.scan()
        self.assertEqual(len(rep["corrections"]), 1)
        self.assertTrue(rep["corrections"][0]["after_interrupt"])

    def test_wrappers_meta_and_sidechains_are_ignored(self):
        (Session("s1").user("start").says("Done.")
         .user("<command-name>/wrong</command-name> that's not right, i said undo")
         .user("that's not right, i said undo", isMeta=True)
         .user("that's not right, i said undo", isSidechain=True)
         .user("<system-reminder>wrong, i said revert</system-reminder>thanks")).write(self.projects)
        self.assertEqual(self.scan()["corrections"], [])

    def test_only_sessions_in_the_given_directories(self):
        chat = Session("s1", cwd="C:\\work\\other").user("go").says("ok").user("wrong, i said undo that")
        chat.write(self.projects, "a")
        sub = Session("s2", cwd=REPO + "\\studio").user("go").says("ok").user("wrong, i said undo that")
        sub.write(self.projects, "b")
        self.assertEqual([c["session"] for c in self.scan()["corrections"]], ["s2"])
        both = self.scan(roots=(REPO, "c:/work/other/"))
        self.assertEqual(sorted(c["session"] for c in both["corrections"]), ["s1", "s2"])

    def test_since_excludes_older_prompts(self):
        (Session("s1").user("go").says("ok").user("wrong, i said undo that")).write(self.projects)
        late = scan_mod.scan(self.projects, [REPO], T0 + dt.timedelta(hours=2), now=T0 + dt.timedelta(hours=3))
        self.assertEqual(late["corrections"], [])

    def test_repeats_need_two_sessions(self):
        ask = "export the character sheet as a transparent png atlas for the game client"
        Session("s1").user(ask).says("ok").user(ask + " please").write(self.projects)
        self.assertEqual(self.scan()["repeats"], [])
        Session("s2").user("Export the character sheet as transparent PNG atlas for the game client").write(self.projects)
        rep = self.scan()["repeats"]
        self.assertEqual(len(rep), 1)
        self.assertEqual(rep[0]["sessions"], 2)

    def test_errors_are_grouped_and_need_three(self):
        s = Session("s1").user("sync")
        for i in range(3):
            s.tool("mcp__x__sync", f"t{i}").result(f"t{i}", f"HTTP 401 on attempt {i}\ntrace", error=True)
        s.tool("Bash", "tb").result("tb", "exit 1", error=True)
        s.write(self.projects)
        errs = self.scan()["errors"]
        self.assertEqual(len(errs), 1)
        self.assertEqual((errs[0]["tool"], errs[0]["count"]), ("mcp__x__sync", 3))
        self.assertEqual(errs[0]["error"], "HTTP # on attempt #")

    def test_shell_errors_are_named_by_the_line_after_the_exit_code(self):
        s = Session("s1").user("build")
        for i in range(3):
            s.tool("Bash", f"t{i}").result(f"t{i}", "Exit code 1\nModuleNotFoundError: No module named 'bpy'", error=True)
        s.write(self.projects)
        self.assertEqual(self.scan()["errors"][0]["error"], "ModuleNotFoundError: No module named 'bpy'")

    def test_a_resumed_session_does_not_count_twice(self):
        ask = "export the character sheet as a transparent png atlas for the game client"
        first = Session("s1").user(ask).says("ok").user("wrong, i said undo that")
        first.write(self.projects)
        copy = Session("s2")
        copy.rows = [dict(r, sessionId="s2") for r in first.rows]
        copy.write(self.projects)
        rep = self.scan()
        self.assertEqual(rep["sessions_scanned"], 2)
        self.assertEqual(len(rep["corrections"]), 1)
        self.assertEqual(rep["repeats"], [])

    def test_secrets_and_addresses_are_redacted(self):
        (Session("s1").user("go").says(f"I set API_KEY={FAKE_KEY} for you.")
         .user(f"wrong, i said never print {FAKE_KEY} or mail someone@example.com")).write(self.projects)
        blob = json.dumps(self.scan())
        self.assertNotIn(FAKE_KEY, blob)
        self.assertNotIn("someone@example.com", blob)
        self.assertIn("[email]", blob)

    def test_seen_ids_are_left_out(self):
        (Session("s1").user("go").says("ok").user("wrong, i said undo that")).write(self.projects)
        cid = self.scan()["corrections"][0]["id"]
        self.assertEqual(self.scan(seen=[cid])["corrections"], [])


class CliTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = Path(self.tmp.name) / "state.json"
        self.projects = Path(self.tmp.name) / "projects"
        self.projects.mkdir()

    def run_cli(self, *args):
        return subprocess.run([sys.executable, "-I", str(SCRIPT), "--state", str(self.state), *args],
                              capture_output=True, text=True, encoding="utf-8")

    def test_mark_then_status_and_next_window(self):
        r = self.run_cli("mark", "--through", "2026-01-10T13:00:00Z", "cabc:accepted", "rdef:dismissed")
        self.assertEqual(r.returncode, 0, r.stderr)
        status = json.loads(self.run_cli("status").stdout)
        self.assertEqual(status, {"last_run": "2026-01-10T13:00:00Z", "accepted": 1, "dismissed": 1})
        rep = json.loads(self.run_cli("scan", "--projects-dir", str(self.projects)).stdout)
        self.assertEqual(rep["window_start"], "2026-01-10T13:00:00Z")

    def test_bad_verdict_and_out_inside_repo_are_refused(self):
        self.assertEqual(self.run_cli("mark", "--through", "2026-01-10T13:00:00Z", "cabc:maybe").returncode, 2)
        self.assertFalse(self.state.exists())
        r = self.run_cli("scan", "--projects-dir", str(self.projects), "--out", str(ROOT / "session-report.json"))
        self.assertEqual(r.returncode, 2)
        self.assertFalse((ROOT / "session-report.json").exists())


class SkillDocTest(unittest.TestCase):
    def test_skill_names_the_script_and_its_rules(self):
        text = SKILL.read_text(encoding="utf-8")
        self.assertIn("name: session-review", text)
        for needle in (".claude/skills/session-review/session_scan.py", "scan", "mark --through",
                       "accepted", "dismissed", ".claude/session-review/"):
            self.assertIn(needle, text)

    def test_state_folder_is_git_ignored(self):
        self.assertIn(".claude/session-review/", (ROOT / ".gitignore").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
