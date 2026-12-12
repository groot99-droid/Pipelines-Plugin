"""The spend ledger: quotes, rentals, tunnels and the biweekly band budgets.

State lives in VAST_STATE_DIR (default ~/.vast-mcp/):
  state.json    quotes, rentals and tunnels, rewritten atomically after each change
  events.jsonl  an append-only record of every spend, run and stop (never a key, never a link)

The budget is dollars over a rolling window (14 days by default), from limits.json `budget_usd`.
The price bands are a ladder of $/hr ceilings: an offer above the top one is refused, and usage is
reported per band, but the bands carry no hour budget of their own (the author's ruling,
2026-11-27). Every rental counts its hours x its $/hr against the one dollar budget:
  * a rental that has ended counts the hours it ran inside the window;
  * a live rental counts from its start to its deadline (or to now, if it has run past it), so
    what it may still spend is reserved until it ends.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path

HOUR = 3600.0
PLUGIN_ROOT = Path(__file__).resolve().parent.parent


def load_limits(path=None):
    path = Path(path) if path else PLUGIN_ROOT / "limits.json"
    limits = json.loads(path.read_text(encoding="utf-8"))
    bands = sorted(limits["bands"], key=lambda band: band["max_dph"])
    for band in bands:
        if not band["max_dph"] > 0:
            raise ValueError("a band needs a positive max_dph")
    if not float(limits.get("budget_usd", 0)) > 0:
        raise ValueError("limits.json needs a positive budget_usd")
    limits["bands"] = bands
    return limits


def state_dir(environ=None):
    environ = os.environ if environ is None else environ
    from vast_api import expand, home  # beside this file
    return expand(environ.get("VAST_STATE_DIR") or home(environ) / ".vast-mcp", environ)


class Ledger:
    def __init__(self, folder, limits, clock=time.time):
        self.folder = Path(folder)
        self.limits = limits
        self.clock = clock
        self.path = self.folder / "state.json"
        self.events_path = self.folder / "events.jsonl"

    # ── storage ──────────────────────────────────────────────────────────────

    def load(self):
        try:
            state = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            state = {}
        state.setdefault("quotes", {})
        state.setdefault("rentals", [])
        state.setdefault("tunnels", {})
        return state

    def save(self, state):
        self.folder.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.folder, 0o700)
        except OSError:
            pass
        part = self.path.with_suffix(".part")
        part.write_text(json.dumps(state, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(part, self.path)

    def event(self, kind, **fields):
        self.folder.mkdir(parents=True, exist_ok=True)
        record = {"at": round(self.clock(), 3), "event": kind, **fields}
        with self.events_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, sort_keys=True) + "\n")

    # ── bands ────────────────────────────────────────────────────────────────

    def band_for(self, dph):
        for band in self.limits["bands"]:
            if dph <= band["max_dph"] + 1e-9:
                return band
        return None

    def window_seconds(self):
        return float(self.limits.get("window_days", 14)) * 86400.0

    def counted_seconds(self, rental, now):
        """Seconds of `rental` inside the window that ends at `now`, reservation included."""
        start = rental["started"]
        if rental.get("ended") is not None:
            end = rental["ended"]
        else:
            end = max(rental["deadline"], now)
        window_start = now - self.window_seconds()
        return max(0.0, end - max(start, window_start))

    def band_usage(self, state=None):
        state = self.load() if state is None else state
        now = self.clock()
        rows = []
        for band in self.limits["bands"]:
            mine = [rental for rental in state["rentals"] if rental["band"] == band["max_dph"]]
            seconds = sum(self.counted_seconds(rental, now) for rental in mine)
            usd = sum(self.counted_seconds(rental, now) / HOUR * rental["dph"] for rental in mine)
            rows.append({"max_dph": band["max_dph"], "counted_hours": round(seconds / HOUR, 2),
                         "counted_usd": round(usd, 2)})
        return rows

    def budget(self, state=None):
        """The dollar budget for the window that ends now, reservations of live rentals included."""
        state = self.load() if state is None else state
        now = self.clock()
        counted = sum(self.counted_seconds(rental, now) / HOUR * rental["dph"] for rental in state["rentals"])
        total = float(self.limits["budget_usd"])
        return {"budget_usd": total, "window_days": self.limits.get("window_days", 14),
                "counted_usd": round(counted, 2), "remaining_usd": round(max(0.0, total - counted), 2)}

    def affordable_hours(self, dph, state=None):
        """Hours at `dph` $/hr that the remaining budget still covers."""
        if dph <= 0:
            return 0.0
        return round(self.budget(state)["remaining_usd"] / dph, 3)

    # ── quotes ───────────────────────────────────────────────────────────────

    def new_quote(self, fields):
        state = self.load()
        now = self.clock()
        ttl = float(self.limits.get("quote_ttl_seconds", 900))
        state["quotes"] = {key: quote for key, quote in state["quotes"].items()
                           if quote.get("used") or now - quote["created"] < 7 * 86400}
        quote_id = "q_" + secrets.token_hex(6)
        quote = {**fields, "quote_id": quote_id, "created": now, "expires": now + ttl, "used": False}
        state["quotes"][quote_id] = quote
        self.save(state)
        return quote

    def take_quote(self, quote_id):
        state = self.load()
        quote = state["quotes"].get(quote_id)
        if quote is None:
            raise LookupError("unknown")
        if quote.get("used"):
            raise LookupError("used")
        if self.clock() > quote["expires"]:
            raise LookupError("expired")
        return state, quote

    # ── rentals ──────────────────────────────────────────────────────────────

    def live_rentals(self, state=None):
        state = self.load() if state is None else state
        return [rental for rental in state["rentals"] if rental.get("ended") is None]

    def rental(self, instance_id, state=None):
        state = self.load() if state is None else state
        for rental in state["rentals"]:
            if rental["instance_id"] == int(instance_id):
                return rental
        return None

    def end_rental(self, instance_id, how, at=None):
        state = self.load()
        now = self.clock() if at is None else at
        for rental in state["rentals"]:
            if rental["instance_id"] == int(instance_id) and rental.get("ended") is None:
                rental["ended"] = now
                rental["ended_how"] = how
                self.save(state)
                self.event("rental_ended", instance_id=int(instance_id), how=how,
                           hours=round((rental["ended"] - rental["started"]) / HOUR, 3))
                return rental
        return None

    def spend_summary(self, state=None):
        state = self.load() if state is None else state
        now = self.clock()
        live = []
        for rental in self.live_rentals(state):
            hours = (now - rental["started"]) / HOUR
            live.append({"instance_id": rental["instance_id"], "dph": rental["dph"],
                         "hours_run": round(hours, 2),
                         "cost_so_far_usd": round(hours * rental["dph"], 2),
                         "hours_left": round((rental["deadline"] - now) / HOUR, 2),
                         "over_deadline": now > rental["deadline"]})
        result = {"live": live, "budget": self.budget(state), "bands": self.band_usage(state)}
        late = [row for row in live if row["over_deadline"]]
        if late:      # the on-box watchdog failed, or the ledger is stale: either way someone has to look now
            result["warnings"] = [
                f"instance {row['instance_id']} is {round(-row['hours_left'], 2)} h past its deadline and still "
                "counted as running: it may still be billing. Call instances, then stop or destroy it."
                for row in late]
        return result

    # ── tunnels ──────────────────────────────────────────────────────────────

    def set_tunnel(self, key, record):
        state = self.load()
        if record is None:
            state["tunnels"].pop(key, None)
        else:
            state["tunnels"][key] = record
        self.save(state)
