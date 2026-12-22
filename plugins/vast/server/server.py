"""vast: an MCP server that rents Vast.ai GPUs and runs Blender, ComfyUI and other work on them.

Wire: JSON-RPC 2.0, one message per line on stdin and stdout (the stdio transport of the Model Context
Protocol). Logs go to stderr. Stdlib only; ssh and scp are the system's own OpenSSH.

Spending is guarded here, in the server, because nothing outside it can refuse a tool call:
  * `quote` prices an offer against the biweekly band budgets in limits.json and spends nothing;
  * `rent` needs a fresh, unused quote and confirm=true; without confirm it is a dry run;
  * every rental carries a deadline (the hours its band has left), an on-box watchdog that stops the
    instance at that deadline, and `reap` for anything that outlives it;
  * `run_shell`, `stop`, `destroy` and `reap` need confirm=true too;
  * every result carries a `spend` block: live rentals, $ so far, and the hours each band has left.

Environment:
  VAST_API_KEY     the key (or VAST_KEYS_FILE naming a NAME=value file that holds it)
  VAST_SSH_KEY     private key path, default ~/.ssh/id_ed25519 (only the .pub is sent)
  VAST_STATE_DIR   ledger and known_hosts, default ~/.vast-mcp
  VAST_WORK_DIR    the one local folder uploads come from and downloads go to, default ./vast-work
  VAST_BASE_URL    API base for tests (https, or http on localhost)

Usage: python server.py            serve on stdio
       python server.py --selftest run a handshake and tools/list in-process and exit
"""

from __future__ import annotations

import json
import math
import os
import re
import secrets
import shlex
import socket
import sys
import time
import traceback
from pathlib import Path
from typing import NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ledger as ledger_mod  # noqa: E402
import remote as remote_mod  # noqa: E402
from vast_api import VastAPI, VastError, has_key  # noqa: E402

SERVER_NAME = "vast"
SERVER_TITLE = "Vast.ai GPU"
SERVER_VERSION = "0.1.4"
PROTOCOL_VERSIONS = ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")
DEFAULT_PROTOCOL_VERSION = "2025-11-25"

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
MAX_LINE = 16 * 1024 * 1024

# The stop request is repeated every minute until the instance is gone, and every attempt is logged on the
# box: one silent failed request left a rental running 7.5 h past its deadline (2026-12-11).
WATCHDOG_LOG = "/var/log/vast-watchdog.log"
WATCHDOG = ("(sleep {seconds}; n=0; while :; do n=$((n+1)); "
            "curl -fsS -m 30 -X PUT -H \"Authorization: Bearer $CONTAINER_API_KEY\" "
            "-H 'Content-Type: application/json' -d '{{\"state\":\"stopped\"}}' "
            "\"https://console.vast.ai/api/v0/instances/$CONTAINER_ID/\" >>" + WATCHDOG_LOG + " 2>&1; "
            "echo \" stop attempt $n curl_exit=$? at $(date -u)\" >>" + WATCHDOG_LOG + "; "
            "sleep 60; done) >/dev/null 2>&1 &")
CURL_FIRST = ("command -v curl >/dev/null 2>&1 || (apt-get update -qq && "
              "DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl >/dev/null 2>&1)")
LABEL_PREFIX = "claude-vast-"
HOURS_PER_MONTH = 730.0
JOB_ID = re.compile(r"^j_[0-9a-f]{8}$")

INSTRUCTIONS = (
    "Rent Vast.ai GPUs and run Blender, ComfyUI and other work on them. Renting costs real money. "
    "The order is: account and search_offers (free) -> quote (free; prices an offer against the "
    "author's biweekly band budgets) -> show the author the quote -> rent with confirm=true only "
    "after the author says yes -> wait_ready -> upload, run_recipe, download -> destroy. "
    "Never pass confirm=true to rent, run_shell, stop, destroy or reap without the author's go-ahead "
    "for that call. Each result's `spend` block shows what is running and costing money; when work "
    "is done, destroy the instance. ComfyUI listens on the instance's localhost only: open a tunnel "
    "and point COMFY_URL at http://127.0.0.1:<port>."
)


class Tool(NamedTuple):
    name: str
    title: str
    description: str
    input_schema: dict
    handler: object
    read_only: bool = True
    spends: bool = False


class Context(NamedTuple):
    environ: dict
    ledger: object
    remote: object
    recipes: dict
    api_factory: object
    clock: object = time.time
    sleep: object = time.sleep
    log: object = None

    def api(self):
        return self.api_factory(self.environ)


def make_context(environ=None, clock=time.time, sleep=time.sleep, api_factory=None, runner=None,
                 popen=None, log=None):
    environ = dict(os.environ if environ is None else environ)
    folder = ledger_mod.state_dir(environ)
    ledger = ledger_mod.Ledger(folder, ledger_mod.load_limits(), clock=clock)
    kwargs = {}
    if runner is not None:
        kwargs["runner"] = runner
    if popen is not None:
        kwargs["popen"] = popen
    remote = remote_mod.Remote(environ, folder, **kwargs)
    return Context(environ=environ, ledger=ledger, remote=remote, recipes=remote_mod.load_recipes(),
                   api_factory=api_factory or (lambda env: VastAPI(env)), clock=clock, sleep=sleep,
                   log=log)


# ── helpers ──────────────────────────────────────────────────────────────────

def refuse(code, message, hint=None):
    raise VastError(code, message, hint)


def need_confirm(arguments, what, preview):
    if arguments.get("confirm") is not True:
        return {"dry_run": True, "nothing_done": True,
                "to_do_it": f"call again with confirm=true once the author has said yes to {what}",
                **preview}
    return None


def num(value, default=0.0):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


def trim_offer(offer):
    return {
        "offer_id": offer.get("id"),
        "gpu_name": offer.get("gpu_name"),
        "num_gpus": offer.get("num_gpus"),
        "gpu_ram_gb": round(num(offer.get("gpu_ram")) / 1024, 1),
        "dph_total": round(num(offer.get("dph_total")), 4),
        "reliability": round(num(offer.get("reliability2", offer.get("reliability"))), 4),
        "verified": verified(offer),
        "geolocation": offer.get("geolocation"),
        "cpu_ram_gb": round(num(offer.get("cpu_ram")) / 1024, 1),
        "disk_space_gb": round(num(offer.get("disk_space")), 1),
        "inet_down_mbps": round(num(offer.get("inet_down")), 1),
        "cuda_max_good": offer.get("cuda_max_good"),
    }


def verified(offer):
    """Vast's live offers carry `verification` ("verified" / "unverified"); `verified` came back null."""
    if offer.get("verification") is not None:
        return offer.get("verification") == "verified"
    return offer.get("verified")


