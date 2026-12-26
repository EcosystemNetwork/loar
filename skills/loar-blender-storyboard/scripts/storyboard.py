#!/usr/bin/env python3
"""LOAR Blender storyboard: turn a scene spec (JSON) into 3D storyboard panels.

  python3 storyboard.py scene.json --out board            panels + sheet + .blend
  python3 storyboard.py scene.json --check                validate only (no Blender needed)
  python3 storyboard.py scene.json --out board --shots 2,5 --samples 8     quick look
  python3 storyboard.py scene.json --out board --animatic  also a low-res moving version
  python3 storyboard.py scene.json --out board --device gpu   render on an NVIDIA card

Needs Python with `bpy` (pip install bpy) and Pillow; --animatic also needs ffmpeg.
"""
from __future__ import annotations

import argparse
import contextlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from spec import SpecError, normalize  # noqa: E402


@contextlib.contextmanager
def quiet():
    """Blender prints per-tile progress to the C-level stdout; keep it off ours."""
    sys.stdout.flush()
    keep, null = os.dup(1), os.open(os.devnull, os.O_WRONLY)
    os.dup2(null, 1)
    try:
        yield
    finally:
        sys.stdout.flush()
        os.dup2(keep, 1)
        os.close(keep)
        os.close(null)


def noir(path):
    from PIL import Image, ImageOps
    im = ImageOps.autocontrast(Image.open(path).convert("L"), cutoff=(3, 1))
    im.point([min(255, int(255 * (v / 255) ** 1.15)) for v in range(256)]).convert("RGB").save(path, compress_level=3)


