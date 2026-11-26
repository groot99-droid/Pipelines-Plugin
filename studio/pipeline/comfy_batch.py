"""Build many image-to-3D props through comfy_client.py, one after another, resumable, with a per-game ledger.

The batch that built 459 esc-ZINE99 props on a rented RTX 5090 (2026-11-21 to 23), made reusable. Every
lesson from that run is in the code: a server that stops answering is waited for and never recorded as a
model failure; a truncated download of a finished model is retried; a GPU out-of-memory is named as such;
no new model starts within --margin seconds of the rental's deadline; and `finalize` records what was not
built without touching any image.

    python comfy_batch.py run --root REPO --requests reqs.json [--requests more.json] --stop-epoch EPOCH
                              [--port 8188] [--shard 0 --shards 1] [--only id,id] [--skip skip.json] --confirm
    python comfy_batch.py finalize --root REPO --requests reqs.json [...]   # adds not_built entries
    python comfy_batch.py status   --root REPO

A request is {"game", "id", "name", "image" (path under --root), "size_m": [x, y, z]} with optional
"priority" (lower first), "image_ready" (false skips it) and "image_record" (the path to write in the
ledger instead of "image"). `run` without --confirm prints what it would build and sends nothing.

Run one batch per ComfyUI server, and no more than two servers on one 32 GB GPU (see the vast plugin's
skills/vast-gpu/references/comfy-batch.md). Stdlib only.
"""
import argparse
import datetime
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
CLIENT = HERE / "comfy_client.py"
POSTFIX = HERE / "bpy" / "prop_postfix.py"
LEDGER = "games/{game}/assets/models.json"
OUT = "build/models/{game}/{id}.glb"
TOOL = "ComfyUI, core Trellis 2 nodes"

SERVER_DOWN = ("actively refused", "did not answer", "Start ComfyUI", "Connection refused",
               "RemoteDisconnected", "ConnectionResetError")
DOWNLOAD = ("is done on the server", "IncompleteRead", "truncated", "Content-Length")
OOM = ("out of memory", "OutOfMemory", "CUDA error: out of memory", "Allocation on device")


def classify(text):
    """What a failed client run means: server_down (wait, never a model failure), download (retry), oom, other."""
    for kind, marks in (("download", DOWNLOAD), ("oom", OOM), ("server_down", SERVER_DOWN)):
        if any(m.lower() in text.lower() for m in marks):
            return kind
    return "other"


def load_requests(paths):
    reqs = []
    for p in paths:
        data = json.loads(Path(p).read_text(encoding="utf-8"))
        reqs += data.get("requests", data) if isinstance(data, dict) else data
    seen, out = set(), []
    for r in sorted(reqs, key=lambda r: (r.get("priority", 50), r["game"], r["id"])):
        if (r["game"], r["id"]) not in seen:
            seen.add((r["game"], r["id"]))
            out.append(r)
    return out


class Ledgers:
    def __init__(self, root, template=LEDGER):
        self.root, self.template = Path(root), template

    def path(self, game):
        return self.root / self.template.format(game=game)

    def load(self, game):
        p = self.path(game)
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"tool": TOOL, "models": []}

    def ids(self, game):
        return {m["id"] for m in self.load(game)["models"]}

    def record(self, game, entry):
        """Replace the entry with the same id, under a lock file so parallel batches cannot lose a write."""
        p = self.path(game)
        p.parent.mkdir(parents=True, exist_ok=True)
        lock = p.with_suffix(".lock")
        for _ in range(600):
            try:
                os.close(os.open(lock, os.O_CREAT | os.O_EXCL))
                break
            except FileExistsError:
                time.sleep(0.1)
        try:
            data = self.load(game)
            data["models"] = sorted([m for m in data["models"] if m["id"] != entry["id"]] + [entry], key=lambda m: m["id"])
            p.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        finally:
            try:
                os.remove(lock)
            except OSError:
                pass

    def games(self):
        base = self.template.split("{game}")[0]
        return sorted(p.name for p in (self.root / base).iterdir() if p.is_dir() and self.path(p.name).exists()) \
            if (self.root / base).is_dir() else []


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def client_run(image, raw_dir, port, timeout):
    env = dict(os.environ, COMFY_URL=f"http://127.0.0.1:{port}", PYTHONIOENCODING="utf-8")
    p = subprocess.run([sys.executable, str(CLIENT), "run", "--image", str(image), "--out", str(raw_dir),
                        "--engine", "trellis2", "--seed", "1", "--timeout", str(timeout), "--confirm"],
                       capture_output=True, text=True, env=env, encoding="utf-8", errors="replace")
    return p.returncode, p.stdout + p.stderr


