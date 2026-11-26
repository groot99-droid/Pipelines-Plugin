"""Write a kit.json for `ve compose --kit` from local WAVs (rebuilt sounds or any others).

    ve resound kit kit.json kick=hit.wav snare=snap.wav bass=drone.wav:A1 lead=meow.wav

A drum slot (kick, snare, hat, ohat, crash) takes the file as it is. A pitched slot (bass, chords, lead) needs a
root note; when none is given it is measured with YIN (ve tune's tracker) as the median pitch of the voiced
frames, and the kit records that it was measured and how much of the sound was voiced. Paths in the kit are
relative to it, and every file's sha256 is recorded, so compose refuses a file that has changed since."""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np

from .. import compose as C
from .. import tune as T
from .cutlist import ResoundError, sha256_file


def parse_slot(arg: str) -> tuple[str, Path, str | None]:
    if "=" not in arg:
        raise ResoundError(f"{arg!r}: write SLOT=PATH or SLOT=PATH:ROOT (e.g. bass=drone.wav:A1)")
    slot, rest = arg.split("=", 1)
    root = None
    head, _, tail = rest.rpartition(":")
    if head and tail and os.sep not in tail and "." not in tail:
        rest, root = head, tail
    return slot.strip(), Path(rest), root


def measure_root(path: Path, sr: int = 44100) -> dict:
    x = T.load_mono(path, sr)
    f0, _ = T.yin(x[: sr * 30], sr)
    voiced = f0[f0 > 0]
    if voiced.size < 5:
        return {"root_hz": None, "voiced_share": round(float((f0 > 0).mean()) if f0.size else 0.0, 3)}
    hz = float(np.median(voiced))
    return {"root_hz": round(hz, 3), "root": C.midi_name(int(round(float(np.asarray(T.hz_to_midi(hz)))))),
            "voiced_share": round(float((f0 > 0).mean()), 3)}


def write_kit(out: Path, slots: list[tuple[str, Path, str | None]]) -> dict:
    out = Path(out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    kit = {"version": 1, "kind": "compose-kit", "slots": {}}
    for slot, wav, root in slots:
        if slot not in C.KIT_DRUMS + C.KIT_PITCHED:
            raise ResoundError(f"slot {slot!r}: slots are {', '.join(C.KIT_DRUMS + C.KIT_PITCHED)}")
        wav = Path(wav).resolve()
        if not wav.is_file():
            raise ResoundError(f"{wav} does not exist")
        d = {"wav": os.path.relpath(wav, out.parent), "sha256": sha256_file(wav)}
        if slot in C.KIT_PITCHED:
            if root:
                try:
                    C.note_to_midi(root)
                except C.ComposeError as exc:
                    raise ResoundError(f"slot {slot}: {exc}") from None
                d["root"] = root
                d["root_from"] = "given"
            else:
                m = measure_root(wav)
                if not m["root_hz"]:
                    raise ResoundError(f"slot {slot}: {wav.name} has no clear pitch (voiced {m['voiced_share']:.0%}); "
                                       f"give a root, e.g. {slot}=PATH:A2")
                d.update({"root_hz": m["root_hz"], "root": m["root"], "root_from": "measured (YIN median)",
                          "voiced_share": m["voiced_share"]})
        kit["slots"][slot] = d
    if not kit["slots"]:
        raise ResoundError("a kit needs at least one slot")
    out.write_text(json.dumps(kit, indent=1) + "\n", encoding="utf-8")
    return kit
