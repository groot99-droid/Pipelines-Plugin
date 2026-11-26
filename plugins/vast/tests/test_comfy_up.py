"""Tests for scripts/comfy_up.py: a recording fake for the vast server, no network, no box."""

import io
import sys
import unittest
from contextlib import redirect_stderr
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "scripts"))
import comfy_up  # noqa: E402


class FakeServer:
    def __init__(self, free="100"):
        self.calls, self.free = [], free

    def call(self, tool, arguments):
        self.calls.append((tool, arguments))
        if tool == "run_shell" and arguments.get("background"):
            return {"job_id": "j_00000001"}
        if tool == "run_shell" and arguments["command"].startswith("df -BG"):
            return {"exit_code": 0, "stdout_tail": self.free}
        if tool == "job_status":
            return {"state": "done", "exit_code": 0, "log_tail": "ok"}
        return {"exit_code": 0, "stdout_tail": "stopped"}


def run(argv, server=None, **hooks):
    server = server or FakeServer()
    out = []
    hooks.setdefault("check", lambda url: 2_000_000_000)
    hooks.setdefault("resolve", lambda repo: "a" * 40)
    hooks.setdefault("stats", lambda port: None)
    hooks.setdefault("sleep", lambda s: None)
    err = io.StringIO()
    with redirect_stderr(err):
        code = comfy_up.main(argv, server=server, out=out.append, **hooks)
    return code, server, "\n".join(out), err.getvalue()


class ComfyUpTests(unittest.TestCase):
    def test_dry_run_touches_nothing_on_the_box(self):
        for command in ("status", "bootstrap", "nodes", "models", "up", "down"):
            code, server, out, _ = run([command, "7"])
            self.assertEqual(code, 0, command)
            self.assertEqual([c for c in server.calls if c[0] in ("run_shell", "tunnel", "rent", "destroy", "stop")], [], command)

    def test_bootstrap_confirm_runs_one_background_shell(self):
        code, server, _, _ = run(["bootstrap", "7", "--confirm"])
        self.assertEqual(code, 0)
        shells = [a for t, a in server.calls if t == "run_shell"]
        self.assertEqual(len(shells), 1)
        self.assertTrue(shells[0]["confirm"] and shells[0]["background"])
        self.assertIn("--index-url https://download.pytorch.org/whl/$idx", shells[0]["command"])

    def test_never_rents_stops_or_destroys(self):
        for command in ("bootstrap", "nodes", "models", "up", "down"):
            _, server, _, _ = run([command, "7", "--confirm"])
            self.assertFalse({"rent", "stop", "destroy", "reap"} & {t for t, _ in server.calls}, command)

    def test_models_refuse_when_they_do_not_fit(self):
        code, server, out, err = run(["models", "7", "--set", "image", "--confirm"], FakeServer(free="10"), check=lambda url: 20_000_000_000)
        self.assertEqual(code, 1)
        self.assertIn("do not fit", err)
        self.assertEqual([a for t, a in server.calls if a.get("background")], [])

    def test_models_without_source_are_listed_not_fetched(self):
        import copy
        manifest = copy.deepcopy(comfy_up.json.loads(comfy_up.MANIFEST.read_text(encoding="utf-8")))
        manifest["sets"]["3d"]["models"][0]["url"] = None
        server = FakeServer()
        out = []
        app = comfy_up.App(server, manifest, True, out=out.append, check=lambda u: 1_000_000_000, sleep=lambda s: None)
        app.models(7, ["3d"])
        self.assertIn("no known source", " ".join(out))
        self.assertEqual(len([a for t, a in server.calls if a.get("background")]), 6)

    def test_unanswered_url_is_skipped(self):
        def bad(url):
            raise comfy_up.Refused("nope")
        code, server, out, _ = run(["models", "7", "--set", "audio", "--confirm"], check=bad)
        self.assertEqual(code, 0)
        self.assertIn("skipped", out)

    def test_only_huggingface_and_github(self):
        with self.assertRaises(comfy_up.Refused):
            comfy_up.check_url("https://example.com/x.safetensors")
        with self.assertRaises(comfy_up.Refused):
            comfy_up.resolve_commit("https://example.com/x.git")

    def test_up_is_idempotent_when_comfy_answers(self):
        code, server, out, _ = run(["up", "7", "--confirm"], stats=lambda p: {"devices": []})
        self.assertIn("COMFY_URL=http://127.0.0.1:8188", out)
        self.assertEqual(server.calls, [])

    def test_up_opens_tunnel_bound_locally_and_disables_api_nodes(self):
        seen = iter([None, {"devices": [{"name": "RTX 4090"}], "system": {}}])
        code, server, out, _ = run(["up", "7", "--confirm"], stats=lambda p: next(seen, {"devices": []}))
        self.assertEqual(code, 0)
        shell = [a for t, a in server.calls if t == "run_shell"][0]["command"]
        self.assertIn("--listen 127.0.0.1", shell)
        self.assertIn("--disable-api-nodes", shell)
        self.assertNotIn("--enable-cors", shell)
        self.assertIn(("tunnel", {"action": "open", "instance_id": 7, "local_port": 8188, "remote_port": 8188}), server.calls)

    def test_manifest_is_free_and_local(self):
        import json
        manifest = json.loads((HERE.parent / "comfy_models.json").read_text(encoding="utf-8"))
        for entry in manifest["sets"].values():
            for model in entry["models"]:
                self.assertTrue(model["url"] is None or model["url"].startswith(comfy_up.HF))
        for node in manifest["nodes"].values():
            self.assertTrue(node["repo"].startswith(comfy_up.GH))


if __name__ == "__main__":
    unittest.main()
