"""Get ComfyUI running on a Vast.ai instance you already rent, local-only and free-only.

    python comfy_up.py status    ID
    python comfy_up.py bootstrap ID [--ref TAG] [--confirm]
    python comfy_up.py nodes     ID [--set video ...] [--confirm]
    python comfy_up.py models    ID [--set video|image|audio|3d|text|all] [--confirm]
    python comfy_up.py up        ID [--port 8188] [--confirm]
    python comfy_up.py down      ID [--port 8188] [--confirm]

It drives the owner's vast MCP server over stdio (server/server.py), so the ledger and the rule that
every command on the box needs confirm=true still apply. Without --confirm each subcommand is a dry
run: it prints the exact shell it would run on the box and runs nothing there. It never rents,
stops or destroys anything. VAST_API_KEY is inherited from the environment and never read or printed.

Free and local: ComfyUI listens on 127.0.0.1 on the box (with --disable-api-nodes when this build has
it), is reached through the plugin's ssh tunnel on 127.0.0.1 here, and only open-weight files from
huggingface.co and custom nodes from github.com in comfy_models.json are fetched. Each URL and repo is
checked (HEAD / git ls-remote) before it is used; one that does not answer is refused.

Exit codes: 0 done (or a dry run), 1 refused or failed, 2 usage error.
"""

import argparse
import json
import os
import shlex
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE.parent / "server" / "server.py"
MANIFEST = HERE.parent / "comfy_models.json"
ROOT = "/workspace"
VENV = f"{ROOT}/comfy-venv"
COMFY = f"{ROOT}/ComfyUI"
JOBS = f"{ROOT}/job"
HF = "https://huggingface.co/"
GH = "https://github.com/"
MIN_BOOTSTRAP_GB = 14


class Refused(Exception):
    pass


# ── talking to the vast server ───────────────────────────────────────────────

class Server:
    """One tool call per server process, JSON-RPC over stdio."""

    def __init__(self, server_path=SERVER):
        self.server_path = str(server_path)

    def call(self, tool, arguments):
        proc = subprocess.Popen([sys.executable, "-I", self.server_path], stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=dict(os.environ),
                                text=True, encoding="utf-8")
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                        "clientInfo": {"name": "comfy_up", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": tool, "arguments": arguments}},
        ]
        for message in messages:
            proc.stdin.write(json.dumps(message) + "\n")
            proc.stdin.flush()
        answer = None
        for line in proc.stdout:
            try:
                parsed = json.loads(line)
            except ValueError:
                continue
            if parsed.get("id") == 2:
                answer = parsed
                break
        proc.stdin.close()
        try:
            proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            proc.kill()
        if answer is None:
            raise Refused(f"the vast server gave no answer to {tool}")
        result = answer.get("result") or {}
        text = "".join(part.get("text", "") for part in result.get("content", []))
        try:
            body = json.loads(text)
        except ValueError:
            body = {"text": text}
        if result.get("isError") or "error" in answer:
            raise Refused(f"{tool}: {body.get('message') or body.get('error') or text or answer.get('error')}")
        return body


# ── the shell that runs on the box ───────────────────────────────────────────

def bootstrap_script(ref):
    """Installs ComfyUI, a CUDA-matched PyTorch and its requirements. Idempotent; each step is skipped if done."""
    clone_ref = shlex.quote(ref) if ref else ""
    return f"""set -e
mkdir -p {JOBS}/logs
rm -f {JOBS}/.comfy-failed
trap 'touch {JOBS}/.comfy-failed' ERR
free=$(df -BG --output=avail {ROOT} | tail -1 | tr -dc 0-9)
[ "$free" -ge {MIN_BOOTSTRAP_GB} ] || {{ echo "only ${{free}} GB free on {ROOT}, need {MIN_BOOTSTRAP_GB}"; false; }}
command -v git >/dev/null && command -v ffmpeg >/dev/null || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git wget curl ffmpeg libgl1 libglib2.0-0 python3-pip build-essential)
command -v uv >/dev/null || python3 -m pip install -q uv
[ -x {VENV}/bin/python ] || uv venv --python 3.12 {VENV}
drv=$(nvidia-smi | sed -n 's/.*CUDA Version: \\([0-9]*\\)\\.\\([0-9]*\\).*/\\1\\2/p' | head -1)
if [ "${{drv:-0}}" -ge 128 ]; then idx=cu128; elif [ "${{drv:-0}}" -ge 126 ]; then idx=cu126; else idx=cu124; fi
echo "driver CUDA $drv -> torch index $idx"
{VENV}/bin/python -c 'import torch' 2>/dev/null || uv pip install --python {VENV}/bin/python torch torchvision torchaudio --index-url https://download.pytorch.org/whl/$idx
if [ ! -d {COMFY}/.git ]; then
  tag={clone_ref}
  [ -n "$tag" ] || tag=$(git ls-remote --tags --refs {GH}comfyanonymous/ComfyUI.git 'v*' | sed 's#.*refs/tags/##' | sort -V | tail -1)
  echo "ComfyUI $tag"
  git clone --depth 1 --branch "$tag" {GH}comfyanonymous/ComfyUI.git {COMFY}
fi
uv pip install --python {VENV}/bin/python -r {COMFY}/requirements.txt
{VENV}/bin/python -c 'import torch; print("torch", torch.__version__, "cuda", torch.cuda.is_available())'
(cd {COMFY} && git describe --tags --always) > {JOBS}/comfy-version.txt
touch {JOBS}/.comfy-ready
echo BOOTSTRAP DONE
"""


