"""Storyboard scene spec: validation and defaults. Pure Python (no Blender).

`normalize(raw)` returns a complete, bounded spec or raises SpecError listing
every problem at once, so a model can fix them in one pass. The spec is data
only: nothing in it is ever executed.
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path

VOCAB = json.loads((Path(__file__).parent / "vocab.json").read_text())
LIMITS = VOCAB["limits"]
SEATS = {"car": 4, "chair": 1, "sofa": 3, "bed": 2, "bench": 3}

_ID = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
_PALETTE = ["#c8553d", "#2f6f8f", "#d9a441", "#5b7f4b", "#7d5a8c", "#c97b9a", "#4b5563", "#e0dccf"]
_PROP_COLOR = {"car": "#2f5f9e", "tree": "#4e7a3a", "crate": "#a9804f", "barrel": "#8a3b2e", "rock": "#7c7a75",
               "sofa": "#7a4b45", "bed": "#c9ccd6", "building": "#a08f80", "screen": "#7fd0ff", "door": "#6d4a32"}


class SpecError(ValueError):
    def __init__(self, problems):
        self.problems = problems
        super().__init__("Invalid storyboard spec:\n- " + "\n- ".join(problems))


class _Check:
    def __init__(self):
        self.problems: list[str] = []

    def bad(self, where, msg):
        self.problems.append(f"{where}: {msg}")

    def obj(self, v, where):
        if isinstance(v, dict):
            return v
        self.bad(where, "must be an object")
        return {}

    def items(self, v, where, limit):
        if v is None:
            return []
        if not isinstance(v, list):
            self.bad(where, "must be a list")
            return []
        if len(v) > limit:
            self.bad(where, f"at most {limit} allowed, got {len(v)}")
        return [self.obj(x, f"{where}[{i}]") for i, x in enumerate(v[:limit])]

    def keys(self, d, where, allowed):
        extra = sorted(set(map(str, d)) - set(allowed))
        if extra:
            self.bad(where, f"unknown field(s) {', '.join(extra)}; allowed: {', '.join(allowed)}")

    def text(self, v, where, limit, default=""):
        if v is None:
            return default
        if not isinstance(v, str):
            self.bad(where, "must be text")
            return default
        return " ".join(v.split())[:limit]

    def pick(self, v, where, vocab, default):
        if v is None:
            return default
        if v in VOCAB[vocab]:
            return v
        self.bad(where, f"{v!r} is not one of {', '.join(VOCAB[vocab])}")
        return default

    def num(self, v, where, lo, hi, default):
        if v is None:
            return default
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not lo <= v <= hi:
            self.bad(where, f"must be a number from {lo} to {hi}")
            return default
        return float(v)

    def point(self, v, where, default):
        if v is None:
            return default
        if not isinstance(v, list) or len(v) not in (2, 3):
            self.bad(where, "must be [x, y] or [x, y, z] in metres")
            return default
        e = LIMITS["extent"]
        out = [self.num(c, f"{where}[{i}]", -e if i < 2 else 0, e, 0.0) for i, c in enumerate(v)]
        return out if len(out) == 3 else out + [0.0]

    def color(self, v, where, default):
        if v is None:
            return default
        if isinstance(v, str) and _HEX.match(v):
            return v.lower()
        self.bad(where, "must be a hex colour like #c8553d")
        return default


def normalize(raw) -> dict:
    c = _Check()
    raw = c.obj(raw, "spec")
    c.keys(raw, "spec", ["title", "location", "lighting", "style", "aspect", "characters", "props", "shots"])
    ids: dict[str, str] = {}

    def new_id(v, where, kind):
        if not isinstance(v, str) or not _ID.match(v):
            c.bad(where, "id must be lower_snake_case, starting with a letter")
            return f"_{where}"
        if v in ids:
            c.bad(where, f"duplicate id {v!r}")
        ids[v] = kind
        return v

    chars = []
    raw_chars = c.items(raw.get("characters"), "characters", LIMITS["characters"])
    raw_props = c.items(raw.get("props"), "props", LIMITS["props"])

    props = []
    for i, p in enumerate(raw_props):
        w = f"props[{i}]"
        c.keys(p, w, ["id", "type", "position", "facing", "scale", "size", "color"])
        kind = c.pick(p.get("type"), f"{w}.type", "props", None)
        if p.get("type") is None:
            c.bad(f"{w}.type", "is required")
        size = p.get("size")
        if size is not None:
            if isinstance(size, list) and len(size) == 3:
                size = [c.num(s, f"{w}.size[{j}]", 0.05, 30, 1.0) for j, s in enumerate(size)]
            else:
                c.bad(f"{w}.size", "must be [width, depth, height] in metres")
                size = None
        props.append({
            "id": new_id(p.get("id"), w, kind or "box"), "type": kind or "box",
            "position": c.point(p.get("position"), f"{w}.position", [0.0, 0.0, 0.0]),
            "facing": c.num(p.get("facing"), f"{w}.facing", -360, 360, 270.0),
            "scale": c.num(p.get("scale"), f"{w}.scale", 0.1, 10, 1.0), "size": size,
            "color": c.color(p.get("color"), f"{w}.color", _PROP_COLOR.get(kind, "#8b8f98")),
        })

    for i, p in enumerate(raw_chars):
        w = f"characters[{i}]"
        c.keys(p, w, ["id", "name", "build", "hair", "colors", "position", "facing", "pose", "on", "seat"])
        col = c.obj(p.get("colors") or {}, f"{w}.colors")
        c.keys(col, f"{w}.colors", ["skin", "hair", "top", "bottom"])
        cid = new_id(p.get("id"), w, "character")
        chars.append({
            "id": cid, "name": c.text(p.get("name"), f"{w}.name", 60, cid.replace("_", " ").title()),
            "build": c.pick(p.get("build"), f"{w}.build", "builds", "average"),
            "hair": c.pick(p.get("hair"), f"{w}.hair", "hair", "short"),
            "colors": {
                "skin": c.color(col.get("skin"), f"{w}.colors.skin", "#c99a78"),
                "hair": c.color(col.get("hair"), f"{w}.colors.hair", "#3a2a20"),
                "top": c.color(col.get("top"), f"{w}.colors.top", _PALETTE[i % len(_PALETTE)]),
                "bottom": c.color(col.get("bottom"), f"{w}.colors.bottom", "#39414f"),
            },
            "_raw": p, "_w": w,
        })

    def placement(p, w, base):
        """position / facing / pose / on / seat / move_to, falling back to `base`."""
        out = dict(base)
        if "position" in p:
            out["position"], out["on"] = c.point(p["position"], f"{w}.position", base["position"]), None
        if "on" in p:
            on = p["on"]
            if on is None:
                out["on"] = None
            elif not isinstance(on, str) or ids.get(on) not in SEATS:
                c.bad(f"{w}.on", f"{on!r} is not a prop you can sit on ({', '.join(SEATS)})")
            else:
                out["on"] = on
                out["seat"] = 0
                if "pose" not in p:
                    out["pose"] = "sit"
        if p.get("seat") is not None:
            out["seat"] = int(c.num(p["seat"], f"{w}.seat", 0, max(SEATS.values()) - 1, 0))
        if out["on"] and out["seat"] >= SEATS[ids[out["on"]]]:
            c.bad(f"{w}.seat", f"{out['on']} has only {SEATS[ids[out['on']]]} seat(s), numbered from 0")
            out["seat"] = 0
        f = p.get("facing")
        if isinstance(f, str):
            if f not in ids:
                c.bad(f"{w}.facing", f"unknown id {f!r}; use degrees or an existing id")
            else:
                out["facing"] = f
        elif f is not None:
            out["facing"] = c.num(f, f"{w}.facing", -360, 360, 270.0)
        out["pose"] = c.pick(p.get("pose"), f"{w}.pose", "poses", out["pose"])
        out["move_to"] = c.point(p.get("move_to"), f"{w}.move_to", None)
        return out

    n = len(chars)
    for i, ch in enumerate(chars):
        p, w = ch.pop("_raw"), ch.pop("_w")
        base = {"position": [(i - (n - 1) / 2) * 1.2, 0.0, 0.0], "facing": None, "pose": "stand",
                "on": None, "seat": 0, "move_to": None}
        ch["start"] = placement(p, w, base)

    shots, total = [], 0.0
    raw_shots = c.items(raw.get("shots"), "shots", LIMITS["shots"])
    if not raw_shots:
        c.bad("shots", "at least one shot is required")
    if not chars and not props:
        c.bad("spec", "needs at least one character or prop")
    state = {ch["id"]: ch["start"] for ch in chars}
    pstate = {p["id"]: {"position": p["position"], "facing": p["facing"], "move_to": None} for p in props}
    char_ids = set(state)
    for i, s in enumerate(raw_shots):
        w = f"shots[{i}]"
        c.keys(s, w, ["description", "dialogue", "seconds", "framing", "subjects", "angle", "azimuth", "lens", "move", "blocking"])
        framing = c.pick(s.get("framing"), f"{w}.framing", "framings", "wide")
        subj = s.get("subjects")
        subj = [subj] if isinstance(subj, str) else subj
        if subj is None:
            subj = []
        if not isinstance(subj, list) or any(not isinstance(x, str) or x not in ids for x in subj):
            c.bad(f"{w}.subjects", f"must be ids that exist; got {subj!r}")
            subj = []
        if framing in ("over_shoulder", "pov"):
            if len(subj) != 2 or subj[0] not in char_ids or subj[0] == subj[-1]:
                c.bad(f"{w}.subjects", f"{framing} needs exactly two: [the character we look from, what they look at]")
        blocking = c.obj(s.get("blocking") or {}, f"{w}.blocking")
        # Moves carry over: whoever moved last shot starts this one where they stopped.
        for st in (state, pstate):
            for k, v in st.items():
                if v["move_to"]:
                    st[k] = {**v, "position": v["move_to"], "move_to": None}
        for k, b in blocking.items():
            bw = f"{w}.blocking.{k}"
            b = c.obj(b, bw)
            if k in state:
                c.keys(b, bw, ["position", "facing", "pose", "on", "seat", "move_to"])
                state[k] = placement(b, bw, state[k])
            elif k in pstate:
                c.keys(b, bw, ["position", "facing", "move_to"])
                pstate[k] = {
                    "position": c.point(b.get("position"), f"{bw}.position", pstate[k]["position"]),
                    "facing": c.num(b.get("facing"), f"{bw}.facing", -360, 360, pstate[k]["facing"]),
                    "move_to": c.point(b.get("move_to"), f"{bw}.move_to", None),
                }
            else:
                c.bad(bw, "unknown id")
        secs = c.num(s.get("seconds"), f"{w}.seconds", 1, 15, 3.0)
        total += secs
        shots.append({
            "description": c.text(s.get("description"), f"{w}.description", 300),
            "dialogue": c.text(s.get("dialogue"), f"{w}.dialogue", 300),
            "seconds": secs, "framing": framing, "subjects": subj,
            "angle": c.pick(s.get("angle"), f"{w}.angle", "angles", "eye"),
            "azimuth": c.num(s.get("azimuth"), f"{w}.azimuth", -180, 180, None),
            "lens": c.num(s.get("lens"), f"{w}.lens", 14, 135, None),
            "move": c.pick(s.get("move"), f"{w}.move", "moves", "static"),
            "cast": dict(state), "set": dict(pstate),
        })
    if total > LIMITS["seconds"]:
        c.bad("shots", f"total length {total:g}s is over the {LIMITS['seconds']}s limit")
    out = {
        "title": c.text(raw.get("title"), "title", 100, "Storyboard") or "Storyboard",
        "location": c.pick(raw.get("location"), "location", "locations", "void"),
        "lighting": c.pick(raw.get("lighting"), "lighting", "lighting", "day"),
        "style": c.pick(raw.get("style"), "style", "styles", "color"),
        "aspect": c.pick(raw.get("aspect"), "aspect", "aspects", "16:9"),
        "characters": chars, "props": props, "shots": shots,
    }
    if c.problems:
        raise SpecError(c.problems)
    return out
