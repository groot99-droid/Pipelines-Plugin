"""`au compose`: write a short piece of music and render every part as its own stem, with the MIDI beside it.

    arrange  a key, a tempo, a style and a chord progression (chord symbols "Am F C G" or numerals "i VI III VII",
             one chord per bar) become note events for four parts: drums, bass, chords and lead. The notes are
             generated from a seed, so the same settings give the same song. Sections (intro, main, outro and a
             one-bar ending on the tonic) decide which parts play where
    song     every note is written to song.json. Re-render it with --spec; a part whose notes you edited by hand
             is kept as written (each part carries a digest of the notes it was generated with), the others are
             generated again from the settings, so a changed key or seed still applies to them
    render   a small numpy synthesiser: band-limited wavetables (so no aliasing), envelopes, synthesised drums,
             a constant-power pan and a convolution reverb from a seeded noise tail. No SoundFont, no network,
             no model. With --kit kit.json, chosen slots play local WAVs instead: a drum slot (kick, snare, hat,
             ohat, crash) replaces that synthesised hit; a pitched slot (bass, chords, lead) is resampled from
             its root note to every pitch it plays
    stems    stems/<part>.wav (stereo, all the same length, all starting at 0, so they line up in any DAW),
             mix.wav (exactly their sum), song.mid (one track per part, drums on channel 10) and midi/<part>.mid
    check    the "scope": every stem is read back from disk and measured (peak, RMS, clipped samples, silence);
             the mix is nulled against the sum of the stems; its loudness (ffmpeg ebur128) and its stereo
             correlation are measured; the lead stem's pitch is tracked (YIN, from au tune) and its key detected
             and compared with the one asked for; and scope.png draws the arrangement as a piano roll, each stem's
             waveform and a goniometer of the mix. Read scope.png and spectrum.png: they are how you hear it.

4/4 only. Without a kit it sounds like a well-programmed synth arrangement, not a produced record. Needs only the base
install (numpy, Pillow, ffmpeg).
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from audiotools.core import tune as T

PARTS = ("drums", "bass", "chords", "lead")
STEPS = 16                                  # sixteenth notes per 4/4 bar
DRUM_NOTES = {"kick": 36, "snare": 38, "hat": 42, "ohat": 46, "crash": 49}
_DRUM_BY_NUM = {v: k for k, v in DRUM_NOTES.items()}

# One bar of each pattern, 16 steps: x = hit, o = soft hit, . = rest.
STYLES = {
    "pop": dict(tempo=100, swing=0.5, rt60=1.4,
                kick="x.....x.x.......", snare="....x.......x...", hat="x.x.x.x.x.x.x.x.", ohat="..............x.",
                bass="x.....x.x.....x.", chords="x.......x.......", chord_inst="keys", lead_inst="lead",
                lead_rhythms=[[(0, 4), (4, 2), (6, 2), (8, 6), (14, 2)], [(0, 2), (2, 2), (4, 4), (10, 2), (12, 4)],
                              [(2, 2), (4, 2), (6, 2), (8, 4), (12, 4)], [(0, 3), (3, 3), (6, 2), (8, 8)]]),
    "lofi": dict(tempo=80, swing=0.6, rt60=1.0,
                 kick="x.......x.x.....", snare="....x.......x...", hat="x.xox.xox.xox.xo", ohat="",
                 bass="x.........x...x.", chords="x.........x.....", chord_inst="keys", lead_inst="keys",
                 lead_rhythms=[[(0, 6), (6, 2), (10, 6)], [(2, 2), (4, 4), (10, 2), (12, 4)],
                               [(0, 2), (2, 2), (4, 8), (14, 2)]]),
    "rock": dict(tempo=120, swing=0.5, rt60=1.2,
                 kick="x.......x.x.....", snare="....x.......x...", hat="x.x.x.x.x.x.x.x.", ohat="",
                 bass="x.x.x.x.x.x.x.x.", chords="x.x.x.x.x.x.x.x.", chord_inst="power", lead_inst="lead",
                 lead_rhythms=[[(0, 4), (4, 4), (8, 4), (12, 4)], [(0, 2), (2, 2), (4, 4), (8, 8)],
                               [(0, 6), (6, 2), (8, 6), (14, 2)]]),
    # Hyperpop: 150-170 bpm, a sliding distorted 808 that follows the kick, fast hats with 32nd and triplet rolls,
    # supersaw chords, the chords and 808 ducked under the kick, and abrupt stops before each new section.
    "hyperpop": dict(tempo=160, swing=0.5, rt60=0.9,
                     kick="x.....x...x.....", snare="....x.......x...", hat="x.x.x.x.x.xxx.x.", ohat="",
                     bass="x.....x...x.....", chords="x.......x.......", chord_inst="supersaw", lead_inst="lead",
                     bass_inst="808", rolls=True, slide=True, stops=True, crash=False, tempo_range=(150, 170),
                     duck={"chords": 9.0, "bass": 5.0},
                     variants={"half": dict(kick="x.........x.....", snare="........x.......",
                                            hat="x...x...x...x.x.", bass="x.........x.....")},
                     lead_rhythms=[[(0, 2), (2, 2), (4, 1), (5, 1), (6, 2), (8, 2), (10, 2), (12, 4)],
                                   [(0, 1), (1, 1), (2, 2), (4, 2), (6, 2), (8, 3), (11, 1), (12, 4)],
                                   [(0, 3), (3, 3), (6, 2), (8, 2), (10, 2), (12, 2), (14, 2)]]),
    "ambient": dict(tempo=70, swing=0.5, rt60=3.5,
                    kick="x...............", snare="", hat="", ohat="",
                    bass="x...............", chords="x...............", chord_inst="pad", lead_inst="lead",
                    lead_rhythms=[[(0, 8), (8, 8)], [(0, 16)], [(0, 12), (12, 4)]]),
}
CADENCE = [(0, 4), (4, 4), (8, 8)]          # the last bar of a phrase ends on a long note
GM_PROGRAM = {"bass": 33, "keys": 4, "pad": 89, "lead": 80, "power": 29, "808": 38, "supersaw": 81, "piano": 0,
              "violin": 48, "cello": 42, "sax": 66}
PAN = {"drums": 0.0, "bass": 0.0, "chords": -0.3, "lead": 0.2}
GAIN_DB = {"drums": 0.0, "bass": -1.5, "chords": -7.0, "lead": -5.0}
WET = {"drums": 0.06, "bass": 0.0, "chords": 0.22, "lead": 0.2}
RANGE = {"bass": (33, 45), "chords": (52, 72), "lead": (62, 81)}

CHORD_QUALITIES = {
    "": (0, 4, 7), "maj": (0, 4, 7), "m": (0, 3, 7), "min": (0, 3, 7), "dim": (0, 3, 6), "o": (0, 3, 6),
    "°": (0, 3, 6), "aug": (0, 4, 8), "+": (0, 4, 8), "sus2": (0, 2, 7), "sus4": (0, 5, 7), "5": (0, 7),
    "6": (0, 4, 7, 9), "m6": (0, 3, 7, 9), "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "m7": (0, 3, 7, 10),
    "m7b5": (0, 3, 6, 10), "dim7": (0, 3, 6, 9), "add9": (0, 4, 7, 14), "madd9": (0, 3, 7, 14),
}
_CHORD_RE = re.compile(r"^([A-Ga-g])([#b]?)(.*)$")
_ROMAN_RE = re.compile(r"^([b#]?)(VII|VI|IV|V|III|II|I|vii|vi|iv|v|iii|ii|i)(.*)$")
_ROMAN = {"i": 0, "ii": 1, "iii": 2, "iv": 3, "v": 4, "vi": 5, "vii": 6}
_NOTE_RE = re.compile(r"^([A-Ga-g])([#b]?)(-?\d)$")
DEFAULT_PROGRESSION = {"major": "I V vi IV", "minor": "i VI III VII", "dorian": "i IV i VII",
                       "mixolydian": "I bVII IV I", "lydian": "I II vii I", "phrygian": "i bII i VII",
                       "harmonic-minor": "i iv V i", "melodic-minor": "i IV V i"}


class ComposeError(Exception):
    pass


# ── keys, chords and notes ───────────────────────────────────────────────────

@dataclass
class Key:
    name: str
    tonic: int                  # pitch class
    mode: str
    scale: tuple[int, ...]      # the mode's intervals from the tonic, in order
    pcs: tuple[int, ...]        # sorted pitch classes


def parse_compose_key(spec: str) -> Key:
    """A tonic and a mode: 'A minor', 'F# major', 'Bb dorian', 'Em'. A bare note list is refused: composing needs
    to know which note is home."""
    try:
        name, pcs = T.parse_key(spec)
    except T.TuneError as exc:
        raise ComposeError(str(exc)) from None
    words = name.split(" ")
    if len(words) != 2 or words[1] not in T.SCALES or words[1] == "chromatic":
        raise ComposeError(f"name a key with a tonic and a mode, like 'A minor' or 'D dorian' (got {spec!r})")
    mode = {"ionian": "major", "aeolian": "minor"}.get(words[1], words[1])
    return Key(f"{words[0]} {mode}", T.NOTE_NAMES.index(words[0]), mode, T.SCALES[mode], pcs)


def note_to_midi(n) -> int:
    """A MIDI number, or a name with octave: 'A4' = 69, 'C#3', 'Bb2'."""
    if isinstance(n, (int, float)) and not isinstance(n, bool):
        return int(n)
    s = str(n).strip()
    if s.isdigit():
        return int(s)
    m = _NOTE_RE.match(s)
    if not m:
        raise ComposeError(f"not a note: {n!r} (use a MIDI number or a name like 'A4')")
    pc = T._pc(m.group(1) + m.group(2))
    return (int(m.group(3)) + 1) * 12 + pc


def midi_name(m: int) -> str:
    return f"{T.NOTE_NAMES[m % 12]}{m // 12 - 1}"


def parse_chord(sym: str, key: Key) -> tuple[int, tuple[int, ...]]:
    """'Am', 'F', 'G7', 'Cmaj7', 'Bdim', 'Dsus4', or a numeral in the key: 'i', 'VI', 'bVII', 'V7', 'ii°'.
    Returns (root pitch class, the chord's pitch classes with the root first)."""
    s = sym.strip()
    m = _ROMAN_RE.match(s)
    if m and (m.group(3) in ("", "7", "maj7", "°", "o", "dim", "sus2", "sus4", "°7", "dim7", "m7b5", "ø")):
        if len(key.scale) != 7:
            raise ComposeError(f"numerals need a seven-note mode; {key.name} has {len(key.scale)} notes")
        acc, num, suffix = m.groups()
        deg = _ROMAN[num.lower()]
        root = (key.tonic + key.scale[deg] + {"b": -1, "#": 1, "": 0}[acc]) % 12
        upper = num.isupper()
        if suffix in ("°", "o", "dim"):
            q = "dim"
        elif suffix in ("°7", "dim7"):
            q = "dim7"
        elif suffix in ("m7b5", "ø"):
            q = "m7b5"
        elif suffix == "7":
            q = "7" if upper else "m7"
        elif suffix in ("maj7", "sus2", "sus4"):
            q = suffix
        else:
            q = "" if upper else "m"
        return root, tuple((root + i) % 12 for i in CHORD_QUALITIES[q])
    m = _CHORD_RE.match(s)
    if not m or m.group(3) not in CHORD_QUALITIES:
        raise ComposeError(f"not a chord: {sym!r} (e.g. Am, F, G7, Cmaj7, Bdim, or a numeral like vi or bVII)")
    root = T._pc(m.group(1).upper() + m.group(2))
    return root, tuple((root + i) % 12 for i in CHORD_QUALITIES[m.group(3)])


def progression_tokens(prog) -> list[str]:
    if isinstance(prog, str):
        prog = prog.replace("|", " ").replace(",", " ").split()
    toks = [str(t) for t in prog if str(t).strip()]
    if not toks:
        raise ComposeError("empty progression")
    return toks


# ── arrangement ──────────────────────────────────────────────────────────────

@dataclass
class Note:
    start: float        # beats from the start of the song
    pitch: int          # MIDI number (drums: General MIDI drum number)
    dur: float          # beats
    vel: float          # 0..1

    def row(self, part: str) -> list:
        p = _DRUM_BY_NUM.get(self.pitch, self.pitch) if part == "drums" else midi_name(self.pitch)
        return [round(self.start, 4), p, round(self.dur, 4), round(self.vel, 3)]


@dataclass
class Bar:
    index: int
    section: str
    parts: tuple[str, ...]
    root: int
    chord: tuple[int, ...]
    symbol: str
    first_of_section: bool
    pos_in_section: int
    section_bars: int


@dataclass
class Song:
    title: str = "untitled"
    style: str = "pop"
    tempo: float = 100.0
    key: str = "A minor"
    ref: float = 440.0
    seed: int = 1
    swing: float = 0.5
    progression: list[str] = field(default_factory=list)
    sections: list[dict] = field(default_factory=list)
    parts: dict = field(default_factory=dict)        # part -> {"auto": bool, "digest": str, "notes": [...]}


def default_sections(bars: int, style: str, parts: tuple[str, ...]) -> list[dict]:
    if bars < 1:
        raise ComposeError("--bars must be at least 1")
    if style == "hyperpop" and bars >= 6:
        # Short sections that switch abruptly: an intro without drums, the drop, a half-time switch, the drop again.
        intro = [p for p in parts if p in ("chords", "lead")] or list(parts)
        sec = [{"name": "intro", "bars": 2, "parts": intro}]
        rest = bars - 2
        if rest >= 8:
            half = 4 if rest >= 12 else 2
            sec += [{"name": "drop", "bars": 4, "parts": list(parts)},
                    {"name": "half", "bars": half, "parts": list(parts)},
                    {"name": "drop2", "bars": rest - 4 - half, "parts": list(parts)}]
        else:
            sec.append({"name": "drop", "bars": rest, "parts": list(parts)})
        end = [p for p in parts if p in ("chords", "bass")] or list(parts)
        sec.append({"name": "end", "bars": 1, "parts": end, "progression": ["tonic"]})
        return sec
    if bars < 12:
        sec = [{"name": "main", "bars": bars, "parts": list(parts)}]
    else:
        intro = [p for p in parts if p in (("chords",) if style == "ambient" else ("chords", "drums"))]
        outro = [p for p in parts if p in ("chords", "bass")]
        sec = [{"name": "intro", "bars": 4, "parts": intro or list(parts)},
               {"name": "main", "bars": bars - 8, "parts": list(parts)},
               {"name": "outro", "bars": 4, "parts": outro or list(parts)}]
    end = [p for p in parts if p in ("chords", "bass")] or list(parts)
    sec.append({"name": "end", "bars": 1, "parts": end, "progression": ["tonic"]})
    return sec


def _tonic_symbol(key: Key) -> str:
    third = 4 if 4 in key.scale else 3
    return T.NOTE_NAMES[key.tonic] + ("" if third == 4 else "m")


def lay_out_bars(song: Song, key: Key) -> list[Bar]:
    bars = []
    main_prog = progression_tokens(song.progression)
    for sec in song.sections:
        n = int(sec.get("bars", 0))
        if n < 1:
            raise ComposeError(f"section {sec.get('name')!r} needs bars >= 1")
        parts = tuple(sec.get("parts", PARTS))
        bad = [p for p in parts if p not in PARTS]
        if bad:
            raise ComposeError(f"unknown part(s) {bad}; parts are {', '.join(PARTS)}")
        prog = sec.get("progression")
        toks = progression_tokens(prog) if prog else main_prog
        toks = [_tonic_symbol(key) if t == "tonic" else t for t in toks]
        for i in range(n):
            sym = toks[i % len(toks)]
            root, chord = parse_chord(sym, key)
            bars.append(Bar(len(bars), str(sec.get("name", "section")), parts, root, chord, sym, i == 0, i, n))
    return bars


def _step_beat(step: int, swing: float) -> float:
    """Beat offset of a sixteenth step within a bar. Swing 0.5 is straight; 0.6 delays every off-sixteenth."""
    return (step // 2) * 0.5 + (0.0 if step % 2 == 0 else 0.5 * swing)


def _hits(pattern: str) -> list[tuple[int, float]]:
    return [(i, 1.0 if c == "x" else 0.6) for i, c in enumerate(pattern[:STEPS]) if c in "xo"]


def _nearest(pc: int, target: float, lo: int, hi: int) -> int:
    cands = [m for m in range(lo - 12, hi + 13) if m % 12 == pc]
    inside = [m for m in cands if lo <= m <= hi] or cands
    return min(inside, key=lambda m: (abs(m - target), m))


def _drums(bars: list[Bar], st: dict, swing: float, rng) -> list[Note]:
    out = []
    for b in bars:
        if "drums" not in b.parts:
            continue
        base = b.index * 4.0
        var = st.get("variants", {}).get(b.section, {})
        lanes = {k: var.get(k, st[k]) for k in ("kick", "snare", "hat", "ohat")}
        phrase_end = b.pos_in_section % 4 == 3 and b.section_bars >= 4
        if st.get("rolls"):
            # Trap hats: the last beat of every other bar becomes a roll (32nds or sixteenth triplets) rising in
            # velocity, sometimes the third beat too.
            roll_beats = [3] if b.pos_in_section % 2 == 1 else []
            if b.pos_in_section % 4 == 2 and rng.random() < 0.5:
                roll_beats.append(2)
            for rb in roll_beats:
                lanes["hat"] = lanes["hat"][: rb * 4] + "...." + lanes["hat"][rb * 4 + 4:]
                n = 8 if rng.random() < 0.6 else 6
                for k in range(n):
                    out.append(Note(base + rb + k / n, DRUM_NOTES["hat"], 0.08, 0.45 + 0.5 * k / (n - 1)))
        elif phrase_end and st["snare"]:
            lanes["snare"] = st["snare"][:12] + "xoxx"
            lanes["hat"] = st["hat"][:12] + "...."
            lanes["ohat"] = ""
        for lane, pat in lanes.items():
            for step, v in _hits(pat):
                vel = v * (0.85 if lane in ("hat", "ohat") else 1.0) * float(rng.uniform(0.9, 1.0))
                out.append(Note(base + _step_beat(step, swing), DRUM_NOTES[lane], 0.25, vel))
        if b.first_of_section and b.section != "intro" and b.index > 0 and st.get("crash", True):
            out.append(Note(base, DRUM_NOTES["crash"], 1.0, 0.8))
    return out


def _bass(bars: list[Bar], st: dict, style: str, swing: float, rng) -> list[Note]:
    out = []
    lo, hi = RANGE["bass"]
    pattern = st["bass"] if style != "ambient" else "x..............."
    for b in bars:
        if "bass" not in b.parts:
            continue
        pat = st.get("variants", {}).get(b.section, {}).get("bass", pattern)
        hits = _hits("x..............." if b.section == "end" else pat)
        root = _nearest(b.root, 39, lo, hi)
        nxt = bars[b.index + 1] if b.index + 1 < len(bars) else None
        for j, (step, v) in enumerate(hits):
            end_step = hits[j + 1][0] if j + 1 < len(hits) else STEPS
            pitch = root
            if style == "pop" and step == 14:
                pitch = root + 12 if root + 12 <= hi + 7 else root
            elif style == "hyperpop" and j == len(hits) - 1 and b.pos_in_section % 2 == 1:
                pitch = root + 12                      # the 808 slides up an octave at the end of every other bar
            elif style == "lofi" and step == 10 and len(b.chord) > 2:
                pitch = _nearest(b.chord[2], root + 7, lo, hi + 7)
            if j == len(hits) - 1 and step >= 12 and nxt and nxt.root != b.root and style in ("pop", "lofi"):
                target = _nearest(nxt.root, root, lo, hi)
                pitch = target - 1 if style == "lofi" else target + (2 if target < root else -2)  # an approach note
            start = b.index * 4.0 + _step_beat(step, swing)
            dur = max(0.2, _step_beat(end_step, swing) - _step_beat(step, swing) - 0.05) if end_step < STEPS \
                else 4.0 - _step_beat(step, swing) - 0.05
            out.append(Note(start, pitch, dur, v * float(rng.uniform(0.85, 0.95))))
    return out


def _voicing(chord: tuple[int, ...], prev: list[int] | None) -> list[int]:
    lo, hi = RANGE["chords"]
    cands = []
    for r in range(len(chord)):
        order = chord[r:] + chord[:r]
        for base in range(lo, lo + 12):
            if base % 12 != order[0]:
                continue
            v = [base]
            for pc in order[1:]:
                n = v[-1] + 1
                while n % 12 != pc:
                    n += 1
                v.append(n)
            if v[-1] <= hi:
                cands.append(v)
    if not cands:
        cands = [[_nearest(pc, 60, lo, hi) for pc in chord]]
    if prev is None:
        return min(cands, key=lambda v: abs(sum(v) / len(v) - 62))
    pm = sum(prev) / len(prev)
    return min(cands, key=lambda v: (sum(min(abs(a - p) for p in prev) for a in v) + abs(sum(v) / len(v) - pm), v))


def _chords(bars: list[Bar], st: dict, swing: float, rng) -> list[Note]:
    out, prev = [], None
    for b in bars:
        if "chords" not in b.parts:
            continue
        v = _voicing(b.chord, prev)
        prev = v
        hits = _hits("x..............." if b.section == "end" else st["chords"])
        for j, (step, vel) in enumerate(hits):
            end_step = hits[j + 1][0] if j + 1 < len(hits) else STEPS
            start = b.index * 4.0 + _step_beat(step, swing)
            dur = (_step_beat(end_step, swing) if end_step < STEPS else 4.0) - _step_beat(step, swing) - 0.04
            for n in v:
                out.append(Note(start, n, max(0.2, dur), vel * float(rng.uniform(0.8, 0.9))))
    return out


def _lead(bars: list[Bar], st: dict, key: Key, swing: float, rng) -> list[Note]:
    lo, hi = RANGE["lead"]
    scale_notes = [m for m in range(lo - 7, hi + 8) if m % 12 in key.pcs]
    out = []
    sections: dict[str, list[Bar]] = {}
    for b in bars:
        if "lead" in b.parts:
            sections.setdefault(b.section, []).append(b)
    for name, sbars in sections.items():
        rhythms = st["lead_rhythms"]
        ra = rhythms[int(rng.integers(len(rhythms)))]
        rb = rhythms[int(rng.integers(len(rhythms)))]
        cur = _nearest(key.tonic, 69, lo, hi)
        phrase_a = None                          # (rhythm per bar, pitches per bar) of the first phrase
        for p0 in range(0, len(sbars), 4):
            phrase = sbars[p0:p0 + 4]
            reuse = phrase_a is not None and (p0 // 4) % 2 == 0 and len(phrase) == len(phrase_a[0]) \
                and [b.symbol for b in phrase] == phrase_a[2]
            rh_list, pitch_list = [], []
            for k, b in enumerate(phrase):
                last = k == len(phrase) - 1 and len(phrase) >= 2
                rh = CADENCE if last else (ra if k in (0, 1) else rb)
                if reuse:
                    rh, pitches = phrase_a[0][k], phrase_a[1][k]
                else:
                    pitches = []
                    for i, (step, ln) in enumerate(rh):
                        if last and i == len(rh) - 1:
                            cur = _nearest(key.tonic, cur, lo, hi)
                        elif step in (0, 8) or ln >= 6:
                            tones = [m for m in range(lo, hi + 1) if m % 12 in b.chord and abs(m - cur) <= 5]
                            if tones:
                                w = np.array([1.0 / (1 + abs(m - cur)) for m in tones])
                                cur = int(tones[int(rng.choice(len(tones), p=w / w.sum()))])
                        else:
                            i_cur = min(range(len(scale_notes)), key=lambda j: abs(scale_notes[j] - cur))
                            moves = np.array([-2, -1, 1, 2])
                            w = np.array([1.0, 3.0, 3.0, 1.0])
                            if cur > hi - 4:
                                w = w * np.array([2.0, 2.0, 0.5, 0.2])
                            elif cur < lo + 4:
                                w = w * np.array([0.2, 0.5, 2.0, 2.0])
                            mv = int(moves[int(rng.choice(4, p=w / w.sum()))])
                            cur = scale_notes[max(0, min(len(scale_notes) - 1, i_cur + mv))]
                        cur = max(lo, min(hi, cur))
                        if cur % 12 not in key.pcs:
                            cur = _nearest(min(key.pcs, key=lambda pc: (pc - cur) % 12), cur, lo, hi)
                        pitches.append(cur)
                rh_list.append(rh)
                pitch_list.append(pitches)
                for (step, ln), pitch in zip(rh, pitches):
                    start = b.index * 4.0 + _step_beat(step, swing)
                    end = b.index * 4.0 + (_step_beat(step + ln, swing) if step + ln < STEPS else 4.0)
                    vel = (0.85 if step in (0, 8) else 0.72) * float(rng.uniform(0.92, 1.0))
                    out.append(Note(start, int(pitch), max(0.2, end - start - 0.05), vel))
            if phrase_a is None:
                phrase_a = (rh_list, pitch_list, [b.symbol for b in phrase])
    return out


def arrange(song: Song) -> tuple[Key, list[Bar], dict[str, list[Note]], list[str]]:
    """Note events for every part. A part whose stored notes were edited by hand (their digest no longer
    matches) is kept as written; the others are generated from the settings."""
    if song.style not in STYLES:
        raise ComposeError(f"unknown style {song.style!r}; styles are {', '.join(STYLES)}")
    if not 0.5 <= song.swing <= 0.75:
        raise ComposeError("swing is 0.5 (straight) to 0.75")
    if not 20 <= song.tempo <= 300:
        raise ComposeError("tempo is 20 to 300 bpm")
    key = parse_compose_key(song.key)
    if not song.progression:
        song.progression = DEFAULT_PROGRESSION.get(key.mode, "i iv v i" if 3 in key.scale else "I IV V I").split()
    bars = lay_out_bars(song, key)
    st = STYLES[song.style]
    gen = {"drums": _drums, "bass": lambda b, s, w, r: _bass(b, s, song.style, w, r), "chords": _chords,
           "lead": lambda b, s, w, r: _lead(b, s, key, w, r)}
    notes, kept = {}, []
    for i, part in enumerate(PARTS):
        rng = np.random.default_rng([int(song.seed), i])          # one stream per part: editing one leaves the rest
        stored = song.parts.get(part)
        if stored and stored.get("notes") is not None and (not stored.get("auto", True)
                                                           or stored.get("digest") != _digest(stored["notes"])):
            notes[part] = [_note_from_row(r, part) for r in stored["notes"]]
            kept.append(part)
            continue
        if not any(part in b.parts for b in bars):
            notes[part] = []
            continue
        notes[part] = sorted(gen[part](bars, st, song.swing, rng), key=lambda n: (n.start, n.pitch))
    if st.get("stops"):
        _stops(bars, notes, kept)
    return key, bars, notes, kept


def _stops(bars: list[Bar], notes: dict[str, list[Note]], kept: list[str]) -> None:
    """Abrupt switches: the last beat before each new section is silent in every generated part (a note that
    would ring into it is cut short), so the next section starts out of a hole."""
    windows = [(b.index * 4.0 - 1.0, b.index * 4.0) for b in bars if b.first_of_section and b.index > 0]
    for part, ns in notes.items():
        if part in kept:
            continue
        keep = []
        for n in ns:
            hit = next(((a, e) for a, e in windows if a <= n.start < e), None)
            if hit:
                continue
            cut = next((a for a, e in windows if n.start < a < n.start + n.dur), None)
            if cut is not None:
                n = Note(n.start, n.pitch, max(0.05, cut - n.start - 0.02), n.vel)
            keep.append(n)
        notes[part] = keep


def _note_from_row(r, part: str) -> Note:
    if not isinstance(r, (list, tuple)) or len(r) != 4:
        raise ComposeError(f"{part}: a note is [start_beat, pitch, dur_beats, velocity 0-1], got {r!r}")
    start, pitch, dur, vel = r
    if part == "drums" and isinstance(pitch, str) and pitch in DRUM_NOTES:
        pitch = DRUM_NOTES[pitch]
    p = note_to_midi(pitch)
    if not (0 <= p <= 127 and float(dur) > 0 and 0 < float(vel) <= 1 and float(start) >= 0):
        raise ComposeError(f"{part}: note out of range: {r!r}")
    return Note(float(start), p, float(dur), float(vel))


def _digest(rows) -> str:
    return hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()[:16]


# ── MIDI (format 1, written with the standard library) ───────────────────────

TPQ = 480


def _vlq(n: int) -> bytes:
    out = [n & 0x7F]
    n >>= 7
    while n:
        out.append(0x80 | (n & 0x7F))
        n >>= 7
    return bytes(reversed(out))


def _track(events: list[tuple[int, bytes]]) -> bytes:
    events = sorted(events, key=lambda e: (e[0], 0 if e[1][0] & 0xF0 == 0x80 else 1))
    body, t = b"", 0
    for tick, data in events:
        body += _vlq(tick - t) + data
        t = tick
    body += b"\x00\xff\x2f\x00"
    return b"MTrk" + len(body).to_bytes(4, "big") + body


def _meta_name(name: str) -> bytes:
    raw = name.encode("ascii", "replace")[:127]
    return b"\xff\x03" + bytes([len(raw)]) + raw


def midi_file(song: Song, notes: dict[str, list[Note]], parts: list[str]) -> bytes:
    us = int(round(60_000_000 / song.tempo))
    tempo = [(0, b"\xff\x51\x03" + us.to_bytes(3, "big")), (0, b"\xff\x58\x04\x04\x02\x18\x08"),
             (0, _meta_name(song.title))]
    tracks = [_track(tempo)]
    st = STYLES[song.style]
    inst = {"bass": st.get("bass_inst", "bass"), "chords": st["chord_inst"], "lead": st["lead_inst"]}
    for ch_i, part in enumerate(parts):
        ch = 9 if part == "drums" else [0, 1, 2, 3][ch_i % 4]
        ev = [(0, _meta_name(part))]
        if part != "drums":
            ev.append((0, bytes([0xC0 | ch, GM_PROGRAM[inst[part]]])))
        for n in notes[part]:
            on = int(round(n.start * TPQ))
            off = max(on + 1, int(round((n.start + n.dur) * TPQ)))
            v = max(1, min(127, int(round(n.vel * 127))))
            ev.append((on, bytes([0x90 | ch, n.pitch, v])))
            ev.append((off, bytes([0x80 | ch, n.pitch, 0])))
        tracks.append(_track(ev))
    return b"MThd" + (6).to_bytes(4, "big") + (1).to_bytes(2, "big") + len(tracks).to_bytes(2, "big") \
        + TPQ.to_bytes(2, "big") + b"".join(tracks)


# ── synthesis ────────────────────────────────────────────────────────────────

TABLE_N = 2048


def _table(f0: float, sr: int, amps) -> np.ndarray:
    """One period of a waveform with harmonic amplitudes `amps` (k = 1, 2, ...), cut below Nyquist for this pitch."""
    amps = np.asarray(amps, dtype=float)
    kmax = max(1, min(len(amps), int(0.45 * sr / max(f0, 1.0))))
    k = np.arange(1, kmax + 1)
    ph = np.arange(TABLE_N) / TABLE_N
    t = np.sin(2 * np.pi * np.outer(ph, k)) @ amps[:kmax]
    peak = np.max(np.abs(t))
    return t / peak if peak > 0 else t


def _osc(table: np.ndarray, freq: np.ndarray, sr: int, phase0: float = 0.0) -> np.ndarray:
    ph = (phase0 + np.cumsum(freq) / sr) % 1.0
    idx = ph * TABLE_N
    i0 = idx.astype(int) % TABLE_N
    frac = idx - np.floor(idx)
    return table[i0] * (1 - frac) + table[(i0 + 1) % TABLE_N] * frac


def _env(n_on: int, sr: int, attack: float, release: float, decay: float | None = None) -> np.ndarray:
    n_rel = max(1, int(release * sr))
    t = np.arange(n_on + n_rel) / sr
    a = np.minimum(1.0, t / max(attack, 0.002))
    if decay:
        a = a * np.exp(-t / decay)
    level = a[min(n_on, len(a) - 1)]
    a[n_on:] = level * np.linspace(1.0, 0.0, n_rel)
    return a


def _saw(k: int, tilt: float = 1.0) -> np.ndarray:
    return 1.0 / np.arange(1, k + 1) ** tilt


def render_note(inst: str, midi: int, dur_s: float, vel: float, sr: int, ref: float = 440.0,
                glide_from: int | None = None, glide_s: float = 0.07) -> np.ndarray:
    """One note of an instrument, including its release tail, as mono samples. `glide_from` (808): the note
    starts at that pitch and slides to its own over `glide_s`."""
    f = ref * 2.0 ** ((midi - 69) / 12.0)
    n_on = max(1, int(dur_s * sr))
    if inst == "808":
        e = _env(n_on, sr, 0.002, 0.05, decay=2.2)
        t = np.arange(e.size) / sr
        st = np.zeros(e.size)
        if glide_from is not None and glide_from != midi:
            st = (glide_from - midi) * np.exp(-t / (glide_s / 3))     # most of the slide inside glide_s
        st = st + 3.0 * np.exp(-t / 0.012)                              # the click of the 808's pitch drop
        fr = f * 2.0 ** (st / 12.0)
        ph = 2 * np.pi * np.cumsum(fr) / sr
        x = np.sin(ph) + 0.12 * np.sin(2 * ph)
        y = np.tanh(2.8 * x) / np.tanh(2.8) * e                         # distorted: the 808's grit and its harmonics
    elif inst == "supersaw":
        raise ComposeError("supersaw is stereo: use render_supersaw")
    elif inst == "bass":
        e = _env(n_on, sr, 0.004, 0.06, decay=1.6)
        t = np.arange(e.size) / sr
        fr = np.full(e.size, f)
        bright, dark = _osc(_table(f, sr, _saw(30)), fr, sr), _osc(_table(f, sr, [1, 0.35, 0.1, 0.03]), fr, sr)
        b = np.exp(-t / 0.12)
        y = (b * bright * 0.7 + (1 - b * 0.7) * dark) * e
    elif inst == "keys":
        e = _env(n_on, sr, 0.003, 0.18, decay=1.3)
        t = np.arange(e.size) / sr
        fr = np.full(e.size, f)
        bright = _osc(_table(f, sr, [1, 0.6, 0.25, 0.35, 0.1, 0.08, 0.14]), fr, sr)
        dark = _osc(_table(f, sr, [1, 0.15, 0.03]), fr, sr)
        b = np.exp(-t / 0.25)
        y = (b * bright + (1 - b) * dark) * e
    elif inst == "pad":
        e = _env(n_on, sr, 0.35, 0.8)
        tb = _table(f, sr, _saw(20, 1.6))
        y = 0.5 * (_osc(tb, np.full(e.size, f * 2 ** (6 / 1200)), sr)
                   + _osc(tb, np.full(e.size, f * 2 ** (-6 / 1200)), sr, 0.37)) * e
    elif inst == "lead":
        e = _env(n_on, sr, 0.012, 0.08)
        t = np.arange(e.size) / sr
        vib = 15.0 * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.2) / 0.2, 0.0, 1.0)
        fr = f * 2.0 ** (vib / 1200.0)
        k = np.arange(1, 17)
        amps = np.where(k % 2 == 1, 1.0 / k, 0.15 / k)
        bright, dark = _osc(_table(f, sr, amps), fr, sr), _osc(_table(f, sr, [1, 0, 0.2, 0, 0.05]), fr, sr)
        b = 0.6 + 0.4 * np.exp(-t / 0.3)
        y = (b * bright + (1 - b) * dark) * e
    elif inst == "piano":
        y = _piano(f, n_on, vel, sr)
        return y                                      # the hammer already follows the velocity
    elif inst == "violin":
        y = _violins(f, n_on, sr, midi)
    elif inst == "cello":
        y = _cello(f, n_on, sr, midi, vel)
    elif inst == "sax":
        return render_sax_line([(midi, 0.0, dur_s, vel)], sr, ref=ref, seed=int(midi))
    elif inst == "power":
        e = _env(n_on, sr, 0.005, 0.08)
        tb = _table(f, sr, _saw(24))
        x = _osc(tb, np.full(e.size, f), sr) + 0.7 * _osc(tb, np.full(e.size, f * 1.4983), sr, 0.21)
        y = np.tanh(2.5 * x) / np.tanh(2.5) * e * 0.8
    else:
        raise ComposeError(f"unknown instrument {inst!r}")
    return y * vel


def _piano(f: float, n_on: int, vel: float, sr: int) -> np.ndarray:
    """A struck string, from the measured physics of a grand piano:
    - partials stretched by the string's stiffness, f_k = k f sqrt(1 + B k^2), B about 3.5e-4 at middle C and
      rising toward the treble (wound bass strings stay low);
    - the hammer strikes an eighth of the way along the string, which takes out the partials near k = 8, 16, ...;
      it is a felt low-pass whose corner rises with the velocity (harder is brighter);
    - each partial dies in two stages, a prompt sound and a quieter aftersound, faster for higher partials and
      higher notes, from three unison strings a cent or so apart with their own phases (the beating);
    - a knock of the hammer and the soundboard at the start, louder in the treble;
    - the damper falls when the key is let go, except above F6 where a piano has no dampers;
    - tuned the way a tuner sets it by ear, so the pitch heard sits on the note, not the fundamental alone.
    The partials are drawn per note from a seeded generator, so a render repeats exactly."""
    m = 69 + 12 * math.log2(f / 440.0)
    undamped = m >= 89
    n_rel = int((1.2 if undamped else 0.12) * sr)
    n = n_on + n_rel
    t = np.arange(n) / sr
    rng = np.random.default_rng(int(round(m * 100)) * 7919 + int(round(vel * 1000)))
    B = 3.5e-4 * 2.0 ** (0.09 * (max(m, 40.0) - 60.0))
    beta = 1 / 8.0 if m < 84 else 1 / 12.0
    fc = (700.0 + 4800.0 * vel ** 1.5) * max(1.0, f / 261.6) ** 0.6  # the felt corner: treble hammers are harder
    scale = (261.6 / f) ** 0.62
    tau_p, tau_a = float(np.clip(0.45 * scale, 0.06, 1.6)), float(np.clip(3.2 * scale, 0.5, 12.0))
    parts = []                                                      # (k, amp, speed) from the nominal pitch
    for k in range(1, 91):
        fk = k * f * math.sqrt(1 + B * k * k)
        if fk >= min(0.45 * sr, 14000.0):
            break
        amp = abs(math.sin(math.pi * k * beta)) / k ** 0.75 / math.sqrt(1 + (fk / fc) ** 4) * fk / (fk + 90.0)
        if amp > 2e-4:
            parts.append((k, amp, 1 + 0.9 * (fk / 1000.0) ** 1.3))  # higher partials die faster
    # tuned by ear: the stretched partials pull the heard pitch sharp, by as much as they weigh in the sound a
    # quarter of a second in, so the whole series is lowered by that much
    wts = [(a * (0.8 * math.exp(-0.25 * s / tau_p) + 0.2 * math.exp(-0.25 * s / tau_a))) ** 2 for _, a, s in parts]
    k2 = sum(w * k * k for w, (k, _, _) in zip(wts, parts)) / (sum(wts) or 1.0)
    f0 = f / math.sqrt(1 + B * k2)
    y = np.zeros(n)
    for k, amp, speed in parts:
        fk = k * f0 * math.sqrt(1 + B * k * k)
        for d, w in ((0.0, 0.4), (rng.uniform(0.3, 1.4), 0.3), (-rng.uniform(0.3, 1.4), 0.3)):
            sp = speed * rng.uniform(0.9, 1.1)
            env = 0.8 * np.exp(-t * sp / tau_p) + 0.2 * np.exp(-t * sp / tau_a)
            y += w * amp * env * np.sin(2 * np.pi * fk * 2 ** (d / 1200) * t + rng.uniform(0, 2 * np.pi))
    y *= np.minimum(1.0, t / 0.0004)
    # the knock: felt and keybed noise rung through a few soundboard modes, 10-30 ms long
    nk = min(n, int(0.08 * sr))
    tk = np.arange(nk) / sr
    noise = rng.standard_normal(nk) * np.exp(-tk / (0.03 if m < 60 else 0.012))
    knock = np.zeros(nk)
    for fm, q in ((95.0, 6.0), (180.0, 7.0), (320.0, 8.0), (560.0, 8.0), (1100.0, 5.0)):
        knock += _resonate(noise, fm, q, sr)
    knock += 0.3 * np.diff(noise, prepend=0.0)                       # the felt's click
    knock *= 0.1 * vel * (1 + float(np.clip((m - 55) / 30, 0, 1.2))) / (np.max(np.abs(knock)) + 1e-12)
    peak0 = float(np.max(np.abs(y[: int(0.05 * sr)]))) or 1.0
    y = y / peak0
    y[:nk] += knock
    sb = _soundboard(sr)                                            # the wood: dense modes, a short ring
    y = 0.75 * y + 0.25 * np.convolve(y, sb)[:n] / (np.sqrt(np.sum(sb ** 2)) + 1e-12)
    if not undamped:
        damp = np.ones(n)
        damp[n_on:] = np.exp(-np.arange(n - n_on) / (0.025 * sr))
        y *= damp
    peak = float(np.max(np.abs(y[: int(0.05 * sr)]))) or 1.0
    return y / peak * (0.25 + 0.75 * vel) * 0.8


_SB: dict[int, np.ndarray] = {}


def _soundboard(sr: int) -> np.ndarray:
    """A soundboard's response, roughly: 60 ms of noise through its mode density, darker as it rings (fixed seed)."""
    if sr not in _SB:
        n = int(0.06 * sr)
        tt = np.arange(n) / sr
        X = np.fft.rfft(np.random.default_rng(88).standard_normal(n))
        fr = np.fft.rfftfreq(n, 1 / sr)
        X *= 1 / np.sqrt(1 + (fr / 2500.0) ** 2) * fr / (fr + 80.0)
        _SB[sr] = np.fft.irfft(X, n) * np.exp(-tt / 0.012)
    return _SB[sr]


def _resonate(x: np.ndarray, fc: float, q: float, sr: int) -> np.ndarray:
    """x through a two-pole resonator at fc (a soundboard mode)."""
    r = math.exp(-math.pi * fc / q / sr)
    a1, a2 = 2 * r * math.cos(2 * math.pi * fc / sr), -r * r
    y = np.zeros_like(x)
    y1 = y2 = 0.0
    g = 1 - r
    for i in range(x.size):
        v = g * x[i] + a1 * y1 + a2 * y2
        y[i] = v
        y2, y1 = y1, v
    return y


def _body(freq: np.ndarray) -> np.ndarray:
    """A violin body's response, roughly: the air and wood resonances near 280 and 450 Hz, a dip near 1.5 kHz,
    the bridge hill at 2-4 kHz, and a roll-off above."""
    g = np.ones_like(freq)
    for fc, bw, gain in ((280, 60, 2.2), (450, 90, 1.8), (1000, 400, 1.2), (3000, 1200, 2.4)):
        g = g + gain / (1 + ((freq - fc) / bw) ** 2)
    g = g / (1 + (freq / 1500.0) ** 4) ** 0.5 * (1 + (freq / 3000.0) ** 2) ** 0.25
    g = g * 0.6 / (1 + ((freq - 1500) / 300) ** 2) ** 0.0 - 0.25 / (1 + ((freq - 1500) / 250) ** 2)
    return np.maximum(g, 0.05) / (1 + (freq / 7000.0) ** 6)


def _violins(f: float, n_on: int, sr: int, midi: int) -> np.ndarray:
    """A small violin section: four bowed voices (a saw-like string, through the body response), a few cents
    apart, each with its own vibrato (5-6 Hz, about 14 cents, coming in after the bow settles) and start; a bow
    attack of 0.12-0.2 s and a release of 0.35 s; a little bow noise."""
    rng = np.random.default_rng(midi * 31 + 7)
    n_rel = int(0.35 * sr)
    n = n_on + n_rel
    t = np.arange(n) / sr
    k = np.arange(1, max(2, int(0.45 * sr / f)) + 1)
    amps = (1.0 / k) * _body(k * f)
    tb = _table(f, sr, amps)
    out = np.zeros(n)
    for v in range(4):
        cents = float(rng.uniform(-7, 7))
        rate, depth = float(rng.uniform(5.0, 6.0)), float(rng.uniform(10, 17))
        onset = float(rng.uniform(0.25, 0.45))
        vib = depth * np.sin(2 * np.pi * rate * t + rng.uniform(0, 6.28)) * np.clip((t - onset) / 0.3, 0, 1)
        fr = f * 2 ** ((cents + vib) / 1200)
        delay = int(rng.uniform(0, 0.03) * sr)
        y = _osc(tb, fr, sr, float(rng.uniform(0, 1)))
        y = np.concatenate([np.zeros(delay), y[: n - delay]])
        out += y
    out /= 4
    atk = float(rng.uniform(0.12, 0.2))
    env = np.minimum(1.0, t / atk) ** 1.5
    env[n_on:] *= np.linspace(1.0, 0.0, n - n_on) ** 1.5
    swell = 1.0 + 0.08 * np.sin(np.pi * np.clip(t / max(n_on / sr, 1e-3), 0, 1))   # the bow leans in mid-note
    noise = np.convolve(rng.standard_normal(n), np.ones(3) / 3, mode="same") * 0.015
    y = (out + noise) * env * swell
    return y / (float(np.max(np.abs(y))) or 1.0) * 0.8


# a cello body's modes: (Hz, decay s, gain): the air resonance, the main wood modes and the bridge hill
_CELLO_MODES = ((98, 0.09, 1.6), (185, 0.06, 1.3), (220, 0.05, 1.4), (290, 0.04, 1.0), (390, 0.035, 0.9),
                (550, 0.03, 0.7), (800, 0.025, 0.5), (1150, 0.02, 0.45), (1700, 0.015, 0.4), (2400, 0.012, 0.5),
                (3300, 0.008, 0.3))
_CB: dict[int, np.ndarray] = {}


def _cello_body(sr: int) -> np.ndarray:
    """The cello body as an impulse response: each mode a pair of slightly split damped sines, plus some direct
    string sound (fixed seed)."""
    if sr not in _CB:
        r = np.random.default_rng(3)
        t = np.arange(int(0.25 * sr)) / sr
        h = np.zeros(t.size)
        for f, d, g in _CELLO_MODES:
            for _ in range(2):
                h += g * np.exp(-t / d) * np.sin(2 * np.pi * f * r.uniform(0.96, 1.04) * t + r.uniform(0, 6.28))
        h[0] += 2.0
        _CB[sr] = h / np.max(np.abs(h))
    return _CB[sr]


def _fft_convolve(x: np.ndarray, h: np.ndarray) -> np.ndarray:
    n = x.size + h.size - 1
    m = 1 << (n - 1).bit_length()
    return np.fft.irfft(np.fft.rfft(x, m) * np.fft.rfft(h, m), m)[:n]


def _cello(f: float, n_on: int, sr: int, midi: int, vel: float) -> np.ndarray:
    """A cello, bowed: three players a few cents and milliseconds apart, each a Helmholtz string (a band-limited
    sawtooth whose period wanders, as the stick-slip never repeats exactly) with rosin noise that follows it and a
    bow scratch at the start, through a modal wooden body. Short notes (0.3 s or less) are spiccato: a bite, a
    quick decay and a bow lift of about 0.07 s with the body ringing on. Longer notes are bowed: a softer attack,
    a slight swell, and vibrato after the bow settles. The tone is dark (about -6 dB above 500 Hz): the cello's
    edge is in its overtones at 500-1500 Hz, not above."""
    rng = np.random.default_rng(int(midi) * 131 + int(n_on % 997) + int(vel * 1000))
    d = n_on / sr
    short = d <= 0.3
    n = n_on + int((0.35 if short else 0.25) * sr)
    t = np.arange(n) / sr
    out = np.zeros(n)
    kmax = max(1, int(6000 / f))
    k = np.arange(1, kmax + 1)
    dark = 10 ** (-6.0 / 20 * (1 / (1 + (500.0 / (k * f)) ** 2)))
    for _ in range(3):
        dl = int(rng.uniform(0, 0.012) * sr)
        m = n - dl
        tt = t[:m]
        cents = rng.uniform(-7, 7)
        wob = 1 + 0.04 * np.convolve(rng.standard_normal(m), np.ones(441) / 441, mode="same")
        vib = np.zeros(m) if short else 12 * np.sin(2 * np.pi * rng.uniform(5.0, 6.0) * tt) * np.clip((tt - 0.25) / 0.3, 0, 1)
        ph = 2 * np.pi * np.cumsum(f * 2 ** ((cents + vib) / 1200) * wob) / sr
        tilt = rng.uniform(-0.15, 0.2)                     # no two bows alike
        s = np.zeros(m)
        for kk in k:
            s += np.sin(kk * ph + rng.uniform(-0.2, 0.2)) / kk ** (1 + tilt) * (1 + 0.15 * rng.standard_normal()) * dark[kk - 1]
        s /= float(np.max(np.abs(s))) or 1.0
        if short:
            env = np.clip(tt / 0.008, 0, 1) * np.exp(-np.minimum(tt, d) / (0.45 * d)) * np.where(tt < d, 1.0, np.exp(-(tt - d) / 0.07))
        else:
            env = (np.clip(tt / 0.08, 0, 1) ** 1.5 * (0.9 + 0.1 * np.sin(np.pi * np.clip(tt / d, 0, 1)))
                   * np.where(tt < d, 1.0, np.exp(-(tt - d) / 0.12)))
        scratch = 1 + 0.8 * np.exp(-tt / 0.012) * (1.0 if short else 0.4)
        rosin = np.convolve(rng.standard_normal(m), [1, -0.6], mode="same") * 0.08 * (0.5 + np.abs(s))
        out[dl:] += (s * scratch + rosin) * env
    y = _fft_convolve(out / 3, _cello_body(sr))[:n]
    y *= np.clip((n - np.arange(n)) / (0.02 * sr), 0, 1)   # the last samples reach silence
    return y / (float(np.max(np.abs(y))) or 1.0) * 0.8


# a tenor saxophone's formants: (Hz, width in octaves, gain)
_SAX_FORMANTS = ((480, 0.45, 2.0), (1500, 0.5, 1.4), (2400, 0.45, 1.2), (3800, 0.5, 0.5))


def render_sax_line(notes: list[tuple[int, float, float, float]], sr: int, ref: float = 440.0,
                    seed: int = 1) -> np.ndarray:
    """A tenor saxophone line, mono: `notes` are (midi, start_s, dur_s, vel), legato where one ends as the next
    begins (no scoop, a quicker attack, the pitch gliding). A conical reed instrument has all harmonics; its
    brightness follows how hard it is blown (louder is brighter); formants near 480, 1500 and 2400 Hz; breath
    noise follows the airflow; each detached note scoops up into pitch; vibrato from about 0.12 s (sooner on short
    notes); notes let go over 0.2 s and a phrase's last note over 0.35 s; a long last note dies away to nothing.
    Slightly dark (-4 dB above about 3.5 kHz)."""
    if not notes:
        return np.zeros(0)
    r = np.random.default_rng(seed)
    end = max(s + d for _, s, d, _ in notes) + 0.45
    n = int(end * sr)
    t = np.arange(n) / sr
    f0 = np.zeros(n)
    amp = np.zeros(n)
    for i, (m, s, d, v) in enumerate(notes):
        a, b = int(s * sr), int((s + d) * sr)
        fq = ref * 2 ** ((m - 69) / 12)
        tt = t[a:b] - s
        legato = i > 0 and abs(notes[i - 1][1] + notes[i - 1][2] - s) < 0.03
        last = i == len(notes) - 1 or abs(notes[i + 1][1] - (s + d)) > 0.03
        scoop = 0 if legato else -45 * np.exp(-tt / 0.05)
        v_on, v_ramp = min(0.12, 0.25 * d), min(0.25, 0.4 * d)
        vib = 18 * np.sin(2 * np.pi * (4.8 + 0.4 * r.random()) * tt) * np.clip((tt - v_on) / v_ramp, 0, 1)
        f0[a:b] = fq * 2 ** ((scoop + vib) / 1200)
        rel = 0.35 if last else 0.2
        env = (np.clip(tt / (0.025 if legato else 0.06), 0, 1) * (0.85 + 0.15 * np.sin(np.pi * np.clip(tt / d, 0, 1)))
               * np.clip((d - tt) / rel, 0, 1) ** 1.5)
        if d > 1.0:
            env = env * (1 - (0.95 if last else 0.55) * np.clip((tt - 0.35) / (d - 0.35), 0, 1) ** 1.3)
        amp[a:b] = np.maximum(amp[a:b], v * env)
    held = f0 > 0
    idx = np.where(held, np.arange(n), 0)
    np.maximum.accumulate(idx, out=idx)
    f0 = f0[idx]
    f0[: int(np.argmax(held))] = f0[int(np.argmax(held))]
    k_lp = max(1, int(0.012 * sr))
    f0 = np.convolve(f0, np.ones(k_lp) / k_lp, mode="same")
    k_a = max(1, int(0.01 * sr))
    amp = np.convolve(amp, np.ones(k_a) / k_a, mode="same")
    amp *= 1 + 0.9 * np.convolve(r.standard_normal(n), np.ones(800) / 800, mode="same")   # the player's air wavers
    ph = 2 * np.pi * np.cumsum(f0) / sr
    fnom = float(np.median(f0))
    y = np.zeros(n)
    for kk in range(1, int(7000 / max(float(np.min(f0)), 60.0)) + 1):
        fk = kk * fnom
        if fk >= 9000:
            break
        g = 0.35 + sum(a_ * math.exp(-0.5 * (math.log2(fk / fc) / w) ** 2) for fc, w, a_ in _SAX_FORMANTS)
        g = g / (1 + (fk / 6000) ** 4) * 10 ** (-4 / 20 * (1 / (1 + (3500 / fk) ** 2)))
        y += np.sin(kk * ph + 0.3 * kk) * kk ** -(2.2 - 1.3 * np.clip(amp, 0, 1)) * g
    br = np.convolve(r.standard_normal(n), np.ones(3) / 3, mode="same")
    B = np.fft.rfft(br)
    fr = np.fft.rfftfreq(n, 1 / sr)
    B *= np.exp(-0.5 * (np.log2(np.maximum(fr, 1) / 2500) / 0.8) ** 2)
    br = np.fft.irfft(B, n)
    br /= float(np.max(np.abs(br))) or 1.0
    y = y / (float(np.max(np.abs(y))) or 1.0) * amp + 0.06 * br * np.maximum(amp, 0) ** 0.7
    y *= np.clip((n - np.arange(n)) / (0.02 * sr), 0, 1)
    return y / (float(np.max(np.abs(y))) or 1.0) * 0.8 * max(v for *_, v in notes)


def render_supersaw(midi: int, dur_s: float, vel: float, sr: int, ref: float = 440.0, voices: int = 7,
                    spread_cents: float = 28.0) -> np.ndarray:
    """A supersaw chord tone, stereo: `voices` band-limited saws detuned across +-spread_cents, odd voices to the
    left and even to the right (the centre voice in both), each with its own fixed phase so every render is equal."""
    f = ref * 2.0 ** ((midi - 69) / 12.0)
    n_on = max(1, int(dur_s * sr))
    e = _env(n_on, sr, 0.008, 0.25)
    tb = _table(f, sr, _saw(40, 1.0))
    out = np.zeros((e.size, 2))
    det = np.linspace(-spread_cents, spread_cents, voices)
    for i, c in enumerate(det):
        y = _osc(tb, np.full(e.size, f * 2 ** (c / 1200)), sr, (0.13 + 0.37 * i) % 1.0)
        if i == voices // 2:
            out += y[:, None] * 0.7
        else:
            out[:, i % 2] += y
    return out * (e * vel / voices * 3.2)[:, None]


def _hp_noise(n: int, sr: int, cut: float, rng) -> np.ndarray:
    x = rng.standard_normal(n)
    X = np.fft.rfft(x)
    fq = np.fft.rfftfreq(n, 1 / sr)
    X *= 1.0 / (1.0 + (cut / np.maximum(fq, 1.0)) ** 4)
    y = np.fft.irfft(X, n)
    return y / (np.max(np.abs(y)) or 1.0)


def drum_kit(sr: int) -> dict[int, tuple[np.ndarray, float]]:
    """Synthesised drum hits: (samples, pan) by General MIDI number. The noise is seeded, so every render is equal."""
    rng = np.random.default_rng(7)

    def tt(sec):
        return np.arange(int(sec * sr)) / sr

    t = tt(0.45)
    f = 48 + 110 * np.exp(-t / 0.035)
    kick = np.sin(2 * np.pi * np.cumsum(f) / sr) * np.exp(-t / 0.18)
    kick[: int(0.004 * sr)] += _hp_noise(int(0.004 * sr), sr, 2000, rng) * 0.3
    t = tt(0.3)
    snare = 0.45 * np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.06) + 0.8 * _hp_noise(t.size, sr, 1500, rng) * np.exp(-t / 0.11)
    t = tt(0.08)
    hat = _hp_noise(t.size, sr, 7000, rng) * np.exp(-t / 0.025)
    t = tt(0.5)
    ohat = _hp_noise(t.size, sr, 6500, rng) * np.exp(-t / 0.2)
    t = tt(2.2)
    crash = _hp_noise(t.size, sr, 4000, rng) * np.exp(-t / 0.7)
    kit = {36: (kick, 0.0), 38: (snare, 0.0), 42: (hat * 0.5, 0.3), 46: (ohat * 0.45, 0.3), 49: (crash * 0.45, -0.35)}
    return {k: (v / (np.max(np.abs(v)) or 1.0) * (1.0 if k in (36, 38) else 0.5), p) for k, (v, p) in kit.items()}