def node_script(name, repo, commit):
    quoted_name = shlex.quote(name)
    return (f"set -e; cd {COMFY}/custom_nodes && [ -d {quoted_name} ] || git clone {shlex.quote(repo)} {quoted_name}; "
            f"cd {quoted_name} && git fetch -q origin {commit} 2>/dev/null; git checkout -q {commit}; "
            f"if [ -f requirements.txt ]; then uv pip install --python {VENV}/bin/python -r requirements.txt; fi; "
            f"echo {quoted_name} {commit} >> {JOBS}/comfy-nodes.lock")


def model_script(folder, filename, url):
    target = f"{COMFY}/models/{folder}/{filename}"
    return (f"mkdir -p {COMFY}/models/{folder} && [ -s {shlex.quote(target)} ] || "
            f"((command -v aria2c >/dev/null || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq aria2)) && "
            f"pkill -f {shlex.quote('-O ' + target + '.part')} ; "
            f"aria2c -q -c -x 16 -s 16 -k 8M --file-allocation=none -d {COMFY}/models/{folder} -o {shlex.quote(filename + '.part')} {shlex.quote(url)} "
            f"&& mv {shlex.quote(target + '.part')} {shlex.quote(target)})")


def start_script(port):
    return (f"cd {COMFY} && if pgrep -f 'ComfyUI/main.py|^python.* main.py --listen' >/dev/null && [ -f {JOBS}/comfy.pid ] && kill -0 $(cat {JOBS}/comfy.pid) 2>/dev/null; "
            f"then echo already-running; else "
            f"extra=''; {VENV}/bin/python main.py --help 2>/dev/null | grep -q -- --disable-api-nodes && extra='--disable-api-nodes'; "
            f"setsid nohup {VENV}/bin/python main.py --listen 127.0.0.1 --port {int(port)} $extra "
            f"> {JOBS}/logs/comfy.log 2>&1 < /dev/null & echo $! > {JOBS}/comfy.pid; echo started; fi")


def stop_script():
    return (f"if [ -f {JOBS}/comfy.pid ] && kill -0 $(cat {JOBS}/comfy.pid) 2>/dev/null; "
            f"then kill $(cat {JOBS}/comfy.pid); rm -f {JOBS}/comfy.pid; echo stopped; else echo not-running; fi")


STATUS_SCRIPT = (f"ls -1A {JOBS} 2>/dev/null | grep -E '^[.]comfy-(ready|failed)$' || echo 'comfy not bootstrapped'; "
                 f"cat {JOBS}/comfy-version.txt 2>/dev/null; "
                 f"if [ -f {JOBS}/comfy.pid ] && kill -0 $(cat {JOBS}/comfy.pid) 2>/dev/null; then echo 'comfy: running'; else echo 'comfy: not running'; fi; "
                 f"df -BG --output=avail {ROOT} | tail -1 | sed 's/^ */free GB: /'; "
                 f"nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader; "
                 f"pgrep -a blender | head -3 | sed 's/^/blender running: /'; "
                 f"ls {COMFY}/custom_nodes 2>/dev/null | grep -v -e '^__pycache__' -e '^example_node' -e '^websocket_image_save' | sed 's/^/node: /'; "
                 f"find {COMFY}/models -type f -size +1M 2>/dev/null | sed 's#.*/models/#model: #'")


# ── free local checks ────────────────────────────────────────────────────────

