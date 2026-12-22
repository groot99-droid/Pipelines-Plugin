"""Tests for the vast MCP server: a fake Vast API on 127.0.0.1, fake ssh/scp, an injected clock.

Nothing here reaches the network or a real account, and no real key is used.
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "server"))
sys.path.insert(0, str(HERE))

import ledger as ledger_mod  # noqa: E402
import remote as remote_mod  # noqa: E402
import server  # noqa: E402
import vast_api  # noqa: E402
from fake_vast import FAKE_KEY, FakeVast  # noqa: E402

DAY = 86400.0
HOUR = 3600.0


class Clock:
    def __init__(self, now=1_800_000_000.0):
        self.now = now

    def __call__(self):
        return self.now


class FakeRun:
    """Stands in for subprocess.run: records argv and answers like a shell would."""

    def __init__(self):
        self.calls = []
        self.stdins = []
        self.hang = False
        self.answer = (0, "ok\n", "")

    def __call__(self, argv, stdin=None, capture_output=True, text=True, timeout=None):
        self.calls.append(argv)
        self.stdins.append(stdin)
        if self.hang:
            raise subprocess.TimeoutExpired(argv, timeout)
        code, out, err = self.answer
        if argv and Path(argv[0]).stem.lower() == "scp" and not str(argv[-1]).startswith("root@"):
            Path(argv[-1]).write_bytes(b"rendered bytes")   # a download lands a file
        return type("Done", (), {"returncode": code, "stdout": out, "stderr": err})()


class FakePopen:
    pid = 424242

    def __init__(self, argv, **kwargs):
        FakePopen.last = argv


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.fake = FakeVast()
        url = self.fake.start()
        self.addCleanup(self.fake.stop)
        bin_dir = root / "bin"
        bin_dir.mkdir()
        for name in ("ssh", "scp"):  # found on PATH; FakeRun answers in their place
            if os.name == "nt":
                (bin_dir / (name + ".bat")).write_text("@exit /b 0\r\n")
            else:
                shim = bin_dir / name
                shim.write_text("#!/bin/sh\nexit 0\n")
                shim.chmod(shim.stat().st_mode | stat.S_IEXEC)
        (root / "home" / ".ssh").mkdir(parents=True)
        (root / "home" / ".ssh" / "id_ed25519").write_text("PRIVATE KEY MATERIAL\n")
        (root / "home" / ".ssh" / "id_ed25519.pub").write_text("ssh-ed25519 AAAAC3fakefakefake test\n")
        (root / "work").mkdir()
        self.environ = {
            "HOME": str(root / "home"), "PATH": str(bin_dir), "VAST_API_KEY": FAKE_KEY, "VAST_BASE_URL": url,
            "VAST_STATE_DIR": str(root / "state"), "VAST_WORK_DIR": str(root / "work"),
        }
        self.root = root
        self.clock = Clock()
        self.run = FakeRun()
        self.context = server.make_context(self.environ, clock=self.clock, sleep=lambda s: None,
                                           runner=self.run, popen=FakePopen)

    def tearDown(self):
        self.tmp.cleanup()

    def call(self, name, arguments=None):
        reply = server.dispatch({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                 "params": {"name": name, "arguments": arguments or {}}}, self.context)
        result = reply["result"]
        payload = json.loads(result["content"][0]["text"])
        return result["isError"], payload

    def ok(self, name, arguments=None):
        is_error, payload = self.call(name, arguments)
        self.assertFalse(is_error, payload)
        return payload

    def refused(self, name, arguments, code):
        is_error, payload = self.call(name, arguments)
        self.assertTrue(is_error, payload)
        self.assertEqual(payload["error"]["code"], code, payload)
        return payload

    def rent(self, offer_id=101, hours=2, environment="blender"):
        quote = self.ok("quote", {"offer_id": offer_id, "environment": environment, "hours": hours})
        rented = self.ok("rent", {"quote_id": quote["quote_id"], "confirm": True})
        return quote, rented


class ProtocolTests(Base):
    def test_handshake_and_list(self):
        hello = server.dispatch({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                 "params": {"protocolVersion": "2025-06-18"}}, self.context)
        self.assertEqual(hello["result"]["protocolVersion"], "2025-06-18")
        listed = server.dispatch({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, self.context)
        names = {tool["name"] for tool in listed["result"]["tools"]}
        self.assertTrue({"quote", "rent", "destroy", "run_recipe", "run_shell", "tunnel"} <= names)
        rent = next(t for t in listed["result"]["tools"] if t["name"] == "rent")
        self.assertTrue(rent["annotations"]["destructiveHint"])

    def test_bad_arguments_and_unknown_tool(self):
        self.refused("quote", {"offer_id": "x", "environment": "base", "hours": 1}, "bad_argument")
        reply = server.dispatch({"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                                 "params": {"name": "nope"}}, self.context)
        self.assertEqual(reply["error"]["code"], server.INVALID_PARAMS)
        self.assertIn(b"-32700", server.handle_line(b"{not json", self.context))

    def test_notification_gets_no_reply(self):
        self.assertIsNone(server.dispatch({"jsonrpc": "2.0", "method": "notifications/initialized"}, self.context))


class BudgetTests(Base):
    def test_bands(self):
        ledger = self.context.ledger
        self.assertEqual(ledger.band_for(0.25)["max_dph"], 1.0)
        self.assertEqual(ledger.band_for(1.0)["max_dph"], 1.0)
        self.assertEqual(ledger.band_for(1.2)["max_dph"], 1.5)
        self.assertEqual(ledger.band_for(9.99)["max_dph"], 10.0)
        self.assertIsNone(ledger.band_for(12.0))

    def test_over_ceiling_refused(self):
        self.refused("quote", {"offer_id": 303, "environment": "base", "hours": 1}, "over_ceiling")

    def test_quote_adds_the_disk_and_warns_on_cuda(self):
        quote = self.ok("quote", {"offer_id": 101, "environment": "blender", "hours": 2})
        self.assertEqual(quote["dph"], 0.25)
        self.assertEqual(quote["disk_dph_estimate"], round(0.146 * 30 / 730, 4))
        self.assertEqual(quote["dph_with_disk_estimate"], round(0.25 + 0.146 * 30 / 730, 4))
        self.assertEqual(quote["worst_case_cost_with_disk_usd"], round(quote["dph_with_disk_estimate"] * 2, 2))
        self.assertEqual(quote["warnings"], [])
        self.assertIs(quote["offer"]["verified"], True)
        # no storage_cost listed: no estimate, and the listed price stands
        quote = self.ok("quote", {"offer_id": 202, "environment": "base", "hours": 1})
        self.assertIsNone(quote["disk_dph_estimate"])
        self.assertEqual(quote["dph_with_disk_estimate"], quote["dph"])
        self.assertIn("CUDA up to 12.2", quote["warnings"][0])

    def test_search_reads_verification_and_filters_on_cuda(self):
        offers = {o["offer_id"]: o for o in self.ok("search_offers", {"max_dph": 2})["offers"]}
        self.assertIs(offers[101]["verified"], True)      # from `verification`
        self.assertIs(offers[202]["verified"], True)      # from the older `verified`
        fits = self.ok("search_offers", {"max_dph": 2, "min_cuda": 12.4})["offers"]
        self.assertEqual([o["offer_id"] for o in fits], [101])
        self.assertEqual(self.ok("list_recipes")["environments"]["blender"]["cuda"], 12.4)

    def test_quote_caps_to_dollar_budget_and_reserves(self):
        # $200 per window: 100 h at $1.20 reserves $120 while it lives
        self.rent(offer_id=202, hours=100, environment="base")
        quote = self.ok("quote", {"offer_id": 202, "environment": "base", "hours": 100})
        self.assertAlmostEqual(quote["cap_hours"], 80 / 1.2, places=2)
        self.assertTrue(quote["capped"])
        self.assertEqual(quote["budget"]["remaining_usd"], 80)
        # a cheaper offer gets more hours from the same dollars, across bands
        cheap = self.ok("quote", {"offer_id": 101, "environment": "base", "hours": 100})
        self.assertEqual(cheap["cap_hours"], 100)
        self.ok("rent", {"quote_id": quote["quote_id"], "confirm": True})
        self.refused("quote", {"offer_id": 101, "environment": "base", "hours": 1}, "budget_spent")

    def test_rolling_window_frees_hours(self):
        _, rented = self.rent(offer_id=202, hours=50)
        self.clock.now += 10 * HOUR
        self.ok("destroy", {"instance_id": rented["instance_id"], "confirm": True})
        usage = {row["max_dph"]: row for row in self.context.ledger.band_usage()}
        self.assertAlmostEqual(usage[1.5]["counted_hours"], 10, places=1)
        self.assertAlmostEqual(usage[1.5]["counted_usd"], 12, places=1)
        self.assertAlmostEqual(self.context.ledger.budget()["remaining_usd"], 188, places=1)
        self.clock.now += 14 * DAY + HOUR
        self.assertEqual(self.context.ledger.budget()["remaining_usd"], 200)

    def test_spend_block_on_every_result(self):
        self.rent()
        payload = self.ok("instances")
        self.assertEqual(len(payload["spend"]["live"]), 1)
        self.assertEqual(len(payload["spend"]["bands"]), 5)
        self.assertEqual(payload["spend"]["budget"]["budget_usd"], 200)


class RentTests(Base):
    def test_rent_without_confirm_is_a_dry_run(self):
        quote = self.ok("quote", {"offer_id": 101, "environment": "base", "hours": 1})
        dry = self.ok("rent", {"quote_id": quote["quote_id"]})
        self.assertTrue(dry["dry_run"])
        self.assertFalse(any(r["path"].startswith("/api/v0/asks/") for r in self.fake.requests))

    def test_rent_records_and_sends_watchdog(self):
        quote, rented = self.rent(hours=2)
        instance = self.fake.instances[rented["instance_id"]]
        self.assertIn("sleep 7200;", instance["onstart"])
        self.assertIn("$CONTAINER_ID", instance["onstart"])
        onstart = instance["onstart"]
        # the stop is retried until the box is gone, and each attempt is logged where it can be read
        self.assertIn("while :; do", onstart)
        self.assertIn("sleep 60; done", onstart)
        self.assertIn("stop attempt $n curl_exit=$?", onstart)
        self.assertNotIn("%", onstart.split("apt-get install -y -qq wget")[0].split("sleep 7200;")[1])   # no printf-style text
        self.assertIn("/var/log/vast-watchdog.log", onstart)
        self.assertIn("blender-5.2.1-linux-x64.tar.xz", onstart)
        self.assertIn("sha256sum -c", onstart)
        self.assertIn(".blender-failed", onstart)
        # the watchdog still comes before anything the environment adds
        self.assertLess(onstart.index("sleep 7200;"), onstart.index("apt-get install -y -qq wget"))
        self.assertEqual(instance["label"], "claude-vast-" + quote["quote_id"])
        rental = self.context.ledger.rental(rented["instance_id"])
        self.assertEqual(rental["deadline"] - rental["started"], 2 * HOUR)

    def test_quote_used_once(self):
        quote, _ = self.rent()
        self.refused("rent", {"quote_id": quote["quote_id"], "confirm": True}, "bad_quote")

    def test_stale_quote_refused(self):
        quote = self.ok("quote", {"offer_id": 101, "environment": "base", "hours": 1})
        self.clock.now += 16 * 60
        self.refused("rent", {"quote_id": quote["quote_id"], "confirm": True}, "bad_quote")

    def test_price_rise_refused(self):
        quote = self.ok("quote", {"offer_id": 101, "environment": "base", "hours": 1})
        self.fake.offers[0]["dph_total"] = 0.40
        self.refused("rent", {"quote_id": quote["quote_id"], "confirm": True}, "price_changed")

    def test_destroy_needs_confirm(self):
        _, rented = self.rent()
        dry = self.ok("destroy", {"instance_id": rented["instance_id"]})
        self.assertTrue(dry["dry_run"])
        self.assertIn(rented["instance_id"], self.fake.instances)
        self.ok("destroy", {"instance_id": rented["instance_id"], "confirm": True})
        self.assertNotIn(rented["instance_id"], self.fake.instances)
        self.assertIsNotNone(self.context.ledger.rental(rented["instance_id"])["ended"])

    def test_start_needs_confirm_and_makes_a_new_ledger_entry(self):
        _, rented = self.rent()
        iid = rented["instance_id"]
        self.ok("stop", {"instance_id": iid, "confirm": True})
        self.assertTrue(self.ok("start", {"instance_id": iid, "hours": 1})["dry_run"])
        self.assertEqual(self.fake.instances[iid]["actual_status"], "stopped")
        self.ok("start", {"instance_id": iid, "hours": 1, "confirm": True})
        self.assertEqual(self.fake.instances[iid]["actual_status"], "running")
        self.assertIsNone(self.context.ledger.rental(iid)["ended"])

    def test_start_without_free_gpus_is_refused_and_not_left_queued(self):
        _, rented = self.rent()
        iid = rented["instance_id"]
        self.ok("stop", {"instance_id": iid, "confirm": True})
        self.fake.no_gpus = True
        self.refused("start", {"instance_id": iid, "hours": 1, "confirm": True}, "start_failed")
        self.assertEqual(self.fake.instances[iid]["actual_status"], "stopped")
        self.assertIsNotNone(self.context.ledger.rental(iid)["ended"])

    def test_boot_log_hides_keys(self):
        import io
        from unittest import mock
        _, rented = self.rent()
        self.context = self.context._replace(sleep=lambda seconds: None)
        log = io.BytesIO(b"CONTAINER_API_KEY=abc123secret\nJUPYTER_TOKEN: tok456\nsshd started")
        with mock.patch.object(vast_api.VastAPI, "request_logs", return_value={"result_url": "https://logs.example/x"}), \
                mock.patch("urllib.request.urlopen", return_value=log):
            text = self.ok("boot_log", {"instance_id": rented["instance_id"]})["log_tail"]
        self.assertNotIn("abc123secret", text)
        self.assertNotIn("tok456", text)
        self.assertIn("sshd started", text)

    def test_instances_settles_stopped_and_gone(self):
        _, first = self.rent()
        _, second = self.rent()
        self.fake.instances[first["instance_id"]]["actual_status"] = "stopped"
        del self.fake.instances[second["instance_id"]]
        self.ok("instances")
        self.assertEqual(self.context.ledger.rental(first["instance_id"])["ended_how"], "observed_stopped")
        self.assertEqual(self.context.ledger.rental(second["instance_id"])["ended_how"], "gone")

    def test_offline_does_not_end_a_rental(self):
        # a host that drops off for a few minutes is still rented and may still be billing
        _, rented = self.rent(hours=2)
        iid = rented["instance_id"]
        self.fake.instances[iid]["actual_status"] = "offline"
        row = [r for r in self.ok("instances")["instances"] if r["instance_id"] == iid][0]
        self.assertIn("offline", row["warning"])
        self.assertIsNone(self.context.ledger.rental(iid)["ended"])
        self.fake.instances[iid]["actual_status"] = "running"
        self.assertEqual(len(self.ok("instances")["spend"]["live"]), 1)

    def test_a_rental_closed_on_offline_is_reopened_when_seen_running(self):
        _, rented = self.rent(hours=2)
        iid = rented["instance_id"]
        self.context.ledger.end_rental(iid, "observed_offline")       # what 0.1.1 did
        self.assertEqual(self.ok("account")["spend"]["live"], [])
        self.assertEqual(len(self.ok("instances")["spend"]["live"]), 1)
        self.assertIsNone(self.context.ledger.rental(iid)["ended"])

    def test_running_past_deadline_is_warned_on_every_result(self):
        # the on-box watchdog can fail: a rental still running past its deadline must not pass unnoticed
        _, rented = self.rent(hours=1)
        self.assertNotIn("warnings", self.ok("instances")["spend"])
        self.clock.now += 2 * HOUR
        for name in ("instances", "account"):
            warnings = self.ok(name)["spend"]["warnings"]
            self.assertEqual(len(warnings), 1)
            self.assertIn(str(rented["instance_id"]), warnings[0])
            self.assertIn("past its deadline", warnings[0])
        self.fake.instances[rented["instance_id"]]["actual_status"] = "stopped"
        self.ok("instances")                                   # settles the ledger
        self.assertNotIn("warnings", self.ok("instances")["spend"])

    @unittest.skipUnless(os.name == "posix" and shutil.which("bash"), "needs a POSIX bash")
    def test_watchdog_retries_a_failed_stop_and_logs_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            log, count = Path(tmp, "watchdog.log"), Path(tmp, "count")
            fake_curl = Path(tmp, "curl")                      # fails twice, then answers 200
            fake_curl.write_text('#!/bin/bash\nn=$(cat "%s" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "%s"\n'
                                 '[ $n -lt 3 ] && { echo "curl: (6) could not resolve host" >&2; exit 6; }\n'
                                 'echo stopped\n' % (count, count), encoding="utf-8")
            fake_curl.chmod(0o755)
            script = server.WATCHDOG.format(seconds=0).replace(server.WATCHDOG_LOG, str(log))
            # one "stop" that works ends a real box; here the loop is ended after it instead
            script = script.replace("sleep 60; done", 'grep -q "curl_exit=0" "$LOGF" && exit 0; sleep 0.05; done')
            script = script.rsplit(" &", 1)[0]                 # run in the foreground
            env = dict(os.environ, PATH=f"{tmp}{os.pathsep}{os.environ['PATH']}", CONTAINER_API_KEY="k", CONTAINER_ID="7", LOGF=str(log))
            done = subprocess.run(["bash", "-c", script], env=env, capture_output=True, timeout=30)
            self.assertEqual(done.returncode, 0)
            lines = [l for l in log.read_text(encoding="utf-8").splitlines() if "stop attempt" in l]
            self.assertEqual([l.split("stop attempt ")[1].split(" at ")[0] for l in lines], ["1 curl_exit=6", "2 curl_exit=6", "3 curl_exit=0"])
            self.assertIn("could not resolve host", log.read_text(encoding="utf-8"))
            self.assertNotIn("=k", log.read_text(encoding="utf-8"))

    def test_reap(self):
        _, rented = self.rent(hours=1)
        self.assertEqual(self.ok("reap")["would_destroy"], [])
        self.clock.now += 2 * HOUR
        self.assertEqual(self.ok("reap")["would_destroy"], [rented["instance_id"]])
        self.assertEqual(self.ok("reap", {"confirm": True})["destroyed"], [rented["instance_id"]])


class KeyTests(Base):
    def test_key_never_leaves_in_output_or_state(self):
        _, rented = self.rent()
        texts = [json.dumps(self.ok(name)) for name in ("account", "instances", "list_recipes")]
        texts.append(json.dumps(self.ok("search_offers")))
        for path in Path(self.environ["VAST_STATE_DIR"]).iterdir():
            texts.append(path.read_text(encoding="utf-8"))
        joined = "\n".join(texts)
        self.assertNotIn(FAKE_KEY, joined)
        self.assertNotIn("PRIVATE KEY MATERIAL", joined)
        self.assertNotIn("someone@example.com", joined)
        self.assertTrue(all(r["auth"] == "Bearer " + FAKE_KEY for r in self.fake.requests))

    def test_no_key(self):
        environ = {k: v for k, v in self.environ.items() if k != "VAST_API_KEY"}
        context = server.make_context(environ, clock=self.clock)
        self.context = context
        self.assertEqual(self.ok("account")["key"], "not set")
        self.refused("search_offers", {}, "no_key")

    def test_key_sources(self):
        keys = self.root / "keys.env"
        keys.write_text("OTHER=1\nVAST_API_KEY=from-file-value\n")
        self.assertEqual(vast_api.api_key({"VAST_KEYS_FILE": str(keys), "HOME": str(self.root)}), "from-file-value")
        self.assertEqual(vast_api.api_key({"VAST_KEYS_FILE": "~/keys.env", "HOME": str(self.root)}), "from-file-value")
        cli = self.root / "home" / ".config" / "vastai"
        cli.mkdir(parents=True)
        (cli / "vast_api_key").write_text("from-cli\n")
        self.assertEqual(vast_api.api_key({"HOME": str(self.root / "home")}), "from-cli")
        self.assertEqual(vast_api.api_key({"VAST_API_KEY": "your-key-here", "HOME": str(self.root / "home")}), "from-cli")

    def test_base_url_must_be_https_or_local(self):
        with self.assertRaises(vast_api.VastError):
            vast_api.base_url({"VAST_BASE_URL": "http://example.com/api"})
        self.assertEqual(vast_api.base_url({}), vast_api.DEFAULT_BASE_URL)


class RecipeTests(Base):
    def test_injection_stays_literal(self):
        recipes = self.context.recipes
        command, background = remote_mod.render(
            "blender_script", {"script": "assemble.py", "args": ["--layout", "x; rm -rf /", "{script}"]}, recipes)
        self.assertTrue(background)
        self.assertIn("'x; rm -rf /'", command)
        self.assertIn("'{script}'", command)
        self.assertIn("/workspace/job/assemble.py", command)

    def test_paths_cannot_climb(self):
        for bad in ("../etc/passwd", "/etc/passwd", "a/../../b", "a b"):
            with self.assertRaises(vast_api.VastError):
                remote_mod.render("blender_render", {"blend": bad, "output": "out/f_####"}, self.context.recipes)

    def test_unknown_and_missing_params(self):
        with self.assertRaises(vast_api.VastError):
            remote_mod.render("gpu_info", {"x": 1}, self.context.recipes)
        with self.assertRaises(vast_api.VastError):
            remote_mod.render("comfy_install_node", {"repo": "https://github.com/a/b"}, self.context.recipes)
        with self.assertRaises(vast_api.VastError):
            remote_mod.render("comfy_install_node", {"repo": "https://evil.example/a/b", "name": "n", "ref": "main"},
                              self.context.recipes)

    def test_every_recipe_names_a_known_environment(self):
        recipes = self.context.recipes
        for name, recipe in recipes["recipes"].items():
            self.assertIn(recipe.get("environment", "base"), recipes["environments"], name)

    def test_run_recipe_foreground_and_background(self):
        _, rented = self.rent()
        result = self.ok("run_recipe", {"instance_id": rented["instance_id"], "recipe": "gpu_info"})
        self.assertEqual(result["exit_code"], 0)
        argv = self.run.calls[-1]
        self.assertIn("BatchMode=yes", argv)
        self.assertIn("StrictHostKeyChecking=accept-new", argv)
        self.assertTrue(any(a.startswith("UserKnownHostsFile=") for a in argv))
        started = self.ok("run_recipe", {"instance_id": rented["instance_id"], "recipe": "blender_render",
                                         "arguments": {"blend": "scene.blend", "output": "render/f_####"}})
        self.assertRegex(started["job_id"], r"^j_[0-9a-f]{8}$")
        self.assertIn("setsid nohup bash -c", self.run.calls[-1][-1])
        self.assertIn("2>&1 < /dev/null &", self.run.calls[-1][-1])
        self.assertTrue(all(s is subprocess.DEVNULL for s in self.run.stdins))
        self.run.answer = (0, "STATE done 0\nSaved: render/f_0001.png\n", "")
        status = self.ok("job_status", {"instance_id": rented["instance_id"], "job_id": started["job_id"]})
        self.assertEqual(status["state"], "done")
        self.assertEqual(status["exit_code"], 0)

    def test_background_start_that_hangs_still_returns_the_job_id(self):
        _, rented = self.rent()
        self.run.hang = True
        started = self.ok("run_recipe", {"instance_id": rented["instance_id"], "recipe": "blender_script",
                                         "arguments": {"script": "driver.py"}})
        self.assertRegex(started["job_id"], r"^j_[0-9a-f]{8}$")
        self.assertFalse(started["start_confirmed"])
        self.assertIn(started["job_id"], self.run.calls[-1][-1])
        # a foreground command that hangs is still a timeout
        self.refused("run_recipe", {"instance_id": rented["instance_id"], "recipe": "gpu_info"}, "timeout")

    def test_wrong_environment_refused(self):
        _, rented = self.rent(environment="base")
        self.refused("run_recipe", {"instance_id": rented["instance_id"], "recipe": "comfy_start"}, "wrong_environment")

    def test_run_shell_needs_confirm(self):
        _, rented = self.rent()
        before = len(self.run.calls)
        dry = self.ok("run_shell", {"instance_id": rented["instance_id"], "command": "ls"})
        self.assertTrue(dry["dry_run"])
        self.assertEqual(len(self.run.calls), before)
        self.ok("run_shell", {"instance_id": rented["instance_id"], "command": "ls", "confirm": True})
        events = (Path(self.environ["VAST_STATE_DIR"]) / "events.jsonl").read_text()
        self.assertIn('"command": "ls"', events)


class FileAndTunnelTests(Base):
    def test_upload_download_stay_in_work_dir(self):
        _, rented = self.rent()
        (self.root / "work" / "scene.blend").write_bytes(b"blend")
        up = self.ok("upload", {"instance_id": rented["instance_id"], "local": "scene.blend", "remote": "scene.blend"})
        self.assertEqual(len(up["sha256"]), 64)
        self.refused("upload", {"instance_id": rented["instance_id"], "local": "../home/.ssh/id_ed25519",
                                "remote": "k"}, "outside_work_dir")
        self.refused("download", {"instance_id": rented["instance_id"], "remote": "../../root/x", "local": "x"},
                     "bad_path")
        down = self.ok("download", {"instance_id": rented["instance_id"], "remote": "render/f_0001.png",
                                    "local": "out/f_0001.png"})
        self.assertEqual(down["bytes"], len(b"rendered bytes"))

    def test_tunnel_open_close(self):
        _, rented = self.rent(environment="comfy")
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            free_port = probe.getsockname()[1]
        opened = self.ok("tunnel", {"action": "open", "instance_id": rented["instance_id"], "local_port": free_port})
        self.assertEqual(opened["local"], f"http://127.0.0.1:{free_port}")
        self.assertIn(f"127.0.0.1:{free_port}:127.0.0.1:8188", FakePopen.last)
        self.refused("tunnel", {"action": "open", "instance_id": rented["instance_id"], "local_port": free_port},
                     "port_taken")
        self.assertIn(str(free_port), self.ok("tunnel", {"action": "list"})["tunnels"])
        self.assertTrue(self.ok("tunnel", {"action": "close", "local_port": free_port})["closed"])
        self.assertEqual(self.ok("tunnel", {"action": "list"})["tunnels"], {})


class ExtendTests(Base):
    def test_extend_is_a_dry_run_without_confirm(self):
        _, rented = self.rent(hours=2)
        dry = self.ok("extend", {"instance_id": rented["instance_id"], "hours": 3})
        self.assertTrue(dry["dry_run"])
        self.assertEqual(dry["added_cost_usd"], 0.75)
        self.assertEqual(self.context.ledger.rental(rented["instance_id"])["cap_hours"], 2)

    def test_extend_moves_deadline_and_reserves(self):
        _, rented = self.rent(hours=2)
        before = self.context.ledger.rental(rented["instance_id"])["deadline"]
        self.run.answer = (0, "EXTENDED", "")
        done = self.ok("extend", {"instance_id": rented["instance_id"], "hours": 10, "confirm": True})
        row = self.context.ledger.rental(rented["instance_id"])
        self.assertAlmostEqual(row["deadline"], before + 10 * HOUR)
        self.assertEqual(row["cap_hours"], 12)
        self.assertEqual(done["budget"]["remaining_usd"], 197)   # 12 h x $0.25 reserved
        command = self.run.calls[-1][-1]
        self.assertIn(str(int(2 * HOUR)), command)                # the old watchdog is matched by its length
        self.assertIn(f"sleep {int(12 * HOUR)}", command)         # the new one runs to the new deadline
        self.assertNotIn(FAKE_KEY, command)

    def test_extend_failure_changes_nothing(self):
        _, rented = self.rent(hours=2)
        self.run.answer = (3, "NO_WATCHDOG", "")
        self.refused("extend", {"instance_id": rented["instance_id"], "hours": 1, "confirm": True}, "extend_failed")
        self.assertEqual(self.context.ledger.rental(rented["instance_id"])["cap_hours"], 2)

    def test_extend_over_budget_refused(self):
        _, rented = self.rent(offer_id=202, hours=100, environment="base")
        self.refused("extend", {"instance_id": rented["instance_id"], "hours": 70}, "budget_spent")


class LimitsFileTests(unittest.TestCase):
    def test_limits_are_the_authors(self):
        limits = ledger_mod.load_limits()
        self.assertEqual(limits["window_days"], 14)
        self.assertEqual(limits["budget_usd"], 200)
        self.assertEqual([b["max_dph"] for b in limits["bands"]], [1.0, 1.5, 2.5, 5.0, 10.0])


if __name__ == "__main__":
    unittest.main()