def _pan(x: np.ndarray, pan: float) -> np.ndarray:
    th = (pan + 1.0) * math.pi / 4.0
    return np.stack([x * math.cos(th), x * math.sin(th)], axis=1) * math.sqrt(2.0)


def reverb_ir(sr: int, rt60: float) -> np.ndarray:
    """A stereo room tail: two decorrelated seeded noises, decaying by 60 dB in rt60 seconds, darker as they fade."""
    rng = np.random.default_rng(11)
    n = int(rt60 * 1.1 * sr)
    t = np.arange(n) / sr
    ir = np.zeros((n, 2))
    for c in range(2):
        x = rng.standard_normal(n) * np.exp(-6.91 * t / rt60)
        X = np.fft.rfft(x)
        fq = np.fft.rfftfreq(n, 1 / sr)
        X *= 1.0 / (1.0 + (fq / 6000.0) ** 2)
        ir[:, c] = np.fft.irfft(X, n)
    ir[: int(0.012 * sr)] = 0.0                                       # a short pre-delay
    return ir / math.sqrt(np.sum(ir ** 2) / 2)


def _convolve(x: np.ndarray, ir: np.ndarray) -> np.ndarray:
    n = x.shape[0]
    nfft = 1 << (n + ir.shape[0] - 1).bit_length()
    mono = x.mean(axis=1)
    M = np.fft.rfft(mono, nfft)
    return np.stack([np.fft.irfft(M * np.fft.rfft(ir[:, c], nfft), nfft)[:n] for c in range(2)], axis=1)