def check_url(url, opener=urllib.request.urlopen):
    """HEAD a Hugging Face URL. Returns the size in bytes, or raises Refused."""
    if not url.startswith(HF):
        raise Refused(f"only {HF} downloads are allowed: {url}")
    request = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "comfy_up"})
    try:
        with opener(request, timeout=30) as response:
            return int(response.headers.get("Content-Length") or 0)
    except urllib.error.HTTPError as exc:
        hint = " (gated or needs a licence click: not free-local, skipped)" if exc.code in (401, 403) else ""
        raise Refused(f"{url} answered {exc.code}{hint}")
    except (urllib.error.URLError, OSError) as exc:
        raise Refused(f"{url} did not answer: {exc}")


def resolve_commit(repo, run=subprocess.run):
    """The current commit of a GitHub repo's default branch, by git ls-remote. Pins what gets installed."""
    if not repo.startswith(GH):
        raise Refused(f"only {GH} custom nodes are allowed: {repo}")
    done = run(["git", "ls-remote", repo, "HEAD"], capture_output=True, text=True, timeout=60)
    sha = (done.stdout.split() or [""])[0]
    if done.returncode != 0 or len(sha) != 40:
        raise Refused(f"{repo} did not answer git ls-remote")
    return sha


def comfy_stats(port, opener=urllib.request.urlopen):
    try:
        with opener(f"http://127.0.0.1:{int(port)}/system_stats", timeout=5) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return None


# ── the commands ─────────────────────────────────────────────────────────────