def disk_dph(offer, disk_gb):
    """An estimate of what the disk adds per hour: Vast lists `storage_cost` in $/GB/month, and the
    listed dph_total did not include the disk asked for (live run, 2026-11-19). None when not listed."""
    cost = offer.get("storage_cost")
    if cost is None:
        return None
    return round(num(cost) * disk_gb / HOURS_PER_MONTH, 4)


def instance_or_refuse(context, instance_id):
    instance = context.api().instance(instance_id)
    if instance is None:
        refuse("no_instance", f"Vast has no instance {instance_id} on this account",
               "instances lists what is running")
    return instance


def running_instance(context, instance_id):
    instance = instance_or_refuse(context, instance_id)
    if instance.get("actual_status") != "running":
        refuse("not_running", f"instance {instance_id} is {instance.get('actual_status') or 'not running yet'}",
               "wait_ready polls until it is running")
    return instance


def onstart_script(environment, deadline_seconds):
    lines = ["#!/bin/bash", CURL_FIRST, WATCHDOG.format(seconds=int(deadline_seconds))]
    lines += environment.get("onstart", [])
    return "\n".join(lines) + "\n"


# ── tools ────────────────────────────────────────────────────────────────────

def t_account(arguments, context):
    if not has_key(context.environ):
        return {"key": "not set", "hint": "set VAST_API_KEY, or VAST_KEYS_FILE naming a file that holds it"}
    user = context.api().user()
    return {"key": "set", "balance_usd": round(num(user.get("balance")), 2),
            "credit_usd": round(num(user.get("credit")), 2)}


def t_list_recipes(arguments, context):
    recipes = context.recipes
    return {
        "job_dir": recipes["job_dir"],
        "environments": {name: {"description": env["description"], "image": env["image"],
                                "disk_gb": env["disk_gb"], "cuda": env.get("cuda")} for name, env in recipes["environments"].items()},
        "recipes": {name: {"description": r["description"], "environment": r.get("environment", "any"),
                           "background": bool(r.get("background")), "params": r.get("params", {})}
                    for name, r in recipes["recipes"].items()},
    }


def t_search_offers(arguments, context):
    top = context.ledger.limits["bands"][-1]["max_dph"]
    max_dph = min(num(arguments.get("max_dph"), top), top)
    query = {
        "rentable": {"eq": True},
        "rented": {"eq": False},
        "type": "on-demand",
        "num_gpus": {"eq": int(arguments.get("num_gpus", 1))},
        "dph_total": {"lte": max_dph},
        "reliability2": {"gte": num(arguments.get("min_reliability"), 0.98)},
        "order": [["dph_total", "asc"]],
        "limit": int(arguments.get("limit", 10)),
    }
    if arguments.get("verified", True):
        query["verified"] = {"eq": True}
    if arguments.get("gpu_name"):
        query["gpu_name"] = {"eq": arguments["gpu_name"]}
    if arguments.get("min_gpu_ram_gb"):
        query["gpu_ram"] = {"gte": num(arguments["min_gpu_ram_gb"]) * 1024}
    if arguments.get("min_disk_gb"):
        query["disk_space"] = {"gte": num(arguments["min_disk_gb"])}
    if arguments.get("geolocation"):
        query["geolocation"] = {"in": arguments["geolocation"]}
    if arguments.get("min_cuda"):
        query["cuda_max_good"] = {"gte": num(arguments["min_cuda"])}
    offers = [trim_offer(o) for o in context.api().search(query)]
    state = context.ledger.load()
    for offer in offers:
        band = context.ledger.band_for(offer["dph_total"])
        offer["hours_affordable"] = context.ledger.affordable_hours(offer["dph_total"], state) if band else 0.0
    return {"offers": offers, "max_dph_searched": max_dph}


def t_quote(arguments, context):
    environment_name = arguments["environment"]
    environment = context.recipes["environments"].get(environment_name)
    if environment is None:
        refuse("bad_environment", f"no environment named {environment_name}", "list_recipes shows them")
    offer = context.api().offer(arguments["offer_id"])
    if offer is None:
        refuse("offer_gone", f"offer {arguments['offer_id']} is no longer rentable", "search_offers again")
    dph = round(num(offer.get("dph_total")), 4)
    band = context.ledger.band_for(dph)
    if band is None:
        refuse("over_ceiling", f"${dph}/hr is above the highest band (${context.ledger.limits['bands'][-1]['max_dph']}/hr)",
               "choose a cheaper offer; the bands are in limits.json")
    remaining = context.ledger.affordable_hours(dph)
    if remaining <= 0.01:
        refuse("budget_spent", f"the ${context.ledger.limits['budget_usd']} budget has nothing left in this "
               f"{context.ledger.limits.get('window_days', 14)}-day window",
               "wait until earlier rentals leave the window, or end a live rental")
    hours = min(num(arguments["hours"]), remaining)
    disk = int(arguments.get("disk_gb") or environment["disk_gb"])
    quote = context.ledger.new_quote({
        "offer_id": int(offer["id"]), "dph": dph, "band": band["max_dph"], "environment": environment_name,
        "image": environment["image"], "disk_gb": disk, "cap_hours": round(hours, 3),
        "gpu_name": offer.get("gpu_name"), "num_gpus": offer.get("num_gpus"),
    })
    extra = disk_dph(offer, disk)
    dph_all = round(dph + (extra or 0.0), 4)
    warnings = []
    needs_cuda, has_cuda = environment.get("cuda"), offer.get("cuda_max_good")
    if needs_cuda and has_cuda is not None and num(has_cuda) < num(needs_cuda):
        warnings.append(f"this host lists CUDA up to {has_cuda} and the image needs {needs_cuda}: the GPU may "
                        f"not work in it; search_offers with min_cuda {needs_cuda} finds hosts that fit")
    return {
        "quote_id": quote["quote_id"], "expires_in_seconds": int(quote["expires"] - context.clock()),
        "offer": trim_offer(offer), "environment": environment_name, "image": environment["image"],
        "disk_gb": disk, "dph": dph, "disk_dph_estimate": extra, "dph_with_disk_estimate": dph_all,
        "band": f"<= ${band['max_dph']}/hr",
        "hours_affordable_before": remaining, "budget": context.ledger.budget(),
        "cap_hours": round(hours, 3),
        "capped": hours < num(arguments["hours"]),
        "worst_case_gpu_cost_usd": round(dph * hours, 2),
        "worst_case_cost_with_disk_usd": round(dph_all * hours, 2),
        "warnings": warnings,
        "note": "dph is Vast's listed hourly price, which does not include the disk asked for; "
                "dph_with_disk_estimate adds storage_cost for disk_gb and is an estimate (the band and the "
                "ledger use dph). Bandwidth is billed apart, and a stopped instance still bills its disk "
                "until destroyed. The on-box watchdog stops the instance at cap_hours.",
        "leaves_this_machine": ["the image name and the onstart script, to Vast and the host",
                                "your ssh public key, to Vast and the host",
                                "every file you upload, to the host"],
    }