KIT_DRUMS = tuple(DRUM_NOTES)
KIT_PITCHED = ("bass", "chords", "lead")


def load_kit(path: Path, sr: int) -> dict:
    """A kit.json: {"version": 1, "slots": {slot: {"wav": path relative to the kit, "sha256"?: hex,
    "root"?: "A2" | midi, "root_hz"?: Hz, "gain_db"?: dB}}}. A pitched slot needs a root (note or Hz).
    Returns {"slots": {slot: {"audio", "root_hz", "gain", "wav", "sha256"}}} with every file checked."""
    import hashlib as _h

    path = Path(path)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ComposeError(f"cannot read the kit {path}: {exc}") from None
    slots = data.get("slots") if isinstance(data, dict) else None
    if not isinstance(slots, dict) or not slots:
        raise ComposeError(f"{path}: a kit needs a non-empty \"slots\" object")
    out = {}
    for slot, d in slots.items():
        if slot not in KIT_DRUMS + KIT_PITCHED:
            raise ComposeError(f"kit slot {slot!r}: slots are {', '.join(KIT_DRUMS + KIT_PITCHED)}")
        if not isinstance(d, dict) or not isinstance(d.get("wav"), str):
            raise ComposeError(f"kit slot {slot!r} needs \"wav\": a path to a local file")
        wav = (path.parent / d["wav"]).resolve()
        if not wav.is_file():
            raise ComposeError(f"kit slot {slot!r}: {wav} does not exist")
        sha = _h.sha256(wav.read_bytes()).hexdigest()
        if d.get("sha256") and d["sha256"] != sha:
            raise ComposeError(f"kit slot {slot!r}: {wav} has changed since the kit was written (sha256 differs)")
        root_hz = None
        if slot in KIT_PITCHED:
            if d.get("root_hz") is not None:
                root_hz = float(d["root_hz"])
            elif d.get("root") is not None:
                root_hz = 440.0 * 2.0 ** ((note_to_midi(d["root"]) - 69) / 12.0)
            if not root_hz or not 20.0 <= root_hz <= 5000.0:
                raise ComposeError(f"kit slot {slot!r} is pitched: give \"root\" (e.g. \"A2\") or \"root_hz\"")
        y = T.load_mono(wav, sr)
        pk = float(np.max(np.abs(y))) if y.size else 0.0
        if pk <= 0:
            raise ComposeError(f"kit slot {slot!r}: {wav} is silent")
        # A au resound output carries its lineage in a JSON beside it: keep the sources it was cut from.
        sources = []
        side = wav.with_suffix(".json")
        if side.is_file():
            try:
                sources = [{"id": s_["id"], "sha256": s_["sha256"]} for s_ in json.loads(side.read_text(encoding="utf-8")).get("sources", [])]
            except (OSError, json.JSONDecodeError, KeyError, TypeError, AttributeError):
                sources = []
        out[slot] = {"audio": y / pk, "root_hz": root_hz, "gain": 10 ** (float(d.get("gain_db", 0.0)) / 20),
                     "wav": str(wav), "sha256": sha, "sources": sources}
    return {"path": str(path.resolve()), "slots": out}