class App:
    def __init__(self, server, manifest, confirm, out=print, check=check_url, resolve=resolve_commit,
                 stats=comfy_stats, sleep=time.sleep):
        self.server, self.manifest, self.confirm, self.out = server, manifest, confirm, out
        self.check, self.resolve, self.stats, self.sleep = check, resolve, stats, sleep

    # one command on the box: a dry run prints it, --confirm runs it
    def shell(self, instance, command, background=False, timeout=300, label=""):
        if not self.confirm:
            self.out(f"[dry run] {label or 'on the box'}:\n{command}\n")
            return None
        return self.server.call("run_shell", {"instance_id": instance, "command": command, "background": background,
                                              "timeout_seconds": timeout, "confirm": True})

    def wait_job(self, instance, job_id, limit_s, label):
        deadline = time.monotonic() + limit_s
        seen = ""
        while time.monotonic() < deadline:
            status = self.server.call("job_status", {"instance_id": instance, "job_id": job_id, "lines": 8})
            tail = status.get("log_tail", "")
            if tail != seen:
                self.out(tail)
                seen = tail
            if status.get("state") == "done":
                if status.get("exit_code") not in (0, "0"):
                    raise Refused(f"{label} failed (exit {status.get('exit_code')}); last log:\n{tail}")
                return
            if status.get("state") == "unknown":
                raise Refused(f"{label}: the job is neither running nor finished; last log:\n{tail}")
            self.sleep(10)
        raise Refused(f"{label} did not finish in {limit_s} s; job_status says where it is ({job_id})")

    def run_job(self, instance, command, limit_s, label):
        started = self.shell(instance, command, background=True, label=label)
        if started is None:
            return
        self.wait_job(instance, started["job_id"], limit_s, label)

    def status(self, instance):
        result = self.shell(instance, STATUS_SCRIPT, label="status (read-only)")
        if result:
            self.out(result.get("stdout_tail", ""))

    def bootstrap(self, instance, ref):
        self.run_job(instance, bootstrap_script(ref), 3600, "bootstrap ComfyUI")
        if self.confirm:
            self.out("ComfyUI is installed. Next: nodes, models, up.")

    def chosen_sets(self, names):
        sets = self.manifest["sets"]
        picked = list(sets) if not names or "all" in names else names
        for name in picked:
            if name not in sets:
                raise Refused(f"no set {name}; sets are {', '.join(sets)} or all")
        return picked

    def nodes(self, instance, names):
        wanted = []
        for name in self.chosen_sets(names):
            wanted += [n for n in self.manifest["sets"][name]["nodes"] if n not in wanted]
        if not wanted:
            self.out("no custom nodes needed for these sets")
            return
        for node in wanted:
            repo = self.manifest["nodes"][node]["repo"]
            commit = self.resolve(repo)
            self.out(f"node {node}: {repo} @ {commit[:12]}")
            self.run_job(instance, node_script(node, repo, commit), 900, f"install node {node}")

    def free_gb(self, instance):
        if not self.confirm:
            return None
        result = self.server.call("run_shell", {"instance_id": instance, "confirm": True, "timeout_seconds": 60,
                                                "command": f"df -BG --output=avail {ROOT} | tail -1 | tr -dc 0-9"})
        digits = (result.get("stdout_tail") or "").strip()
        return int(digits) if digits.isdigit() else None

    def models(self, instance, names):
        plan, skipped, total = [], [], 0.0
        for name in self.chosen_sets(names):
            entry = self.manifest["sets"][name]
            if entry.get("note"):
                self.out(f"[{name}] {entry['note']}")
            for model in entry["models"]:
                if not model["url"]:
                    skipped.append(f"{name}/{model['file']}: no known source")
                    continue
                try:
                    size = self.check(model["url"])
                except Refused as exc:
                    skipped.append(f"{name}/{model['file']}: {exc}")
                    continue
                gb = size / 1e9 if size else float(model.get("gb") or 0)
                total += gb
                plan.append((model, gb))
        for model, gb in plan:
            self.out(f"model {model['folder']}/{model['file']}  {gb:.1f} GB")
        for line in skipped:
            self.out(f"skipped {line}")
        self.out(f"total to fetch: {total:.1f} GB")
        free = self.free_gb(instance)
        if free is not None:
            self.out(f"free on the box: {free} GB")
            if total + 2 > free:
                raise Refused(f"{total:.1f} GB of models do not fit in {free} GB free; pick a smaller --set "
                              "(the plugin cannot grow a rented disk)")
        for model, _ in plan:
            self.run_job(instance, model_script(model["folder"], model["file"], model["url"]), 3600,
                         f"fetch {model['file']}")

    def up(self, instance, port):
        if self.stats(port):
            self.out(f"ComfyUI already answers on 127.0.0.1:{port}")
            self.out(f"COMFY_URL=http://127.0.0.1:{port}")
            return
        started = self.shell(instance, start_script(port), label="start ComfyUI")
        if started is None:
            self.out(f"[dry run] then: tunnel open 127.0.0.1:{port} -> box:{port}, wait for /system_stats")
            return
        try:
            self.server.call("tunnel", {"action": "open", "instance_id": instance, "local_port": port, "remote_port": port})
        except Refused as exc:
            if "already open" not in str(exc):
                raise
        for _ in range(60):
            stats = self.stats(port)
            if stats:
                devices = ", ".join(d.get("name", "?") for d in stats.get("devices", []))
                self.out(f"ComfyUI is up (version {stats.get('system', {}).get('comfyui_version', '?')}) on {devices}")
                self.out(f"COMFY_URL=http://127.0.0.1:{port}")
                self.out("Destroy the instance when you are done with it; stopping ComfyUI does not stop billing.")
                return
            self.sleep(5)
        raise Refused("ComfyUI did not answer in 5 minutes; read the box's logs/comfy.log with status or run_shell")

    def down(self, instance, port):
        if self.confirm:
            try:
                self.server.call("tunnel", {"action": "close", "local_port": port})
            except Refused as exc:
                self.out(f"tunnel: {exc}")
        result = self.shell(instance, stop_script(), label="stop ComfyUI")
        if result:
            self.out(result.get("stdout_tail", ""))
            self.out("Billing continues until the instance is destroyed; that is a separate call that needs your yes.")


def build_parser():
    parser = argparse.ArgumentParser(prog="comfy_up", description=__doc__.split("\n\n")[0])
    parser.add_argument("command", choices=["status", "bootstrap", "nodes", "models", "up", "down"])
    parser.add_argument("instance_id", type=int)
    parser.add_argument("--set", dest="sets", nargs="+", default=[])
    parser.add_argument("--ref", default="", help="ComfyUI tag or branch (default: the latest release tag)")
    parser.add_argument("--port", type=int, default=8188)
    parser.add_argument("--confirm", action="store_true", help="really run on the box; without it, a dry run")
    return parser


def main(argv=None, server=None, **hooks):
    args = build_parser().parse_args(argv)
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    app = App(server or Server(), manifest, args.confirm, **hooks)
    try:
        if args.command == "status":
            app.status(args.instance_id)
        elif args.command == "bootstrap":
            app.bootstrap(args.instance_id, args.ref)
        elif args.command == "nodes":
            app.nodes(args.instance_id, args.sets)
        elif args.command == "models":
            app.models(args.instance_id, args.sets)
        elif args.command == "up":
            app.up(args.instance_id, args.port)
        else:
            app.down(args.instance_id, args.port)
    except Refused as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