def t_rent(arguments, context):
    try:
        state, quote = context.ledger.take_quote(arguments["quote_id"])
    except LookupError as exc:
        refuse("bad_quote", f"quote {arguments['quote_id']} is {exc.args[0]}", "make a new quote")
    preview = {"quote": {k: quote[k] for k in ("quote_id", "offer_id", "gpu_name", "dph", "cap_hours",
                                                "environment", "image", "disk_gb")},
               "worst_case_gpu_cost_usd": round(quote["dph"] * quote["cap_hours"], 2)}
    dry = need_confirm(arguments, "renting this offer", preview)
    if dry:
        return dry
    api = context.api()
    offer = api.offer(quote["offer_id"])
    if offer is None:
        refuse("offer_gone", f"offer {quote['offer_id']} was taken since the quote", "search_offers again")
    dph_now = num(offer.get("dph_total"))
    tolerance = num(context.ledger.limits.get("price_tolerance"), 0.02)
    if dph_now > quote["dph"] * (1 + tolerance):
        refuse("price_changed", f"the price rose from ${quote['dph']}/hr to ${dph_now}/hr", "quote again")
    band = context.ledger.band_for(quote["dph"])
    remaining = context.ledger.affordable_hours(quote["dph"])
    cap = min(quote["cap_hours"], remaining)
    if cap <= 0.01:
        refuse("budget_spent", "the budget ran out since the quote", "quote again")
    public = remote_mod.public_key(context.environ)
    environment = context.recipes["environments"][quote["environment"]]
    body = {"client_id": "me", "image": environment["image"], "disk": quote["disk_gb"],
            "runtype": "ssh", "label": LABEL_PREFIX + quote["quote_id"],
            "onstart": onstart_script(environment, cap * 3600)}
    reply = api.create(quote["offer_id"], body)
    instance_id = reply.get("new_contract") if isinstance(reply, dict) else None
    if not reply.get("success", instance_id is not None) or instance_id is None:
        refuse("rent_failed", "Vast did not create the instance: " + str(reply.get("msg") or reply)[:200])
    now = context.clock()
    state = context.ledger.load()
    state["quotes"][quote["quote_id"]]["used"] = True
    state["rentals"].append({"instance_id": int(instance_id), "quote_id": quote["quote_id"],
                             "offer_id": quote["offer_id"], "dph": quote["dph"], "band": quote["band"],
                             "environment": quote["environment"], "started": now,
                             "deadline": now + cap * 3600, "cap_hours": round(cap, 3), "ended": None})
    context.ledger.save(state)
    context.ledger.event("rented", instance_id=int(instance_id), quote_id=quote["quote_id"],
                         dph=quote["dph"], cap_hours=round(cap, 3), environment=quote["environment"])
    warnings = []
    try:
        api.attach_ssh(instance_id, public)
    except VastError as exc:
        warnings.append(f"attaching the ssh key failed ({exc.message}); an account-level key still works")
    return {"rented": True, "instance_id": int(instance_id), "cap_hours": round(cap, 3),
            "deadline_epoch": round(now + cap * 3600), "warnings": warnings,
            "next": "wait_ready, then upload / run_recipe; destroy when done"}


def t_instances(arguments, context):
    api_rows = context.api().instances()
    state = context.ledger.load()
    now = context.clock()
    seen = set()
    rows = []
    for item in api_rows:
        instance_id = int(item.get("id"))
        seen.add(instance_id)
        rental = context.ledger.rental(instance_id, state)
        status = item.get("actual_status") or item.get("cur_state")
        row = {"instance_id": instance_id, "status": status, "gpu_name": item.get("gpu_name"),
               "dph": round(num(item.get("dph_total")), 4), "label": item.get("label"),
               "in_ledger": rental is not None}
        if rental is not None:
            # "offline" is not an end: a host can drop off Vast's list for minutes and come back still running
            # and still billing (seen 2026-12-11), so only a stop that Vast reports ends the rental here.
            if rental.get("ended") is None and status in ("exited", "stopped"):
                context.ledger.end_rental(instance_id, "observed_" + str(status))
                rental = context.ledger.rental(instance_id)
            elif rental.get("ended_how") == "observed_offline" and status == "running":
                state = context.ledger.load()               # an older version closed it on "offline": reopen it
                for entry in state["rentals"]:
                    if entry["instance_id"] == instance_id:
                        entry["ended"] = None
                        entry.pop("ended_how", None)
                context.ledger.save(state)
                context.ledger.event("rental_reopened", instance_id=instance_id)
                rental = context.ledger.rental(instance_id)
            if status == "offline":
                row["warning"] = "offline: the host is unreachable; it may come back still running and billing"
            row["hours_run"] = round(((rental.get("ended") or now) - rental["started"]) / 3600, 2)
            row["hours_left"] = round((rental["deadline"] - now) / 3600, 2)
            row["over_deadline"] = rental.get("ended") is None and now > rental["deadline"]
        else:
            row["warning"] = "not in this ledger: rented elsewhere, or by hand; it is not budgeted here"
        rows.append(row)
    for rental in context.ledger.live_rentals():
        if rental["instance_id"] not in seen:
            context.ledger.end_rental(rental["instance_id"], "gone")
    return {"instances": rows}


def t_wait_ready(arguments, context):
    deadline = context.clock() + int(arguments.get("timeout_seconds", 600))
    last = None
    while True:
        instance = instance_or_refuse(context, arguments["instance_id"])
        last = instance.get("actual_status")
        if last == "running" and instance.get("ssh_host"):
            code, _, err = context.remote.run(instance, "mkdir -p /workspace/job/logs && echo ok", timeout=60)
            if code == 0:
                return {"ready": True, "status": last, "ssh": "answers",
                        "note": "the environment's onstart may still be installing; the `ready` recipe shows its markers"}
        if context.clock() >= deadline:
            return {"ready": False, "status": last, "hint": "call wait_ready again, or instances to check"}
        context.sleep(10)


def t_upload(arguments, context):
    local = remote_mod.local_path(context.environ, arguments["local"], must_exist=True)
    destination = remote_mod.remote_path(context.recipes["job_dir"], arguments["remote"])
    instance = running_instance(context, arguments["instance_id"])
    parent = destination.rsplit("/", 1)[0]
    context.remote.run(instance, "mkdir -p " + shlex.quote(parent), timeout=60)
    context.remote.copy(instance, local, destination, upload=True)
    result = {"uploaded": str(local.name), "to": destination}
    if local.is_file():
        result["sha256"] = remote_mod.sha256_file(local)
        result["bytes"] = local.stat().st_size
    context.ledger.event("upload", instance_id=int(arguments["instance_id"]), to=destination,
                         sha256=result.get("sha256"))
    return result