def sampled_note(slot: dict, midi: int, dur_s: float, vel: float, sr: int, ref: float = 440.0,
                 release_s: float = 0.12, cache: dict | None = None, glide_from: int | None = None,
                 glide_s: float = 0.07) -> np.ndarray:
    """A kit sample played at `midi`: resampled from its root (so it also speeds up or slows down, as a
    sampler without time-stretch does), held for the note and released over `release_s`; never longer than
    the sample itself."""
    f = ref * 2.0 ** ((midi - 69) / 12.0)
    key = (id(slot), midi)
    y = cache.get(key) if cache is not None else None
    if y is None:
        ratio = f / slot["root_hz"]
        x = slot["audio"]
        n = max(1, int(round(x.size / ratio)))
        y = np.interp(np.arange(n) * ratio, np.arange(x.size), x, right=0.0)
        if cache is not None:
            cache[key] = y
    if glide_from is not None and glide_from != midi:
        from .resound import dsp as _dsp
        y = _dsp.glide(y, sr, 0.0, float(glide_from - midi), 0.0, glide_s, "exp")
    n_on = int(dur_s * sr)
    n_rel = int(release_s * sr)
    y = y[: n_on + n_rel].copy()
    if y.size > n_on:
        r = y.size - n_on
        y[n_on:] *= np.linspace(1.0, 0.0, r)
    a = min(y.size, int(0.002 * sr))
    if a:
        y[:a] *= np.linspace(0.0, 1.0, a)
    return y * vel * slot["gain"] * 0.5