def cmd_run(a):
    led = Ledgers(a.root, a.ledger)
    only = set(filter(None, (a.only or "").split(",")))
    skip = json.loads(Path(a.skip).read_text(encoding="utf-8")) if a.skip else {}
    todo = []
    for i, r in enumerate(load_requests(a.requests)):
        if (only and r["id"] not in only) or (not only and i % a.shards != a.shard):
            continue
        if r["id"] in led.ids(r["game"]) or r.get("image_ready") is False:
            continue
        todo.append(r)
    if not a.confirm:
        for r in todo:
            print("would build", r["game"], r["id"], "(skipped: " + skip[r["id"]] + ")" if r["id"] in skip else "")
        print(len(todo), "to build; dry run, nothing was sent. Add --confirm to run it.")
        return 0
    today = datetime.date.today().isoformat()
    for r in todo:
        game, rid = r["game"], r["id"]
        base = {"id": rid, "name": r["name"], "date": today}
        if rid in skip:
            led.record(game, {**base, "status": "skipped", "problems": [skip[rid]]})
            continue
        if time.time() > a.stop_epoch - a.margin:
            log("stop: too close to the rental deadline")
            break
        image = Path(a.root) / r["image"]
        raw_dir = Path(a.root) / Path(a.out.format(game=game, id=rid)).parent / "raw" / rid
        raw_dir.mkdir(parents=True, exist_ok=True)
        out = Path(a.root) / a.out.format(game=game, id=rid)
        entry = {**base, "tool": TOOL + " + Blender decimate/scale", "seed": 1,
                 "image": r.get("image_record", r["image"]),
                 "image_sha256": hashlib.sha256(image.read_bytes()).hexdigest(),
                 "output": a.out.format(game=game, id=rid)}
        t0 = time.time()
        code, text = client_run(image, raw_dir, a.port, a.timeout)
        waits = retries = 0
        while code != 0:
            kind = classify(text)
            if kind == "server_down" and waits < a.max_waits:
                waits += 1
                log("server not answering on", a.port, "- waiting; try", waits)
                time.sleep(60)
            elif kind == "download" and retries < 2:
                retries += 1
                log("download cut off, retrying", game, rid)
            else:
                break
            code, text = client_run(image, raw_dir, a.port, a.timeout)
        if code != 0 and classify(text) == "server_down":
            log("stop: server on", a.port, "stayed down; nothing recorded for", rid)
            break
        raws = sorted(raw_dir.glob("*.glb"), key=lambda f: f.stat().st_mtime)
        if code != 0 or not raws:
            why = {"oom": "GPU out of memory (try it alone, or on a bigger GPU): ",
                   "download": "download kept failing: "}.get(classify(text), "comfy: ")
            led.record(game, {**entry, "status": "failed", "problems": [why + text.strip()[-400:]]})
            log("FAILED", game, rid, classify(text))
            continue
        stats = raw_dir / "stats.json"
        q = subprocess.run([a.blender, "-b", "--factory-startup", "--python", str(POSTFIX), "--", str(raws[-1]), str(out),
                            *[str(v) for v in r["size_m"]], str(stats), str(a.budget)],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        if q.returncode != 0 or not stats.exists():
            led.record(game, {**entry, "status": "failed", "problems": ["blender post-process: " + q.stderr.strip()[-300:]]})
            log("FAILED post", game, rid)
            continue
        s = json.loads(stats.read_text())
        led.record(game, {**entry, "status": "built", "triangles": s["triangles"], "triangles_raw": s["triangles_raw"],
                          "size_m_requested": r["size_m"], "dimensions_m": s["dimensions_m"], "problems": s["problems"],
                          "seconds": round(time.time() - t0)})
        log("built", game, rid, s["triangles"], s["dimensions_m"], f"{time.time() - t0:.0f}s")
    log("batch finished")
    return 0


def cmd_finalize(a):
    """Record every request with no ledger entry as not_built. Reads images only to hash them; never moves one."""
    led = Ledgers(a.root, a.ledger)
    added = 0
    for r in load_requests(a.requests):
        if r["id"] in led.ids(r["game"]):
            continue
        led.record(r["game"], {"id": r["id"], "name": r["name"], "date": datetime.date.today().isoformat(),
                               "status": "not_built", "image": r.get("image_record", r["image"]),
                               "size_m_requested": r["size_m"], "problems": [a.reason]})
        added += 1
    print("added", added, "not_built entries")
    return cmd_status(a)


def cmd_status(a):
    led = Ledgers(a.root, a.ledger)
    counts = {}
    for g in led.games():
        for m in led.load(g)["models"]:
            counts[m["status"]] = counts.get(m["status"], 0) + 1
    print(json.dumps(counts, sort_keys=True))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("run", "finalize", "status"):
        p = sub.add_parser(name)
        p.add_argument("--root", required=True)
        p.add_argument("--ledger", default=LEDGER)
        if name != "status":
            p.add_argument("--requests", action="append", required=True)
    r = sub.choices["run"]
    r.add_argument("--stop-epoch", type=float, required=True, help="the rental's deadline, as a Unix time")
    r.add_argument("--margin", type=int, default=900, help="start nothing this many seconds before the deadline")
    r.add_argument("--port", type=int, default=8188)
    r.add_argument("--shard", type=int, default=0)
    r.add_argument("--shards", type=int, default=1)
    r.add_argument("--only", help="comma-separated ids; ignores sharding")
    r.add_argument("--skip", help='JSON file {"id": "reason"}: recorded as skipped, not built')
    r.add_argument("--out", default=OUT)
    r.add_argument("--blender", default=os.environ.get("BLENDER", "blender"))
    r.add_argument("--budget", type=int, default=80000, help="triangle budget per prop")
    r.add_argument("--timeout", type=int, default=1500)
    r.add_argument("--max-waits", type=int, default=30, help="minutes to wait for a server that stopped answering")
    r.add_argument("--confirm", action="store_true")
    sub.choices["finalize"].add_argument("--reason", default="not built: the rented GPU ran out of time; "
                                         "the request is unchanged and can be built from this image")
    a = ap.parse_args(argv)
    return {"run": cmd_run, "finalize": cmd_finalize, "status": cmd_status}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
