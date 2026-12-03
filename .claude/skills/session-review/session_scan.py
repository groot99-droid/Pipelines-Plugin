#!/usr/bin/env python3
"""Scan Claude Code session transcripts for things worth fixing in this repo's setup.

Reads the local transcripts (~/.claude/projects/*/*.jsonl) of sessions whose working
directory is this repo (or a directory passed with --cwd) and reports three kinds of
candidate, found by rules, not by a model:

  corrections  a prompt where the author pushed back on what Claude had just done
  repeats      near-identical requests made in two or more sessions (a missing skill?)
  errors       the same tool failure seen several times (a broken connection or script?)

It only reads transcripts and writes its own state file. It never edits a skill, an
agent, CLAUDE.md or a memory: the session-review skill proposes those, and the author
decides. Excerpts are printed to stdout (or --out); they are the author's own words and
may hold private material, so they must not be written into the repo.

Standard library only. Run with `python -I`.

  python -I .claude/skills/session-review/session_scan.py scan
  python -I .claude/skills/session-review/session_scan.py mark --through <window_end> <id>:accepted <id>:dismissed
  python -I .claude/skills/session-review/session_scan.py status
"""
import argparse
import datetime as dt
import hashlib
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_STATE = REPO_ROOT / ".claude" / "session-review" / "state.json"
DEFAULT_PROJECTS = Path.home() / ".claude" / "projects"
DEFAULT_DAYS = 14
VERDICTS = ("accepted", "dismissed")

STRONG = [r"\bthat'?s not\b", r"\bthat is not\b", r"\bnot what i\b", r"\bi said\b", r"\bi meant\b",
          r"\bi told you\b", r"\bi asked\b", r"\bwrong\b", r"\bincorrect\b", r"\byou forgot\b",
          r"\byou missed\b", r"\byou didn'?t\b", r"\byou did not\b", r"\bwhy did you\b",
          r"\bwhy are you\b", r"\brevert\b", r"\bundo\b", r"\bshould(?:n'?t| not)? have\b",
          r"\bstill (?:broken|wrong|not|failing|fails|doesn'?t|does not|missing)\b",
          r"\bi already\b", r"\bas i said\b", r"\bstop (?:doing|asking|adding|using)\b"]
WEAK = [r"^\s*no\b", r"^\s*nope\b", r"\bdon'?t\b", r"\bdo not\b", r"\binstead\b", r"\bactually\b",
        r"\bagain\b", r"\bnever\b", r"\bnot\b", r"\btoo (?:long|short|much|many|formal|verbose)\b",
        r"\balways\b", r"\bfrom now on\b"]
STRONG_RE = [re.compile(p, re.I) for p in STRONG]
WEAK_RE = [re.compile(p, re.I) for p in WEAK]

REDACT = [
    (re.compile(r"\b(sk|pk|rk)-[A-Za-z0-9_\-]{16,}"), "[key]"),
    (re.compile(r"\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}"), "[key]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[key]"),
    (re.compile(r"(?i)\b([A-Z0-9_]*(?:api[_-]?key|token|secret|password|passwd)[A-Z0-9_]*)(\s*[=:]\s*)\S+"), r"\1\2[redacted]"),
    (re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"), "[email]"),
]
REMINDER_RE = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)
INTERRUPT = "[Request interrupted by user"
EXIT_RE = re.compile(r"^Exit code \d+$")
STOPWORDS = set("""the and for that this with you your can could would should please have has had are was were
will from into them they then than what when where which who how why not but all any out use using make made
get got let its it's i'm our also just some more like want need does did there here about over each""".split())


def redact(text):
    for rx, repl in REDACT:
        text = rx.sub(repl, text)
    return text


def clip(text, n):
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def norm_path(p):
    return str(p).replace("\\", "/").rstrip("/").casefold()


def under(cwd, roots):
    c = norm_path(cwd)
    return any(c == r or c.startswith(r + "/") for r in roots)