def render_parts(song: Song, notes: dict[str, list[Note]], parts: list[str], sr: int, tail_s: float = 3.0,
                 total_beats: float | None = None, kit: dict | None = None,
                 report: dict | None = None) -> dict[str, np.ndarray]:
    spb = 60.0 / song.tempo
    last = max([n.start + n.dur for p in parts for n in notes[p]] or [0.0])
    beats = max(total_beats or 0.0, last)
    length = int((beats * spb + tail_s) * sr)
    st = STYLES[song.style]
    inst = {"bass": st.get("bass_inst", "bass"), "chords": st["chord_inst"], "lead": st["lead_inst"]}
    wet_scale = 1.6 if song.style == "ambient" else 1.0
    ir = reverb_ir(sr, st["rt60"])
    slots = (kit or {}).get("slots", {})
    drums = drum_kit(sr) if "drums" in parts else {}
    for name, num in DRUM_NOTES.items():
        if name in slots and "drums" in parts:
            sl = slots[name]
            drums[num] = (sl["audio"] * sl["gain"] * (1.0 if num in (36, 38) else 0.5), drums[num][1])
    cache: dict = {}
    out = {}
    for part in parts:
        buf = np.zeros((length, 2))
        if part == "drums":
            for n in notes[part]:
                if n.pitch not in drums:
                    continue
                y, pan = drums[n.pitch]
                s = int(round(n.start * spb * sr))
                e = min(length, s + y.size)
                if s < length:
                    buf[s:e] += _pan(y[: e - s] * n.vel, pan)
        elif inst[part] == "supersaw" and part not in slots:
            for n in notes[part]:
                y = render_supersaw(n.pitch, n.dur * spb, n.vel, sr, song.ref)
                s = int(round(n.start * spb * sr))
                e = min(length, s + y.shape[0])
                if s < length:
                    buf[s:e] += y[: e - s]
        else:
            mono = np.zeros(length)
            prev = None
            for n in notes[part]:
                # A slide (808): from the last note's pitch, when this one follows it within a third of a beat.
                gf = prev.pitch if (st.get("slide") and part == "bass" and prev is not None and prev.pitch != n.pitch
                                    and n.start - (prev.start + prev.dur) < 0.34) else None
                if part in slots:
                    y = sampled_note(slots[part], n.pitch, n.dur * spb, n.vel, sr, song.ref, cache=cache,
                                     glide_from=gf)
                else:
                    y = render_note(inst[part], n.pitch, n.dur * spb, n.vel, sr, song.ref, glide_from=gf)
                s = int(round(n.start * spb * sr))
                e = min(length, s + y.size)
                if s < length:
                    mono[s:e] += y[: e - s]
                prev = n
            buf = _pan(mono, PAN[part])
        g = 10 ** (GAIN_DB[part] / 20)
        wet = WET[part] * wet_scale
        if wet > 0 and np.any(buf):
            buf = buf + wet * _convolve(buf, ir)
        out[part] = buf * g
    duck = st.get("duck") or {}
    if duck and "drums" in parts:
        # Sidechain: the chords and the bass are ducked under the kick (its hits alone are the key).
        key = np.zeros(length)
        ky, _ = drums[DRUM_NOTES["kick"]]
        for n in notes["drums"]:
            if n.pitch == DRUM_NOTES["kick"]:
                s = int(round(n.start * spb * sr))
                e = min(length, s + ky.size)
                if s < length:
                    key[s:e] += ky[: e - s] * n.vel
        from . import mixdsp
        for part, depth in duck.items():
            if part in out:
                out[part], rep = mixdsp.duck(out[part], key, sr, depth, threshold_db=-18.0, attack_ms=2.0,
                                             release_ms=60.0, ratio=2.0)
                if report is not None:
                    report.setdefault("sidechain", {})[part] = rep
    return out