def t_download(arguments, context):
    source = remote_mod.remote_path(context.recipes["job_dir"], arguments["remote"])
    local = remote_mod.local_path(context.environ, arguments["local"])
    instance = running_instance(context, arguments["instance_id"])
    local.parent.mkdir(parents=True, exist_ok=True)
    context.remote.copy(instance, source, local, upload=False)
    result = {"downloaded": source, "to": str(local)}
    if local.is_file():
        result["sha256"] = remote_mod.sha256_file(local)
        result["bytes"] = local.stat().st_size
    context.ledger.event("download", instance_id=int(arguments["instance_id"]), source=source,
                         sha256=result.get("sha256"))
    return result


def start_or_run(context, instance, command, background, timeout):
    job_dir = context.recipes["job_dir"]
    if background:
        job = "j_" + secrets.token_hex(4)
        inner = f"cd {shlex.quote(job_dir)} && ({command}); echo $? > logs/{job}.exit"
        # The job gets its own session and all three of its streams away from ssh. On the first live
        # run (2026-11-19) the job kept ssh's stdin, the call hung to its timeout and no job_id came back.
        wrapper = (f"mkdir -p {shlex.quote(job_dir)}/logs && cd {shlex.quote(job_dir)} && "
                   f"setsid nohup bash -c {shlex.quote(inner)} > logs/{job}.log 2>&1 < /dev/null & echo $! > "
                   f"{shlex.quote(job_dir)}/logs/{job}.pid; echo started")
        started = {"job_id": job, "background": True, "next": "job_status with this job_id"}
        try:
            code, out, err = context.remote.run(instance, wrapper, timeout=60)
        except VastError as exc:
            if exc.code != "timeout":
                raise
            # The id was made here, so it is still good: the job may well be running.
            return {**started, "start_confirmed": False,
                    "warning": "ssh did not answer within 60 s, so the start is not confirmed; "
                               "job_status says whether the job is running"}
        if code != 0:
            refuse("start_failed", "the job did not start: " + remote_mod.tail(err, 5))
        return started
    code, out, err = context.remote.run(instance, f"cd {shlex.quote(job_dir)} 2>/dev/null; {command}",
                                        timeout=timeout)
    return {"exit_code": code, "stdout_tail": remote_mod.tail(out), "stderr_tail": remote_mod.tail(err, 20)}


def t_run_recipe(arguments, context):
    name = arguments["recipe"]
    command, background = remote_mod.render(name, arguments.get("arguments") or {}, context.recipes)
    recipe = context.recipes["recipes"][name]
    rental = context.ledger.rental(arguments["instance_id"])
    needs = recipe.get("environment")
    if needs and rental is not None and rental["environment"] != needs:
        refuse("wrong_environment", f"{name} needs the `{needs}` environment and this instance was rented "
               f"with `{rental['environment']}`", "rent a new instance with that environment")
    instance = running_instance(context, arguments["instance_id"])
    result = start_or_run(context, instance, command, background, int(arguments.get("timeout_seconds", 600)))
    context.ledger.event("recipe", instance_id=int(arguments["instance_id"]), recipe=name,
                         job_id=result.get("job_id"), exit_code=result.get("exit_code"))
    return {"recipe": name, **result}


def t_run_shell(arguments, context):
    command = arguments["command"]
    dry = need_confirm(arguments, "running this command on the rented instance", {"command": command})
    if dry:
        return dry
    instance = running_instance(context, arguments["instance_id"])
    result = start_or_run(context, instance, command, bool(arguments.get("background")),
                          int(arguments.get("timeout_seconds", 600)))
    context.ledger.event("shell", instance_id=int(arguments["instance_id"]), command=command,
                         job_id=result.get("job_id"), exit_code=result.get("exit_code"))
    return result


def t_job_status(arguments, context):
    job = arguments["job_id"]
    if not JOB_ID.match(job):
        refuse("bad_argument", "job_id looks like j_ and eight hex digits")
    instance = running_instance(context, arguments["instance_id"])
    job_dir = shlex.quote(context.recipes["job_dir"])
    lines = int(arguments.get("lines", 60))
    command = (f"cd {job_dir} && if [ -f logs/{job}.exit ]; then echo \"STATE done $(cat logs/{job}.exit)\"; "
               f"elif kill -0 $(cat logs/{job}.pid 2>/dev/null) 2>/dev/null; then echo 'STATE running'; "
               f"else echo 'STATE unknown'; fi; tail -n {lines} logs/{job}.log 2>/dev/null")
    code, out, err = context.remote.run(instance, command, timeout=60)
    first, _, rest = out.partition("\n")
    parts = first.split()
    state = parts[1] if len(parts) > 1 else "unknown"
    result = {"job_id": job, "state": state, "log_tail": rest.rstrip()}
    if state == "done" and len(parts) > 2:
        result["exit_code"] = int(parts[2]) if parts[2].lstrip("-").isdigit() else parts[2]
    return result


