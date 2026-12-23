#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Runs the ui-design catalogue's own search for the JavaScript parity test.

    python ui_design_parity_helper.py <catalog scripts folder>   (JSON on stdin, JSON on stdout)

It imports the tool's core.py as it is and calls its public search() and
search_stack(). Row ids and per-row scores are not part of the tool's output, so
this file watches three of the tool's inner calls (it does not change what they
return) to learn which rows were ranked and with what score. Nothing is written.
"""
import hashlib
import json
import re
import sys
import unicodedata


def load_core(scripts_dir):
    sys.path.insert(0, scripts_dir)
    import core  # noqa: E402  (the tool, read-only)
    return core


class Watch:
    """Records, for one search, the ranked list, the rows it ranked and any row projected."""

    def __init__(self, core):
        self.core = core
        self.reset()
        self._detail = core._search_csv_detailed
        self._get = core._get_bm25
        self._project = core._project_row
        self._score = core.BM25.score
        watch = self

        def detailed(*a, **k):
            watch.in_detail = True
            try:
                return watch._detail(*a, **k)
            finally:
                watch.in_detail = False

        def get_bm25(filepath, search_cols, data, *a, **k):
            if watch.in_detail:
                watch.data = data
            return watch._get(filepath, search_cols, data, *a, **k)

        def project(row, columns):
            watch.projected.append(row)
            return watch._project(row, columns)

        def score(index, query):
            ranked = watch._score(index, query)
            if watch.in_detail and watch.ranked is None:
                watch.ranked = ranked
            return ranked

        core._search_csv_detailed = detailed
        core._get_bm25 = get_bm25
        core._project_row = project
        core.BM25.score = score

    def reset(self):
        self.in_detail = False
        self.data = None
        self.ranked = None
        self.projected = []


def row_ids(core, filepath):
    rows = core._load_csv(filepath)
    return {id(row): n for n, row in enumerate(rows)}


def run_search(core, watch, op):
    watch.reset()
    n = op.get("n", core.MAX_RESULTS)
    if op["op"] == "stack":
        out = core.search_stack(op["query"], op["stack"], n, diagnostics=True)
        filepath = core.DATA_DIR / core.STACK_CONFIG[op["stack"]]["file"]
    else:
        out = core.search(op["query"], op["domain"], n, diagnostics=True)
        filepath = core.DATA_DIR / core.CSV_CONFIG[op["domain"]]["file"]
    if "results" not in out:
        return {"error": out.get("error", "no results key")}
    ids = row_ids(core, filepath)
    diag = out.get("diagnostics", {})
    count = out["count"]
    result_ids, scores = [], []
    matched = 0
    if watch.ranked is not None:
        matched = sum(1 for _, s in watch.ranked if s > 0)
    if count and watch.ranked is not None and not watch.projected:
        for idx, score in watch.ranked[:n]:
            if score <= 0:
                continue
            result_ids.append(ids[id(watch.data[idx])])
            scores.append(score)
    elif count:
        result_ids = [ids[id(row)] for row in watch.projected]
        scores = [None] * len(result_ids)
        matched = len(result_ids)
    if len(result_ids) != count:
        return {"error": "helper could not map the tool's results to rows"}
    return {
        "count": count,
        "ids": result_ids,
        "scores": scores,
        "matched": matched,
        "abstained": bool(diag.get("abstained", False)),
        "reason": diag.get("reason"),
        "search_query": diag.get("search_query"),
        "rewrites": diag.get("query_rewrites", []),
        "top_score": diag.get("top_score"),
        "coverage": diag.get("token_coverage"),
        "redirect": out.get("redirect"),
        "suggestions": out.get("suggestions", []),
    }


def table_hashes(core, op):
    """sha256 of the kept columns of every row, so the JSON data can be compared to the CSVs."""
    def digest(filepath, columns):
        rows = core._load_csv(filepath)
        h = hashlib.sha256()
        for row in rows:
            h.update("\x1f".join(str(row[c]) for c in columns).encode("utf-8"))
            h.update(b"\x1e")
        return {"rows": len(rows), "sha256": h.hexdigest()}

    out = {"domains": {}, "stacks": {}, "search_cols": {}, "floors": {}}
    for domain, columns in op["domains"].items():
        cfg = core.CSV_CONFIG[domain]
        out["domains"][domain] = digest(core.DATA_DIR / cfg["file"], columns)
        out["search_cols"][domain] = cfg["search_cols"]
        out["floors"][domain] = core._SEARCH_THRESHOLDS[domain]
    for stack in op["stacks"]:
        out["stacks"][stack] = digest(core.DATA_DIR / core.STACK_CONFIG[stack]["file"], op["stack_columns"])
    out["stack_list"] = list(core.STACK_CONFIG.keys())
    out["domain_list"] = list(core.CSV_CONFIG.keys())
    out["stack_search_cols"] = core._STACK_COLS["search_cols"]
    out["stack_threshold"] = core._STACK_THRESHOLD
    out["stopwords"] = sorted(core._STOPWORDS)
    out["synonyms"] = core._SYNONYMS
    out["rewrites"] = {d: {k: v for k, v in m.items() if v} for d, m in core._DOMAIN_QUERY_REWRITES.items()}
    out["keywords"] = {d: k for d, k in core._domain_keywords().items() if d != "product"}
    out["stack_versions"] = {s: list(v) for s, v in core.STACK_CURRENT_VERSIONS.items()}
    out["stack_names"] = core._STACK_QUERY_NAMES
    out["legacy_only"] = sorted(core.LEGACY_ONLY_STACKS)
    out["max_results"] = core.MAX_RESULTS
    return out


def ranges(pred):
    out, start = [], None
    for cp in range(0x110000):
        if 0xD800 <= cp <= 0xDFFF:
            ok = False
        else:
            ok = pred(chr(cp))
        if ok and start is None:
            start = cp
        elif not ok and start is not None:
            out.append([start, cp - 1])
            start = None
    if start is not None:
        out.append([start, 0x10FFFF])
    return out


def text_facts():
    """What Python treats as a word character, as white space and as unassigned; and its case folding."""
    word = re.compile(r"\w")
    fold = {}
    for cp in range(0x110000):
        if 0xD800 <= cp <= 0xDFFF:
            continue
        c = chr(cp)
        if c.casefold() != c.lower():
            fold[format(cp, "x")] = c.casefold()
    return {
        "unicode": unicodedata.unidata_version,
        "word": ranges(lambda c: bool(word.match(c))),
        "space": ranges(lambda c: c.isspace()),
        "unassigned": ranges(lambda c: unicodedata.category(c) == "Cn"),
        "casefold": fold,
    }


def main():
    core = load_core(sys.argv[1])
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    watch = Watch(core)
    answers = []
    for op in request["ops"]:
        if op["op"] in ("domain", "stack"):
            answers.append(run_search(core, watch, op))
        elif op["op"] == "tables":
            answers.append(table_hashes(core, op))
        elif op["op"] == "text":
            answers.append(text_facts())
        elif op["op"] == "strings":
            answers.append({
                "lower": [s.lower() for s in op["strings"]],
                "casefold": [s.casefold() for s in op["strings"]],
                "tokens": [core.BM25().tokenize(s) for s in op["strings"]],
            })
        else:
            answers.append({"error": "unknown op"})
    sys.stdout.buffer.write(json.dumps({"answers": answers}, ensure_ascii=True).encode("ascii"))


if __name__ == "__main__":
    main()