# ── the job ──────────────────────────────────────────────────────────────────

@dataclass
class Options:
    spec: Path | None = None
    title: str | None = None
    style: str | None = None
    tempo: float | None = None
    key: str | None = None
    ref: float | None = None
    seed: int | None = None
    swing: float | None = None
    bars: int | None = None
    progression: str | None = None
    parts: str | None = None
    sr: int = 44100
    peak_db: float = -1.0
    kit: Path | None = None
    kit_only: bool = False


def build_song(opts: Options) -> Song:
    data = {}
    if opts.spec:
        try:
            data = json.loads(Path(opts.spec).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ComposeError(f"cannot read {opts.spec}: {exc}") from None
        if not isinstance(data, dict):
            raise ComposeError(f"{opts.spec}: expected a JSON object")
    s = Song(title=str(data.get("title", "untitled")), style=str(data.get("style", "pop")),
             key=str(data.get("key", "A minor")), ref=float(data.get("ref", 440.0)), seed=int(data.get("seed", 1)),
             progression=list(data.get("progression") or []), sections=list(data.get("sections") or []),
             parts=dict(data.get("parts") or {}))
    for k in ("title", "style", "key", "ref", "seed"):
        v = getattr(opts, k)
        if v is not None:
            setattr(s, k, v)
    if s.style not in STYLES:
        raise ComposeError(f"unknown style {s.style!r}; styles are {', '.join(STYLES)}")
    st = STYLES[s.style]
    s.tempo = float(opts.tempo if opts.tempo is not None else data.get("tempo", st["tempo"]))
    s.swing = float(opts.swing if opts.swing is not None else data.get("swing", st["swing"]))
    if opts.progression:
        s.progression = progression_tokens(opts.progression)
    if not 400.0 <= s.ref <= 480.0:
        raise ComposeError("--ref (A4) is 400 to 480 Hz")
    want = tuple(p.strip() for p in opts.parts.split(",") if p.strip()) if opts.parts else None
    if want:
        bad = [p for p in want if p not in PARTS]
        if bad:
            raise ComposeError(f"unknown part(s) {bad}; parts are {', '.join(PARTS)}")
    if opts.bars is not None or want is not None or not s.sections:
        default_parts = want or (tuple(p for p in PARTS if p != "drums") if s.style == "ambient" else PARTS)
        bars = opts.bars if opts.bars is not None else sum(int(x.get("bars", 0)) for x in s.sections
                                                           if x.get("name") != "end") or 16
        s.sections = default_sections(int(bars), s.style, default_parts)
    return s


def _db(x: float) -> float | None:
    return round(20 * math.log10(x), 1) if x > 1e-9 else None


def measure(x: np.ndarray) -> dict:
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    rms = float(np.sqrt(np.mean(x ** 2))) if x.size else 0.0
    return {"peak_db": _db(peak), "rms_db": _db(rms), "clipped": int(np.sum(np.abs(x) >= 0.9999)),
            "silent": rms < 10 ** (-70 / 20)}


def correlation(x: np.ndarray) -> float | None:
    l, r = x[:, 0], x[:, 1]
    den = math.sqrt(float(np.sum(l * l)) * float(np.sum(r * r)))
    return round(float(np.sum(l * r)) / den, 3) if den > 0 else None


def lufs(path: Path) -> float | None:
    r = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128",
                        "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    m = re.findall(r"I:\s+(-?[\d.]+) LUFS", r.stderr)
    return float(m[-1]) if m else None


def key_check(lead: np.ndarray, sr: int, key: Key, ref: float) -> dict:
    """Track the lead stem's pitch the way au tune does: how much of what it sounds lands on the key's notes,
    and which major or minor key it most resembles (a mode's melody reads as its parent or relative key)."""
    f0, _ = T.yin(lead, sr)
    f0 = np.where(f0 > 0, f0 * 440.0 / ref, 0.0)                     # judge against the song's own A4
    m = T.hz_to_midi(f0)
    m = m[~np.isnan(m)]
    if m.size < 20:
        return {"checked": False, "why": "too little lead to track"}
    in_key = float(np.isin(np.round(m).astype(int) % 12, key.pcs).mean())
    name, _, r = T.detect_key(f0)
    off = T.cents_off(f0, key.pcs)
    return {"checked": True, "asked": key.name, "in_key_share": round(in_key, 3), "resembles": name,
            "correlation": r, "lead_cents_off_key": off["median_abs_cents"], "lead_within_10c": off["within_10c"]}


def scope_picture(path: Path, notes: dict[str, list[Note]], stems: dict[str, np.ndarray], mix: np.ndarray,
                  bars: list[Bar], song: Song, sr: int) -> None:
    """Piano roll, stem waveforms and a goniometer of the mix in one PNG."""
    from PIL import Image, ImageDraw

    W, PR_H, LANE, GON = 1400, 300, 70, 300
    parts = list(stems)
    H = 30 + PR_H + 20 + LANE * len(parts) + 20 + GON + 20
    im = Image.new("RGB", (W, H), (18, 18, 22))
    d = ImageDraw.Draw(im)
    col = {"drums": (230, 120, 90), "bass": (90, 170, 240), "chords": (140, 210, 120), "lead": (245, 200, 80)}
    spb = 60.0 / song.tempo
    total_s = mix.shape[0] / sr
    x0, x1 = 60, W - 20

    def xs(sec):
        return x0 + (x1 - x0) * sec / total_s

    d.text((x0, 8), f"{song.title}  ·  {song.style}  ·  {song.key}  ·  {song.tempo:g} bpm  ·  seed {song.seed}",
           fill=(230, 230, 230))
    top = 30
    pitched = [n.pitch for p in parts if p != "drums" for n in notes[p]]
    lo, hi = (min(pitched) - 2, max(pitched) + 2) if pitched else (40, 90)
    drum_h = 40 if "drums" in parts else 0
    roll_h = PR_H - drum_h
    d.rectangle([x0, top, x1, top + PR_H], outline=(60, 60, 70))
    for b in bars:
        x = xs(b.index * 4 * spb)
        d.line([x, top, x, top + PR_H], fill=(70, 70, 85) if b.first_of_section else (38, 38, 46))
        if b.first_of_section:
            d.text((x + 3, top + 2), b.section, fill=(160, 160, 175))
    for m in range(lo, hi + 1):
        if m % 12 == 0:
            y = top + roll_h - (m - lo) / (hi - lo) * roll_h
            d.text((8, y - 6), midi_name(m), fill=(120, 120, 130))
    for p in parts:
        for n in notes[p]:
            xa, xb = xs(n.start * spb), max(xs(n.start * spb) + 1, xs((n.start + n.dur) * spb))
            if p == "drums":
                lane = {36: 0, 38: 1, 42: 2, 46: 2, 49: 3}.get(n.pitch, 3)
                y = top + roll_h + 4 + lane * 9
                d.rectangle([xa, y, xa + 2, y + 6], fill=col[p])
            else:
                y = top + roll_h - (n.pitch - lo) / (hi - lo) * roll_h
                d.rectangle([xa, y - 2, xb, y + 2], fill=col[p])
    y0 = top + PR_H + 20
    for i, p in enumerate(parts):
        mid = y0 + i * LANE + LANE // 2
        x = stems[p].mean(axis=1)
        cols = x1 - x0
        per = max(1, x.size // cols)
        seg = x[: per * cols].reshape(cols, per)
        mx, mn = seg.max(axis=1), seg.min(axis=1)
        for c in range(cols):
            d.line([x0 + c, mid - mx[c] * (LANE / 2 - 4), x0 + c, mid - mn[c] * (LANE / 2 - 4)], fill=col.get(p, (200, 200, 200)))
        meas = measure(stems[p])
        d.text((8, mid - 6), p, fill=(220, 220, 220))
        d.text((x1 - 150, y0 + i * LANE + 2), f"peak {meas['peak_db']} dB", fill=(150, 150, 160))
    gy = y0 + LANE * len(parts) + 20
    gx = x0
    d.rectangle([gx, gy, gx + GON, gy + GON], outline=(60, 60, 70))
    d.line([gx + GON / 2, gy, gx + GON / 2, gy + GON], fill=(45, 45, 55))
    d.line([gx, gy + GON / 2, gx + GON, gy + GON / 2], fill=(45, 45, 55))
    step = max(1, mix.shape[0] // 40000)
    l, r = mix[::step, 0], mix[::step, 1]
    m_, s_ = (l + r) / math.sqrt(2), (l - r) / math.sqrt(2)
    scale = (GON / 2 - 6) / max(1e-9, float(np.max(np.abs(np.concatenate([m_, s_])))))
    for a, b in zip(s_, m_):
        d.point((gx + GON / 2 + a * scale, gy + GON / 2 - b * scale), fill=(120, 220, 200))
    corr = correlation(mix)
    d.text((gx + GON + 20, gy + 10), "goniometer (mix): up = mono / centre, sideways = width,", fill=(200, 200, 200))
    d.text((gx + GON + 20, gy + 26), "a horizontal line = out of phase", fill=(200, 200, 200))
    d.text((gx + GON + 20, gy + 50), f"L/R correlation {corr}  (1 = mono, 0 = wide, < 0 = phase trouble)",
           fill=(200, 200, 200))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)


def _spectrum(mix_path: Path, out: Path) -> bool:
    r = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(mix_path), "-lavfi",
                        "showspectrumpic=s=1200x500:mode=combined:scale=log:fscale=log:legend=1", str(out)],
                       capture_output=True)
    return r.returncode == 0 and out.exists()