def parse_ts(s):
    if not s:
        return None
    try:
        t = dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def iso(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def short_id(*parts):
    return hashlib.sha1("\x1f".join(parts).encode("utf-8")).hexdigest()[:10]


def iter_records(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if isinstance(rec, dict):
                yield rec


def user_text(rec):
    """The author's own words in a user record, or None for tool results, meta and wrappers."""
    content = (rec.get("message") or {}).get("content")
    if isinstance(content, list):
        if any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            return None
        content = "\n".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    if not isinstance(content, str):
        return None
    text = REMINDER_RE.sub("", content).strip()
    return text or None


def score_correction(text, after_interrupt):
    head = text[:400]
    strong = sum(1 for rx in STRONG_RE if rx.search(head))
    weak = sum(1 for rx in WEAK_RE if rx.search(head))
    return 2 * strong + min(weak, 3) + (2 if after_interrupt else 0)


def read_session(path, since):
    """Return (cwd, session_id, prompts, errors) for one transcript, limited to records after `since`."""
    cwd = sid = None
    prompts, errors = [], []
    tool_names = {}
    last_text, skill, files, activity, interrupted = "", None, [], False, False
    for rec in iter_records(path):
        if rec.get("isSidechain"):
            continue
        cwd = cwd or rec.get("cwd")
        sid = sid or rec.get("sessionId")
        kind = rec.get("type")
        ts = parse_ts(rec.get("timestamp"))
        if kind == "assistant":
            activity = True
            skill = rec.get("attributionSkill") or skill
            for b in (rec.get("message") or {}).get("content") or []:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "text" and b.get("text", "").strip():
                    last_text = b["text"]
                elif b.get("type") == "tool_use":
                    tool_names[b.get("id")] = b.get("name", "?")
                    inp = b.get("input") or {}
                    if b.get("name") == "Skill" and inp.get("skill"):
                        skill = inp["skill"]
                    fp = inp.get("file_path")
                    if b.get("name") in ("Edit", "Write", "NotebookEdit") and fp and fp not in files:
                        files.append(fp)
        elif kind == "user" and not rec.get("isMeta"):
            content = (rec.get("message") or {}).get("content")
            if isinstance(content, list):
                for b in content:
                    if isinstance(b, dict) and b.get("type") == "tool_result" and b.get("is_error") and ts and ts >= since:
                        body = b.get("content")
                        if isinstance(body, list):
                            body = "\n".join(x.get("text", "") for x in body if isinstance(x, dict))
                        lines = [ln.strip() for ln in str(body or "").splitlines() if ln.strip()]
                        # a shell's bare "Exit code 1" says nothing; the next line names the failure
                        first = next((ln for ln in lines if not EXIT_RE.match(ln)), lines[0] if lines else "")
                        errors.append({"tool": tool_names.get(b.get("tool_use_id"), "?"), "line": first, "ts": ts})
            text = user_text(rec)
            if text is None:
                continue
            if text.startswith(INTERRUPT):
                interrupted = True
                continue
            if text.startswith("<") or text.startswith("Base directory for this skill"):
                continue  # a slash command, a notification or a skill body, not the author's prose
            if ts and ts >= since:
                prompts.append({"uuid": rec.get("uuid") or "", "ts": ts, "text": text, "before": last_text,
                                "skill": skill, "files": files[-5:], "follows_work": activity,
                                "after_interrupt": interrupted})
            last_text, files, activity, interrupted = "", [], False, False
    return cwd, sid or path.stem, prompts, errors


def tokens(text):
    text = re.sub(r"https?://\S+|[A-Za-z]:[\\/]\S+|\S+[\\/]\S+", " ", text.lower())
    return frozenset(w for w in re.findall(r"[a-z][a-z'\-]{2,}", text) if w not in STOPWORDS)


def cluster_repeats(items, threshold=0.6, min_sessions=2):
    """Greedy clustering of prompts by token overlap; a cluster counts only across distinct sessions."""
    clusters = []
    for it in items:
        tk = it["tokens"]
        if len(tk) < 4:
            continue
        for c in clusters:
            inter = len(tk & c["tokens"])
            if inter and inter / len(tk | c["tokens"]) >= threshold:
                c["items"].append(it)
                break
        else:
            clusters.append({"tokens": tk, "items": [it]})
    out = []
    for c in clusters:
        sessions = sorted({i["session"] for i in c["items"]})
        if len(sessions) >= min_sessions:
            out.append({"id": "r" + short_id(*sorted(c["tokens"])), "sessions": len(sessions), "count": len(c["items"]),
                        "examples": [clip(redact(i["text"]), 300) for i in c["items"][:3]],
                        "last_seen": iso(max(i["ts"] for i in c["items"]))})
    return sorted(out, key=lambda c: (-c["sessions"], -c["count"]))


def load_state(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    data.setdefault("last_run", None)
    data.setdefault("seen", {})
    return data


def save_state(path, state):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def scan(projects_dir, roots, since, seen=(), limit=40, min_error_count=3, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    roots = [norm_path(r) for r in roots]
    corrections, repeat_items, error_groups = [], [], {}
    sessions = 0
    seen_uuids = set()  # a resumed or forked session copies its history: count each prompt once
    for path in sorted(Path(projects_dir).glob("*/*.jsonl")):
        try:
            if dt.datetime.fromtimestamp(path.stat().st_mtime, dt.timezone.utc) < since:
                continue
        except OSError:
            continue
        cwd, sid, prompts, errors = read_session(path, since)
        if not cwd or not under(cwd, roots):
            continue
        sessions += 1
        for p in prompts:
            if p["uuid"] and p["uuid"] in seen_uuids:
                continue
            seen_uuids.add(p["uuid"])
            repeat_items.append({"session": sid, "ts": p["ts"], "text": p["text"], "tokens": tokens(p["text"][:600])})
            if not p["follows_work"]:
                continue
            score = score_correction(p["text"], p["after_interrupt"])
            if score < 2:
                continue
            corrections.append({"id": "c" + short_id(sid, p["uuid"], p["text"][:80]), "score": score, "session": sid,
                                "at": iso(p["ts"]), "skill": p["skill"], "files": p["files"],
                                "after_interrupt": p["after_interrupt"],
                                "claude_said": clip(redact(p["before"]), 300), "author_said": clip(redact(p["text"]), 600)})
        for e in errors:
            line = clip(redact(re.sub(r"\d+", "#", e["line"])), 140)
            g = error_groups.setdefault((e["tool"], line), {"count": 0, "sessions": set(), "last": e["ts"]})
            g["count"] += 1
            g["sessions"].add(sid)
            g["last"] = max(g["last"], e["ts"])
    seen = set(seen)
    corrections = [c for c in corrections if c["id"] not in seen]
    corrections.sort(key=lambda c: (-c["score"], c["at"]))
    errors = [{"id": "e" + short_id(tool, line), "tool": tool, "error": line, "count": g["count"],
               "sessions": len(g["sessions"]), "last_seen": iso(g["last"])}
              for (tool, line), g in error_groups.items() if g["count"] >= min_error_count]
    errors = sorted((e for e in errors if e["id"] not in seen), key=lambda e: -e["count"])
    repeats = [r for r in cluster_repeats(repeat_items) if r["id"] not in seen]
    return {"window_start": iso(since), "window_end": iso(now), "sessions_scanned": sessions,
            "corrections_total": len(corrections), "corrections": corrections[:limit],
            "repeats": repeats[:limit], "errors": errors[:limit]}


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--state", default=str(DEFAULT_STATE), help="state file (default: .claude/session-review/state.json)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sc = sub.add_parser("scan", help="print candidates as JSON")
    sc.add_argument("--projects-dir", default=str(DEFAULT_PROJECTS))
    sc.add_argument("--cwd", action="append", default=[], help="also include sessions started in this directory (repeatable)")
    sc.add_argument("--since", help="ISO time; default is the last marked run, else --days back")
    sc.add_argument("--days", type=int, default=DEFAULT_DAYS)
    sc.add_argument("--limit", type=int, default=40)
    sc.add_argument("--include-seen", action="store_true", help="also show candidates already marked")
    sc.add_argument("--out", help="write the JSON here instead of stdout (use a scratch path, never the repo)")
    mk = sub.add_parser("mark", help="record verdicts and the end of the reviewed window")
    mk.add_argument("--through", required=True, help="the scan's window_end")
    mk.add_argument("verdicts", nargs="*", help="<id>:accepted or <id>:dismissed")
    sub.add_parser("status", help="show the last run and how many candidates are marked")
    args = ap.parse_args(argv)
    state = load_state(args.state)

    if args.cmd == "status":
        counts = {v: sum(1 for s in state["seen"].values() if s.get("verdict") == v) for v in VERDICTS}
        print(json.dumps({"last_run": state["last_run"], **counts}, indent=2))
        return 0

    if args.cmd == "mark":
        through = parse_ts(args.through)
        if not through:
            ap.error("--through must be an ISO time, as printed in the scan's window_end")
        pairs = []
        for v in args.verdicts:
            cid, _, verdict = v.partition(":")
            if not cid or verdict not in VERDICTS:
                ap.error(f"bad verdict {v!r}: use <id>:accepted or <id>:dismissed")
            pairs.append((cid, verdict))
        for cid, verdict in pairs:
            state["seen"][cid] = {"verdict": verdict, "at": iso(dt.datetime.now(dt.timezone.utc))}
        state["last_run"] = iso(through)
        save_state(args.state, state)
        print(f"marked {len(pairs)}; next scan starts at {state['last_run']}")
        return 0

    now = dt.datetime.now(dt.timezone.utc)
    since = parse_ts(args.since) or parse_ts(state["last_run"]) or now - dt.timedelta(days=args.days)
    if args.since and not parse_ts(args.since):
        ap.error("--since must be an ISO time")
    seen = () if args.include_seen else state["seen"].keys()
    report = scan(args.projects_dir, [REPO_ROOT, *args.cwd], since, seen=seen, limit=args.limit, now=now)
    text = json.dumps(report, indent=2, ensure_ascii=False)
    if args.out:
        out = Path(args.out).resolve()
        if under(out, [norm_path(REPO_ROOT)]):
            ap.error("--out must be outside the repo: the report quotes session text")
        out.write_text(text + "\n", encoding="utf-8")
        print(f"wrote {out}: {report['sessions_scanned']} sessions, {report['corrections_total']} corrections, "
              f"{len(report['repeats'])} repeats, {len(report['errors'])} errors")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