def port_free(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            probe.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def t_tunnel(arguments, context):
    action = arguments["action"]
    state = context.ledger.load()
    if action == "list":
        return {"tunnels": state["tunnels"]}
    local_port = int(arguments.get("local_port", 8188))
    key = str(local_port)
    if action == "close":
        record = state["tunnels"].get(key)
        if record is None:
            return {"closed": False, "reason": f"no tunnel on {local_port}"}
        remote_mod.close_pid(record["pid"])
        context.ledger.set_tunnel(key, None)
        return {"closed": True, "local_port": local_port}
    if "instance_id" not in arguments:
        refuse("bad_argument", "opening a tunnel needs instance_id")
    if key in state["tunnels"]:
        refuse("port_taken", f"a tunnel is already open on {local_port}", "close it first, or pick another local_port")
    if not port_free(local_port):
        refuse("port_taken", f"127.0.0.1:{local_port} is in use on this machine", "pick another local_port")
    instance = running_instance(context, arguments["instance_id"])
    remote_port = int(arguments.get("remote_port", 8188))
    pid = context.remote.open_tunnel(instance, local_port, remote_port)
    context.ledger.set_tunnel(key, {"pid": pid, "instance_id": int(arguments["instance_id"]),
                                    "local_port": local_port, "remote_port": remote_port})
    return {"open": True, "local": f"http://127.0.0.1:{local_port}", "remote_port": remote_port,
            "use": f"COMFY_URL=http://127.0.0.1:{local_port} (comfy_client.py needs no --allow-remote)"}


def close_tunnels_for(context, instance_id):
    state = context.ledger.load()
    closed = []
    for key, record in list(state["tunnels"].items()):
        if record["instance_id"] == int(instance_id):
            remote_mod.close_pid(record["pid"])
            context.ledger.set_tunnel(key, None)
            closed.append(record["local_port"])
    return closed


def t_stop(arguments, context):
    instance_id = int(arguments["instance_id"])
    dry = need_confirm(arguments, "stopping this instance",
                       {"instance_id": instance_id, "note": "a stopped instance keeps its disk, which still bills, but gives up its GPUs: if "
                                "someone else rents them it may not start again, and its files are out of reach. Save "
                                "everything first; destroy ends all billing"})
    if dry:
        return dry
    context.api().stop(instance_id)
    closed = close_tunnels_for(context, instance_id)
    context.ledger.end_rental(instance_id, "stopped")
    context.ledger.event("stop", instance_id=instance_id)
    return {"stopped": instance_id, "tunnels_closed": closed}


def t_destroy(arguments, context):
    instance_id = int(arguments["instance_id"])
    dry = need_confirm(arguments, "destroying this instance and everything on its disk",
                       {"instance_id": instance_id, "note": "this cannot be undone. Check with scripts/saved_check.py that every file is saved; an "
                                "empty file list is not proof"})
    if dry:
        return dry
    context.api().destroy(instance_id)
    closed = close_tunnels_for(context, instance_id)
    context.ledger.end_rental(instance_id, "destroyed")
    context.ledger.event("destroy", instance_id=instance_id)
    return {"destroyed": instance_id, "tunnels_closed": closed}

EXTEND_SCRIPT = r"""EXP={expected}; NEW={new}; found=""
for p in $(pgrep -x sleep); do
  a=$(tr '\0' ' ' < /proc/$p/cmdline | awk '{{print $2}}')
  case "$a" in ''|*[!0-9]*) continue;; esac
  d=$((a - EXP)); [ ${{d#-}} -le {tolerance} ] && found="$found $p"
done
[ -z "$found" ] && {{ echo NO_WATCHDOG; exit 3; }}
set -- $found; pp=$(awk '{{print $4}}' /proc/$1/stat)
K=$(tr '\0' '\n' < /proc/$pp/environ | sed -n 's/^CONTAINER_API_KEY=//p')
I=$(tr '\0' '\n' < /proc/$pp/environ | sed -n 's/^CONTAINER_ID=//p')
[ -z "$K" ] || [ -z "$I" ] && {{ echo NO_ENV; exit 4; }}
export CONTAINER_API_KEY="$K" CONTAINER_ID="$I"; unset K
setsid bash -c {watchdog} < /dev/null > /dev/null 2>&1
sleep 1
pgrep -x sleep | while read q; do [ "$(tr '\0' ' ' < /proc/$q/cmdline | awk '{{print $2}}')" = "$NEW" ] && echo NEW_OK; done | grep -q NEW_OK || {{ echo NEW_MISSING; exit 5; }}
for q in $found; do kill -9 $(awk '{{print $4}}' /proc/$q/stat) 2>/dev/null; kill -9 $q 2>/dev/null; done
echo EXTENDED"""


def t_start(arguments, context):
    """Start a stopped instance again as a new ledger entry with its own deadline."""
    instance_id = int(arguments["instance_id"])
    hours = num(arguments["hours"])
    state = context.ledger.load()
    old = context.ledger.rental(instance_id, state)
    if old is None:
        refuse("not_in_ledger", f"instance {instance_id} was not rented through this ledger", "rent a new one")
    if old.get("ended") is None:
        refuse("not_ended", f"instance {instance_id} is still a live rental here", "call instances first")
    api = context.api()
    instance = api.instance(instance_id)
    status = (instance or {}).get("actual_status")
    if instance is None or status not in ("exited", "stopped"):
        refuse("not_stopped", f"instance {instance_id} is {status or 'not listed'}", "call instances")
    # a stopped instance lists only its disk price, so the ledger keeps the higher of the two
    dph = max(num(instance.get("dph_total")), num(old["dph"]))
    affordable = context.ledger.affordable_hours(dph, state)
    if context.ledger.band_for(dph) is None or hours > affordable + 1e-6:
        refuse("budget_spent", f"{hours} hours at ${dph}/hr is more than the budget covers ({affordable} h)",
               "ask for fewer hours")
    dry = need_confirm(arguments, "starting this stopped instance (it spends money)",
                       {"instance_id": instance_id, "hours": hours, "dph": dph,
                        "worst_case_gpu_cost_usd": round(hours * dph, 2), "budget_before": context.ledger.budget(state)})
    if dry:
        return dry
    reply = api.start(instance_id)
    if isinstance(reply, dict) and reply.get("success") is False:
        api.stop(instance_id)                              # Vast queues the start: cancel it, or it begins billing unseen later
        refuse("start_failed", "Vast did not start the instance: " + str(reply.get("msg") or "")[:200],
               "its GPUs may be rented to someone else")
    now = context.clock()
    first = [r for r in state["rentals"] if r["instance_id"] == instance_id][-1]
    # Vast runs the onstart script again, so the original watchdog comes back with its original length
    original = int(num(first.get("onstart_seconds")) or
                   (num(first["cap_hours"]) - sum(num(e["hours"]) for e in first.get("extensions", []))) * 3600)
    entry = {k: old.get(k) for k in ("instance_id", "quote_id", "offer_id", "band", "environment")}
    entry.update(dph=dph, started=now, deadline=now + hours * 3600, cap_hours=round(hours, 3), ended=None,
                 watchdog_seconds=original, restarted=True)
    state = context.ledger.load()
    state["rentals"].insert(0, entry)                      # ledger.rental() returns the first match: the live one
    context.ledger.save(state)
    context.ledger.event("restarted", instance_id=instance_id, dph=dph, cap_hours=round(hours, 3))
    return {"started": instance_id, "cap_hours": round(hours, 3), "deadline_epoch": round(now + hours * 3600),
            "onstart_watchdog_seconds": original,
            "next": "wait_ready, then set_watchdog; if it never becomes ready, stop it"}


def t_boot_log(arguments, context):
    """The container's own log, for an instance that is running but refuses ssh."""
    import urllib.request
    reply = context.api().request_logs(arguments["instance_id"], arguments.get("tail", 200))
    url = (reply or {}).get("result_url") if isinstance(reply, dict) else None
    if not url or not url.startswith("https://"):
        refuse("no_log", "Vast gave no log: " + str((reply or {}).get("msg") if isinstance(reply, dict) else "")[:150])
    text = ""
    for _ in range(10):                                    # the log file appears a few seconds after the request
        context.sleep(3)
        try:
            with urllib.request.urlopen(url, timeout=20) as answer:
                text = answer.read(200000).decode("utf-8", "replace")
            break
        except OSError:
            continue
    text = re.sub(r"(?i)((?:api|access|jupyter)[_-]?(?:key|token)\W{1,4})\S+", r"\1[hidden]", text)
    return {"instance_id": int(arguments["instance_id"]), "log_tail": text[-6000:]}


def t_set_watchdog(arguments, context):
    """After a start: move the on-box watchdog, which came back with its original length, to the ledger's deadline."""
    instance_id = int(arguments["instance_id"])
    rental = context.ledger.rental(instance_id)
    if rental is None or rental.get("ended") is not None:
        refuse("not_in_ledger", f"instance {instance_id} is not a live rental in this ledger", "call instances")
    instance = running_instance(context, instance_id)
    seconds = int(rental["deadline"] - context.clock())
    if seconds < 60:
        refuse("over_deadline", "the rental is at its deadline", "stop it")
    command = EXTEND_SCRIPT.format(expected=int(rental["watchdog_seconds"]), new=seconds, tolerance=5,
                                   watchdog=shlex.quote(WATCHDOG.format(seconds=seconds)))
    code, out, err = context.remote.run(instance, command, timeout=60)
    if code != 0 or "EXTENDED" not in out:
        refuse("watchdog_not_set", f"the on-box watchdog was not moved ({out.strip()[-60:] or code})",
               "stop the instance yourself at the deadline")
    state = context.ledger.load()
    for row in state["rentals"]:
        if row["instance_id"] == instance_id and row.get("ended") is None:
            row["watchdog_seconds"] = seconds
    context.ledger.save(state)
    context.ledger.event("watchdog_set", instance_id=instance_id, seconds=seconds)
    return {"watchdog_set": instance_id, "seconds": seconds}


def t_extend(arguments, context):
    instance_id = int(arguments["instance_id"])
    hours = num(arguments["hours"])
    state = context.ledger.load()
    rental = context.ledger.rental(instance_id, state)
    if rental is None or rental.get("ended") is not None:
        refuse("not_in_ledger", f"instance {instance_id} is not a live rental in this ledger",
               "instances lists what is running")
    now = context.clock()
    if now > rental["deadline"]:
        refuse("over_deadline", "the rental is past its deadline; its watchdog should have stopped it, but "
               "that is not checked here", "call instances: if it is still running, stop or destroy it, then rent again")
    affordable = context.ledger.affordable_hours(rental["dph"], state)
    if hours > affordable + 1e-6:
        refuse("budget_spent", f"{hours} more hours at ${rental['dph']}/hr is ${round(hours * rental['dph'], 2)}; "
               f"the budget covers {affordable} h", "ask for fewer hours, or end another rental")
    new_deadline = rental["deadline"] + hours * 3600
    preview = {"instance_id": instance_id, "hours_added": hours, "dph": rental["dph"],
               "added_cost_usd": round(hours * rental["dph"], 2),
               "deadline_before": round(rental["deadline"]), "deadline_after": round(new_deadline),
               "budget_before": context.ledger.budget(state)}
    dry = need_confirm(arguments, "extending this rental (it spends more money)", preview)
    if dry:
        return dry
    instance = running_instance(context, instance_id)
    expected = int(rental.get("watchdog_seconds") or (rental["deadline"] - rental["started"]))
    new_seconds = int(new_deadline - now)
    command = EXTEND_SCRIPT.format(expected=expected, new=new_seconds, tolerance=5,
                                   watchdog=shlex.quote(WATCHDOG.format(seconds=new_seconds)))
    code, out, err = context.remote.run(instance, command, timeout=60)
    if code != 0 or "EXTENDED" not in out:
        context.ledger.event("extend_failed", instance_id=instance_id, exit_code=code, output=out.strip()[-80:])
        refuse("extend_failed", f"the on-box watchdog was not moved ({out.strip()[-60:] or code}); the old "
               "deadline still stands", "check the instance; nothing was changed in the ledger")
    state = context.ledger.load()
    for row in state["rentals"]:
        if row["instance_id"] == instance_id and row.get("ended") is None:
            row["deadline"] = new_deadline
            row["cap_hours"] = round(row["cap_hours"] + hours, 3)
            row["watchdog_seconds"] = new_seconds
            row.setdefault("extensions", []).append({"at": now, "hours": hours})
    context.ledger.save(state)
    context.ledger.event("extended", instance_id=instance_id, hours=hours, deadline=round(new_deadline))
    return {"extended": instance_id, "hours_added": hours, "deadline_epoch": round(new_deadline),
            "budget": context.ledger.budget()}



def t_reap(arguments, context):
    now = context.clock()
    over = [r["instance_id"] for r in context.ledger.live_rentals() if now > r["deadline"]]
    dry = need_confirm(arguments, "destroying every instance past its deadline", {"would_destroy": over})
    if dry:
        return dry
    destroyed, failed = [], []
    for instance_id in over:
        try:
            context.api().destroy(instance_id)
        except VastError as exc:
            failed.append({"instance_id": instance_id, "error": exc.message})
            continue
        close_tunnels_for(context, instance_id)
        context.ledger.end_rental(instance_id, "reaped")
        destroyed.append(instance_id)
    context.ledger.event("reap", destroyed=destroyed)
    return {"destroyed": destroyed, "failed": failed}


# ── the tool table ───────────────────────────────────────────────────────────

def obj(properties, required=()):
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


INSTANCE = {"type": "integer", "minimum": 1, "description": "the Vast instance id"}
CONFIRM = {"type": "boolean", "default": False,
           "description": "true only after the author said yes to this exact call; false is a dry run"}
REL = {"type": "string", "minLength": 1, "maxLength": 400}
TIMEOUT = {"type": "integer", "minimum": 5, "maximum": 3600, "default": 600}

TOOLS = {tool.name: tool for tool in (
    Tool("account", "Vast account", "Whether a key is set, and the account balance and credit. Never shows the key.",
         obj({}), t_account),
    Tool("list_recipes", "Environments and recipes",
         "The environments an instance can be rented with (image, disk, what onstart installs) and the named "
         "recipes run_recipe can run, with their parameters.", obj({}), t_list_recipes),
    Tool("search_offers", "Search GPU offers",
         "Cheapest rentable on-demand offers first, capped at the highest price band. Free; rents nothing. "
         "Each offer shows how many hours the budget still covers at its price.",
         obj({"gpu_name": {"type": "string", "maxLength": 60, "description": "exact Vast name, e.g. RTX 4090"},
              "min_gpu_ram_gb": {"type": "number", "minimum": 0, "maximum": 1024},
              "max_dph": {"type": "number", "minimum": 0.01, "maximum": 1000},
              "min_reliability": {"type": "number", "minimum": 0, "maximum": 1},
              "num_gpus": {"type": "integer", "minimum": 1, "maximum": 16, "default": 1},
              "min_disk_gb": {"type": "number", "minimum": 0, "maximum": 100000},
              "verified": {"type": "boolean", "default": True},
              "min_cuda": {"type": "number", "minimum": 0, "maximum": 100,
                           "description": "the CUDA version the image needs, e.g. 12.4 (list_recipes shows it)"},
              "geolocation": {"type": "array", "maxItems": 30, "items": {"type": "string", "maxLength": 8}},
              "limit": {"type": "integer", "minimum": 1, "maximum": 50, "default": 10}}),
         t_search_offers),
    Tool("quote", "Quote a rental",
         "Price one offer for one environment against the biweekly dollar budget. Returns a quote_id (valid 15 "
         "minutes), the hour cap, the worst-case cost and what leaves this machine. Spends nothing.",
         obj({"offer_id": {"type": "integer", "minimum": 1},
              "environment": {"type": "string", "maxLength": 40},
              "hours": {"type": "number", "minimum": 0.1, "maximum": 100},
              "disk_gb": {"type": "integer", "minimum": 10, "maximum": 2000}},
             ("offer_id", "environment", "hours")), t_quote),
    Tool("rent", "Rent an instance",
         "Rent the quoted offer. Spends money. Without confirm=true it is a dry run that shows the quote. "
         "Refuses a stale, used or repriced quote, and a spent budget.",
         obj({"quote_id": {"type": "string", "pattern": "^q_[0-9a-f]{12}$"}, "confirm": CONFIRM}, ("quote_id",)),
         t_rent, read_only=False, spends=True),
    Tool("instances", "List instances",
         "Every instance on the account with status, price, hours run and hours left, and whether this ledger "
         "knows it. Settles rentals that have stopped or vanished.", obj({}), t_instances),
    Tool("wait_ready", "Wait for an instance",
         "Poll until the instance is running and answers ssh, up to timeout_seconds.",
         obj({"instance_id": INSTANCE, "timeout_seconds": {"type": "integer", "minimum": 10, "maximum": 1800, "default": 600}},
             ("instance_id",)), t_wait_ready),
    Tool("upload", "Upload a file",
         "scp a file or folder from VAST_WORK_DIR to /workspace/job on the instance; returns its sha256.",
         obj({"instance_id": INSTANCE, "local": REL, "remote": REL}, ("instance_id", "local", "remote")),
         t_upload, read_only=False),
    Tool("download", "Download a file",
         "scp a file or folder from /workspace/job on the instance into VAST_WORK_DIR; returns its sha256.",
         obj({"instance_id": INSTANCE, "remote": REL, "local": REL}, ("instance_id", "remote", "local")),
         t_download, read_only=False),
    Tool("run_recipe", "Run a recipe",
         "Run a named recipe (list_recipes) on the instance with type-checked arguments, inserted shell-quoted. "
         "Background recipes return a job_id for job_status.",
         obj({"instance_id": INSTANCE, "recipe": {"type": "string", "maxLength": 60},
              "arguments": {"type": "object"}, "timeout_seconds": TIMEOUT}, ("instance_id", "recipe")),
         t_run_recipe, read_only=False),
    Tool("run_shell", "Run a shell command",
         "Run any command on the instance (in /workspace/job). Needs confirm=true on every call; without it, a "
         "dry run that echoes the command. The command text is kept in the ledger, so put no secret in it.",
         obj({"instance_id": INSTANCE, "command": {"type": "string", "minLength": 1, "maxLength": 4000},
              "background": {"type": "boolean", "default": False}, "timeout_seconds": TIMEOUT, "confirm": CONFIRM},
             ("instance_id", "command")), t_run_shell, read_only=False),
    Tool("job_status", "Background job status",
         "Whether a background job is running or done (with its exit code), and the tail of its log.",
         obj({"instance_id": INSTANCE, "job_id": {"type": "string", "pattern": "^j_[0-9a-f]{8}$"},
              "lines": {"type": "integer", "minimum": 1, "maximum": 500, "default": 60}},
             ("instance_id", "job_id")), t_job_status),
    Tool("tunnel", "ssh tunnel",
         "Open, close or list an ssh tunnel from 127.0.0.1:<local_port> here to 127.0.0.1:<remote_port> on the "
         "instance (ComfyUI is 8188).",
         obj({"action": {"type": "string", "enum": ["open", "close", "list"]}, "instance_id": INSTANCE,
              "local_port": {"type": "integer", "minimum": 1024, "maximum": 65535, "default": 8188},
              "remote_port": {"type": "integer", "minimum": 1, "maximum": 65535, "default": 8188}}, ("action",)),
         t_tunnel, read_only=False),
    Tool("stop", "Stop an instance",
         "Stop the instance (GPU billing ends; its disk still bills). Needs confirm=true.",
         obj({"instance_id": INSTANCE, "confirm": CONFIRM}, ("instance_id",)), t_stop, read_only=False, spends=True),
    Tool("destroy", "Destroy an instance",
         "Destroy the instance and its disk: all billing ends. Download first. Needs confirm=true.",
         obj({"instance_id": INSTANCE, "confirm": CONFIRM}, ("instance_id",)), t_destroy, read_only=False, spends=True),
    Tool("extend", "Extend a rental",
         "Move a live rental's deadline later by `hours`: re-arms the on-box watchdog (the new one is started "
         "and checked before the old one is removed) and reserves the added cost against the budget. Spends "
         "money. Without confirm=true it is a dry run that shows the added cost and the new deadline.",
         obj({"instance_id": INSTANCE, "hours": {"type": "number", "minimum": 0.1, "maximum": 100}, "confirm": CONFIRM},
             ("instance_id", "hours")), t_extend, read_only=False, spends=True),
    Tool("start", "Start a stopped instance",
         "Start an instance that was stopped, with its disk as it was, for at most `hours`. Reserves the cost against "
         "the budget as a new ledger entry. Spends money. Without confirm=true it is a dry run that shows the cost.",
         obj({"instance_id": INSTANCE, "hours": {"type": "number", "minimum": 0.1, "maximum": 100}, "confirm": CONFIRM},
             ("instance_id", "hours")), t_start, read_only=False, spends=True),
    Tool("boot_log", "Read the container log",
         "The container's own log from Vast, for an instance that is running but refuses ssh. Free.",
         obj({"instance_id": INSTANCE, "tail": {"type": "integer", "minimum": 1, "maximum": 2000}}, ("instance_id",)), t_boot_log),
    Tool("set_watchdog", "Set the on-box watchdog",
         "After start: make the on-box watchdog stop the instance at the ledger's deadline.",
         obj({"instance_id": INSTANCE}, ("instance_id",)), t_set_watchdog, read_only=False),
    Tool("reap", "Reap overdue instances",
         "Destroy every rental past its deadline. Without confirm=true, lists them.",
         obj({"confirm": CONFIRM}), t_reap, read_only=False, spends=True),
)}


def describe_tool(tool):
    if tool.read_only:
        annotations = {"readOnlyHint": True, "openWorldHint": True}
    else:
        annotations = {"readOnlyHint": False, "destructiveHint": tool.spends, "idempotentHint": False,
                       "openWorldHint": True}
    return {"name": tool.name, "title": tool.title, "description": tool.description,
            "inputSchema": tool.input_schema, "annotations": annotations}


# ── argument checking (the subset of JSON Schema the table uses) ─────────────

_PLAIN = {"object": dict, "array": list, "string": str, "boolean": bool}


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def check_arguments(value, schema, where="arguments"):
    kind = schema.get("type")
    if kind == "integer":
        fits = _is_number(value) and (isinstance(value, int) or float(value).is_integer())
    elif kind == "number":
        fits = _is_number(value) and math.isfinite(value)
    elif kind in _PLAIN:
        fits = isinstance(value, _PLAIN[kind])
    else:
        fits = True
    if not fits:
        return f"{where} must be of type {kind}"
    if "enum" in schema and value not in schema["enum"]:
        return f"{where} must be one of: {', '.join(map(str, schema['enum']))}"
    if _is_number(value):
        if "minimum" in schema and value < schema["minimum"]:
            return f"{where} must be at least {schema['minimum']}"
        if "maximum" in schema and value > schema["maximum"]:
            return f"{where} must be at most {schema['maximum']}"
    elif isinstance(value, str):
        if len(value) < schema.get("minLength", 0):
            return f"{where} must have at least {schema['minLength']} characters"
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            return f"{where} must have at most {schema['maxLength']} characters"
        if "pattern" in schema and re.search(schema["pattern"], value) is None:
            return f"{where} must match {schema['pattern']}"
    elif isinstance(value, list):
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            return f"{where} must have at most {schema['maxItems']} items"
        if isinstance(schema.get("items"), dict):
            for position, item in enumerate(value):
                problem = check_arguments(item, schema["items"], f"{where}[{position}]")
                if problem:
                    return problem
    elif isinstance(value, dict):
        properties = schema.get("properties") or {}
        for name in schema.get("required", ()):
            if name not in value:
                return f"{where} needs `{name}`"
        for name, item in value.items():
            if name in properties:
                problem = check_arguments(item, properties[name], f"{where}.{name}")
                if problem:
                    return problem
            elif schema.get("additionalProperties") is False:
                return f"{where} has no `{str(name)[:80]}` (it takes: {', '.join(properties) or 'none'})"
    return None


# ── the dispatcher ───────────────────────────────────────────────────────────

class _Refused(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _error(request_id, code, message):
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def _text_block(payload):
    return {"type": "text", "text": json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False)}


def _tool_failure(code, message, hint=None):
    return {"content": [_text_block({"error": {"code": code, "message": message, "hint": hint}})], "isError": True}


def _spend(context):
    try:
        return context.ledger.spend_summary()
    except Exception:  # the meter must never break a reply
        return None


def _initialize(params, context):
    asked = params.get("protocolVersion")
    return {"protocolVersion": asked if asked in PROTOCOL_VERSIONS else DEFAULT_PROTOCOL_VERSION,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": SERVER_NAME, "title": SERVER_TITLE, "version": SERVER_VERSION},
            "instructions": INSTRUCTIONS}


def _tools_list(params, context):
    return {"tools": [describe_tool(tool) for tool in TOOLS.values()]}


def _tools_call(params, context):
    name = params.get("name")
    arguments = params.get("arguments") or {}
    if not isinstance(name, str) or not isinstance(arguments, dict):
        raise _Refused(INVALID_PARAMS, "tools/call needs a `name` string and an `arguments` object")
    tool = TOOLS.get(name)
    if tool is None:
        raise _Refused(INVALID_PARAMS, f"unknown tool: {name[:80]}")
    problem = check_arguments(arguments, tool.input_schema)
    if problem:
        return _tool_failure("bad_argument", problem, f"tools/list shows the arguments {name} takes")
    try:
        payload = tool.handler(arguments, context)
    except VastError as exc:
        return _tool_failure(exc.code, exc.message, exc.hint)
    except Exception as exc:
        if context.log:
            context.log(f"{name} failed:\n" + "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)))
        return _tool_failure("internal", f"{name} failed unexpectedly", "the server's stderr log has the details")
    if isinstance(payload, dict) and name not in ("list_recipes",):
        payload = {**payload, "spend": _spend(context)}
    return {"content": [_text_block(payload)], "isError": False}


METHODS = {"initialize": _initialize, "ping": lambda p, c: {}, "tools/list": _tools_list, "tools/call": _tools_call}


def dispatch(message, context):
    if isinstance(message, list):
        replies = [r for r in (dispatch(m, context) for m in message) if r is not None]
        return replies or None
    if not isinstance(message, dict):
        return _error(None, INVALID_REQUEST, "a message must be a JSON object")
    method = message.get("method")
    request_id = message.get("id")
    if not isinstance(method, str):
        return None if ("result" in message or "error" in message) else _error(None, INVALID_REQUEST, "no method")
    if "id" not in message:
        return None
    params = message.get("params") or {}
    handler = METHODS.get(method)
    if handler is None:
        return _error(request_id, METHOD_NOT_FOUND, f"method not found: {method[:80]}")
    if not isinstance(params, dict):
        return _error(request_id, INVALID_PARAMS, "`params` must be an object")
    try:
        return {"jsonrpc": "2.0", "id": request_id, "result": handler(params, context)}
    except _Refused as refusal:
        return _error(request_id, refusal.code, refusal.message)
    except Exception as exc:
        if context.log:
            context.log("".join(traceback.format_exception(type(exc), exc, exc.__traceback__)))
        return _error(request_id, INTERNAL_ERROR, "internal error")


def handle_line(line, context):
    line = line.strip()
    if not line:
        return None
    try:
        message = json.loads(line.decode("utf-8"))
    except (ValueError, RecursionError):
        return _encode(_error(None, PARSE_ERROR, "parse error"))
    reply = dispatch(message, context)
    return None if reply is None else _encode(reply)


def _encode(message):
    return json.dumps(message, ensure_ascii=True, separators=(",", ":")).encode("ascii") + b"\n"


def serve(rfile, wfile, context):
    while True:
        line = rfile.readline(MAX_LINE + 1)
        if not line:
            return
        if len(line) > MAX_LINE:
            while line and not line.endswith(b"\n"):
                line = rfile.readline(MAX_LINE + 1)
            wfile.write(_encode(_error(None, INVALID_REQUEST, "line too long")))
            wfile.flush()
            continue
        reply = handle_line(line, context)
        if reply:
            wfile.write(reply)
            wfile.flush()


def selftest():
    context = make_context(log=lambda text: print(text, file=sys.stderr))
    hello = dispatch({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                      "params": {"protocolVersion": "2025-06-18"}}, context)
    listed = dispatch({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, context)
    names = [tool["name"] for tool in listed["result"]["tools"]]
    print(json.dumps({"server": hello["result"]["serverInfo"], "protocol": hello["result"]["protocolVersion"],
                      "tools": names, "key": "set" if has_key(context.environ) else "not set"}, indent=2))
    return 0


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv == ["--selftest"]:
        return selftest()
    if argv:
        print(__doc__, file=sys.stderr)
        return 2
    out = sys.stdout.buffer
    sys.stdout = sys.stderr  # a stray print must never corrupt the protocol stream
    context = make_context(log=lambda text: print(text, file=sys.stderr, flush=True))
    serve(sys.stdin.buffer, out, context)
    return 0


if __name__ == "__main__":
    sys.exit(main())