def song_json(song: Song, notes: dict[str, list[Note]], kept: list[str]) -> dict:
    parts = {}
    for p, ns in notes.items():
        if not ns:
            continue
        rows = [n.row(p) for n in ns]
        parts[p] = {"auto": p not in kept, "digest": _digest(rows), "notes": rows}
    return {"title": song.title, "style": song.style, "tempo": song.tempo, "key": song.key, "ref": song.ref,
            "seed": song.seed, "swing": song.swing, "progression": song.progression, "sections": song.sections,
            "note_format": "[start_beat, pitch, dur_beats, velocity 0-1]; drums: kick snare hat ohat crash",
            "parts": parts}


def compose(out_dir: Path, opts: Options) -> dict:
    song = build_song(opts)
    key, bars, notes, kept = arrange(song)
    parts = [p for p in PARTS if notes.get(p)]
    if not parts:
        raise ComposeError("no part has any notes")
    sr = int(opts.sr)
    total_beats = len(bars) * 4.0
    kit = load_kit(opts.kit, sr) if opts.kit else None
    if opts.kit_only:
        if not kit:
            raise ComposeError("--kit-only needs --kit")
        used = sorted({_DRUM_BY_NUM[n.pitch] for n in notes.get("drums", []) if n.pitch in _DRUM_BY_NUM}
                      | {p for p in parts if p != "drums"})
        missing = [u for u in used if u not in kit["slots"]]
        if missing:
            raise ComposeError("--kit-only: the song uses " + ", ".join(missing) + " but the kit has no slot for "
                               + ("it" if len(missing) == 1 else "them") + "; add them or drop those parts (--parts)")
    side: dict = {}
    raw = render_parts(song, notes, parts, sr, total_beats=total_beats, kit=kit, report=side)
    peak = float(np.max(np.abs(sum(raw.values()))))
    g = 10 ** (opts.peak_db / 20) / peak if peak > 0 else 1.0
    out_dir.mkdir(parents=True, exist_ok=True)
    files = {"stems": {}, "midi": {}}
    for p in parts:
        path = out_dir / "stems" / f"{p}.wav"
        T.save_wav(raw[p] * g, sr, path)
        files["stems"][p] = str(path)
    # The mix is the sum of the 16-bit stems as written, so the null test can pass to the last bit of rounding.
    read = {p: T.load_channels(Path(files["stems"][p]), sr) for p in parts}
    mix = sum(read.values())
    mix_path = out_dir / "mix.wav"
    T.save_wav(mix, sr, mix_path)
    files["mix"] = str(mix_path)
    (out_dir / "song.mid").write_bytes(midi_file(song, notes, parts))
    files["song_mid"] = str(out_dir / "song.mid")
    for p in parts:
        mp = out_dir / "midi" / f"{p}.mid"
        mp.parent.mkdir(parents=True, exist_ok=True)
        mp.write_bytes(midi_file(song, notes, [p]))
        files["midi"][p] = str(mp)
    sj = song_json(song, notes, kept)
    if kit:
        sj["kit"] = {"path": kit["path"], "only": bool(opts.kit_only),
                     "slots": {k: {"wav": v["wav"], "sha256": v["sha256"],
                                   **({"root_hz": round(v["root_hz"], 3)} if v["root_hz"] else {}),
                                   **({"sources": v["sources"]} if v.get("sources") else {})}
                               for k, v in kit["slots"].items()}}
    (out_dir / "song.json").write_text(json.dumps(sj, indent=1) + "\n", encoding="utf-8")
    files["song_json"] = str(out_dir / "song.json")

    # ── the scope: everything below is measured from the files on disk ──
    mix_disk = T.load_channels(mix_path, sr)
    n = min(mix_disk.shape[0], *(v.shape[0] for v in read.values()))
    resid = mix_disk[:n] - sum(v[:n] for v in read.values())
    mix_peak = float(np.max(np.abs(mix_disk)))
    resid_db = _db(float(np.max(np.abs(resid))) / mix_peak) if mix_peak > 0 else None
    lengths = {p: int(v.shape[0]) for p, v in read.items()}
    stems_meas = {p: {**measure(read[p]), "notes": len(notes[p])} for p in parts}
    mix_meas = {**measure(mix_disk), "lufs": lufs(mix_path), "correlation": correlation(mix_disk)}
    kc = key_check(read["lead"].mean(axis=1), sr, key, song.ref) if "lead" in parts else {"checked": False,
                                                                                        "why": "no lead part"}
    out_of_key = {p: sum(1 for x in notes[p] if x.pitch % 12 not in key.pcs) for p in parts if p != "drums"}
    scope = out_dir / "scope.png"
    scope_picture(scope, notes, read, mix_disk, bars, song, sr)
    files["scope"] = str(scope)
    spec = out_dir / "spectrum.png"
    if _spectrum(mix_path, spec):
        files["spectrum"] = str(spec)

    warnings = []
    for p, m in stems_meas.items():
        if m["clipped"]:
            warnings.append(f"{p}: {m['clipped']} clipped samples")
        if m["silent"]:
            warnings.append(f"{p}: the stem is silent")
    if mix_meas["clipped"]:
        warnings.append(f"mix: {mix_meas['clipped']} clipped samples")
    if resid_db is not None and resid_db > -60:
        warnings.append(f"null test: the stems do not sum to the mix (residual {resid_db} dB)")
    if len(set(lengths.values())) > 1:
        warnings.append(f"stems differ in length: {lengths}")
    if mix_meas["correlation"] is not None and mix_meas["correlation"] < 0.2:
        warnings.append(f"mix L/R correlation {mix_meas['correlation']}: check it in mono")
    if kc.get("checked") and kc["in_key_share"] < 0.95:
        warnings.append(f"only {kc['in_key_share']:.0%} of the lead sounds on {key.name}'s notes: Read scope.png "
                        "and the lead notes")
    rng_t = STYLES[song.style].get("tempo_range")
    if rng_t and not rng_t[0] <= song.tempo <= rng_t[1]:
        warnings.append(f"{song.style} usually sits at {rng_t[0]}-{rng_t[1]} bpm; this is {song.tempo:g}")
    if kc.get("checked") and (kc["lead_cents_off_key"] or 0) > 10:
        warnings.append(f"the lead tracks {kc['lead_cents_off_key']} c off the key")

    return {"out": str(out_dir), "title": song.title, "style": song.style, "tempo": song.tempo, "key": key.name,
            "ref": song.ref, "seed": song.seed, "swing": song.swing, "seconds": round(n / sr, 2),
            "bars": len(bars), "progression": song.progression,
            "sections": [{"name": s["name"], "bars": s["bars"], "parts": s["parts"]} for s in song.sections],
            "kept_by_hand": kept, "kit": sorted(kit["slots"]) if kit else [], "kit_only": bool(opts.kit_only),
            "kit_sources": {k: v.get("sources", []) for k, v in kit["slots"].items()} if kit else {},
            "sidechain": side.get("sidechain", {}), "files": files, "stems": stems_meas, "mix": mix_meas,
            "null_test": {"residual_db": resid_db, "ok": resid_db is None or resid_db <= -60},
            "stem_lengths_equal": len(set(lengths.values())) == 1, "key_check": kc,
            "notes_out_of_key": out_of_key, "warnings": warnings}


