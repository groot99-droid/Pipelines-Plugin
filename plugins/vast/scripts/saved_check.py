#!/usr/bin/env python3
"""Says whether everything on a rented box is saved elsewhere, before the box is destroyed. Fails closed.

    python saved_check.py box.tsv saved.tsv [--min-files N]

Both files hold one line per file: sha256 <TAB> size <TAB> path. Make box.tsv fresh on the box, and saved.tsv from the
destination itself (the downloaded copies, or the manifests read back from the remote), never from the box's own log of
what it sent. Split files count once, with the size and sha256 of the whole file.

READY (exit 0) only when the box list is readable, holds at least --min-files files, and every one of them is in the
saved list with the same size and sha256. Anything else, an empty or missing list included, is NOT READY (exit 1).
It never contacts, stops or destroys anything.
"""
import argparse
import re
import sys
from pathlib import Path


def read(path):
    """{path: (sha256, size)}; raises ValueError on an unreadable, empty or malformed list."""
    try:
        text = Path(path).read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as error:
        raise ValueError(f"cannot read {path}: {error}") from None
    rows = {}
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        parts = line.split("\t", 2)
        if len(parts) != 3 or not re.fullmatch(r"[0-9a-fA-F]{64}", parts[0]) or not parts[1].isdigit() or not parts[2]:
            raise ValueError(f"{path} line {number} is not sha256<TAB>size<TAB>path")
        rows[parts[2]] = (parts[0].lower(), int(parts[1]))
    if not rows:
        raise ValueError(f"{path} lists no files")
    return rows


def check(box_list, saved_list, min_files=1):
    """(ready, lines to show)"""
    try:
        box, saved = read(box_list), read(saved_list)
    except ValueError as error:
        return False, [str(error)]
    lines = [f"{len(box)} files on the box, {len(saved)} in the saved list"]
    missing = sorted(p for p in box if p not in saved)
    changed = sorted(p for p in box if p in saved and saved[p] != box[p])
    if len(box) < min_files:
        lines.append(f"expected at least {min_files} files on the box")
    for label, paths in (("not saved", missing), ("saved copy differs", changed)):
        if paths:
            lines.append(f"{len(paths)} {label}:")
            lines += ["  " + p for p in paths[:20]] + (["  ..."] if len(paths) > 20 else [])
    return not missing and not changed and len(box) >= min_files, lines


def main(argv=None):
    parser = argparse.ArgumentParser(description="is everything on the box saved elsewhere?")
    parser.add_argument("box_list")
    parser.add_argument("saved_list")
    parser.add_argument("--min-files", type=int, default=1)
    args = parser.parse_args(argv)
    ready, lines = check(args.box_list, args.saved_list, args.min_files)
    print("\n".join(lines))
    print("READY" if ready else "NOT READY")
    return 0 if ready else 1


if __name__ == "__main__":
    sys.exit(main())