def sheet(spec, panels, out: Path):
    """Printable contact sheet: every panel with its shot notes."""
    from PIL import Image, ImageDraw, ImageFont

    def font(size, bold=False):
        try:
            return ImageFont.truetype("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf", size)
        except OSError:
            return ImageFont.load_default(size)

    first = Image.open(panels[0]["path"])
    cols = min(len(panels), 3 if first.width >= first.height else 4)
    pw = 600 if first.width >= first.height else 400
    ph = round(pw * first.height / first.width)
    pad, title_h, small, body = 32, 96, font(17), font(19)
    probe = ImageDraw.Draw(first)

    def wrap(text, f, limit):
        lines, line = [], ""
        for word in text.split():
            while probe.textlength(word, font=f) > pw:  # unbroken scripts and long tokens
                cut = next(n for n in range(len(word), 0, -1) if n == 1 or probe.textlength(word[:n], font=f) <= pw)
                lines, line, word = lines + ([line] if line else []) + [word[:cut]], "", word[cut:]
            trial = f"{line} {word}".strip()
            if probe.textlength(trial, font=f) <= pw:
                line = trial
            else:
                lines, line = lines + [line], word
        lines += [line] if line else []
        if len(lines) > limit:
            lines = lines[:limit]
            lines[-1] = lines[-1].rstrip(" .,") + "..."
        return lines

    notes = []
    for p in panels:
        s = spec["shots"][p["index"]]
        notes.append((wrap(s["description"], body, 4), wrap(f'"{s["dialogue"]}"' if s["dialogue"] else "", body, 3)))
    rows = [range(i, min(i + cols, len(panels))) for i in range(0, len(panels), cols)]
    row_h = [ph + 46 + 27 * max(len(notes[j][0]) + len(notes[j][1]) for j in r) + 34 for r in rows]
    im = Image.new("RGB", (cols * pw + (cols + 1) * pad, title_h + sum(row_h) + pad // 2), "#f4f1ea")
    d = ImageDraw.Draw(im)
    d.text((pad, 34), spec["title"], fill="#1b1a18", font=font(34, True))
    y = title_h
    for r, h in zip(rows, row_h):
        for c, j in enumerate(r):
            p, s, x = panels[j], spec["shots"][panels[j]["index"]], pad + c * (pw + pad)
            im.paste(Image.open(p["path"]).convert("RGB").resize((pw, ph), Image.LANCZOS), (x, y))
            head = f'{p["index"] + 1}  {s["framing"].replace("_", " ").capitalize()}'
            d.text((x, y + ph + 12), head, fill="#1b1a18", font=font(19, True))
            meta = f'{s["seconds"]:g}s  {p["lens"]}mm' + ("" if s["move"] == "static" else f'  {s["move"].replace("_", " ")}')
            d.text((x + pw, y + ph + 14), meta, fill="#6d675d", font=small, anchor="ra")
            ty = y + ph + 44
            for lines, col in zip(notes[j], ("#3a3732", "#8a3b22")):
                for line in lines:
                    d.text((x, ty), line, fill=col, font=body)
                    ty += 27
        y += h
    im.save(out, compress_level=6)


def animatic(stage, out: Path, noir_style: bool):
    if not shutil.which("ffmpeg"):
        raise SystemExit("--animatic needs ffmpeg on PATH")
    step = 3  # 8 fps is enough to judge timing
    with tempfile.TemporaryDirectory() as tmp:
        n = 0
        for p in stage.panels:
            still = stage.spec["shots"][p["index"]]["move"] == "static" and not any(
                st["move_to"] or st.get("pose") in ("walk", "run")
                for group in ("cast", "set") for st in stage.spec["shots"][p["index"]][group].values())
            prev = None
            for f in range(p["start"], p["end"] + 1, step):
                path = Path(tmp) / f"{n:05d}.png"
                if still and prev:
                    shutil.copyfile(prev, path)
                else:
                    with quiet():
                        stage.render(f, p["camera"], path, 6, 50)
                    if noir_style:
                        noir(path)
                prev, n = path, n + 1
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", "8", "-i", f"{tmp}/%05d.png",
                        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-movflags", "+faststart", str(out)], check=True)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("spec", type=Path)
    ap.add_argument("--out", type=Path, default=Path("storyboard"))
    ap.add_argument("--samples", type=int, default=24, help="1-256; 8 is a quick draft (default 24)")
    ap.add_argument("--shots", help="only these shot numbers, e.g. 1,3")
    ap.add_argument("--check", action="store_true", help="validate the spec and stop")
    ap.add_argument("--animatic", action="store_true", help="also render animatic.mp4")
    ap.add_argument("--device", choices=("cpu", "gpu"), default="cpu", help="gpu needs an NVIDIA card (default cpu)")
    ap.add_argument("--only", choices=("panels", "blend"), help="skip the .blend, or make nothing else")
    a = ap.parse_args(argv)
    try:
        spec = normalize(json.loads(a.spec.read_text(encoding="utf-8")))
    except (SpecError, json.JSONDecodeError) as e:
        print(e, file=sys.stderr)
        return 2
    want = set(range(1, len(spec["shots"]) + 1))
    if a.shots:
        try:
            pick = {int(x) for x in a.shots.split(",")}
        except ValueError:
            pick = set()
        if not pick or not pick <= want:
            print(f"--shots must be numbers from 1 to {len(want)}", file=sys.stderr)
            return 2
        want = pick
    if a.check:
        print(f"OK: {len(spec['shots'])} shots, {sum(s['seconds'] for s in spec['shots']):g}s")
        return 0
    from build import Stage
    import bpy

    a.out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    with quiet():
        stage = Stage(spec)
        if a.only != "panels":
            bpy.context.preferences.filepaths.save_version = 0
            bpy.ops.wm.save_as_mainfile(filepath=str((a.out / "scene.blend").resolve()), compress=True)
    if a.only == "blend":
        want = set()
    cards = None
    if a.device == "gpu" and want:
        try:
            with quiet():
                cards = stage.use_gpu()
        except RuntimeError as e:
            print(e, file=sys.stderr)
            return 3
    done = []
    for p in stage.panels:
        if p["index"] + 1 not in want:
            continue
        path = (a.out / f"shot_{p['index'] + 1:02d}.png").resolve()
        with quiet():
            stage.render(p["frame"], p["camera"], path, max(1, min(256, a.samples)))
        if spec["style"] == "noir":
            noir(path)
        done.append({**p, "path": path})
        print(json.dumps({"progress": len(done), "of": len(want), "file": path.name}), flush=True)
    if done:
        sheet(spec, done, a.out / "storyboard.png")
    if a.animatic and done:
        animatic(stage, a.out / "animatic.mp4", spec["style"] == "noir")
    manifest = {
        "title": spec["title"], "blender": bpy.app.version_string, "seconds": round(time.time() - t0, 1),
        "device": cards or "cpu", "sheet": "storyboard.png" if done else None,
        "blend": None if a.only == "panels" else "scene.blend", "animatic": "animatic.mp4" if a.animatic and done else None,
        "panels": [{**{k: v for k, v in p.items() if k != "path"}, "file": p["path"].name} for p in done],
        "notes": stage.notes,
    }
    (a.out / "manifest.json").write_text(json.dumps(manifest, indent=2))
    for n in stage.notes:
        print(n)
    print(f"Wrote {a.out}/ in {manifest['seconds']}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