def render_report(r: dict) -> str:
    lines = [f"au compose: {r['title']} — {r['style']}, {r['key']}, {r['tempo']:g} bpm, seed {r['seed']}, "
             f"{r['bars']} bars, {r['seconds']} s",
             "  sections: " + "  ".join(f"{s['name']} {s['bars']} ({', '.join(s['parts'])})" for s in r["sections"]),
             "  progression: " + " ".join(r["progression"])]
    if r["kept_by_hand"]:
        lines.append("  kept as edited: " + ", ".join(r["kept_by_hand"]))
    if r.get("kit"):
        lines.append("  kit (local WAVs instead of the synth): " + ", ".join(r["kit"])
                     + ("  [kit only: no synthesised sound]" if r.get("kit_only") else ""))
    for p, d in (r.get("sidechain") or {}).items():
        lines.append(f"  sidechain: {p} ducked under the kick, up to {d['max_db']} dB (mean {d['mean_db']} dB while "
                     f"ducking, {d['ducking_share']:.0%} of the time)")
    lines.append("  stems:")
    for p, m in r["stems"].items():
        lines.append(f"    {p:7s} {m['notes']:4d} notes  peak {m['peak_db']} dB  rms {m['rms_db']} dB"
                     + (f"  clipped {m['clipped']}" if m["clipped"] else ""))
    mx = r["mix"]
    lines.append(f"  mix: peak {mx['peak_db']} dB, {mx['lufs']} LUFS, L/R correlation {mx['correlation']}")
    nt = r["null_test"]
    lines.append(f"  null test (mix minus the stems): {nt['residual_db']} dB " + ("ok" if nt["ok"] else "FAILED"))
    kc = r["key_check"]
    if kc.get("checked"):
        lines.append(f"  lead pitch (tracked from the stem): {kc['in_key_share']:.0%} on {kc['asked']}'s notes, "
                     f"median {kc['lead_cents_off_key']} c off them; resembles {kc['resembles']} (r={kc['correlation']})")
    ook = {p: c for p, c in r["notes_out_of_key"].items() if c}
    if ook:
        lines.append("  notes outside the key (approach notes, borrowed chords): "
                     + ", ".join(f"{p} {c}" for p, c in ook.items()))
    for w in r["warnings"]:
        lines.append(f"  warning: {w}")
    f = r["files"]
    lines.append(f"  wrote: {r['out']}/stems/*.wav, mix.wav, song.mid, midi/*.mid, song.json, scope.png"
                 + (", spectrum.png" if "spectrum" in f else ""))
    lines.append("  Read scope.png (and spectrum.png) before describing the result; edit song.json and re-run "
                 "with --spec to change notes.")
    return "\n".join(lines)
