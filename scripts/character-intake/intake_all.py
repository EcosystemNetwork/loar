"""Run intake, mouth and movement on a folder of characters and count what comes out right without help.

  python3 intake_all.py <samples_dir> <work_dir> [--jobs 3] [--only a,b]
<samples_dir>/<id>/model.*   ->   <work_dir>/<id>/result.json, summary.json
"""
import argparse, json, os, shutil, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE = Path(__file__).resolve().parent; TALK = HERE.parent / "greenwood-models"; BL = os.environ.get("BLENDER", "blender")
ap = argparse.ArgumentParser(); ap.add_argument("src"); ap.add_argument("out"); ap.add_argument("--jobs", type=int, default=3); ap.add_argument("--only", default=""); a = ap.parse_args()


def bl(log, script, *args):
    try: r = subprocess.run([BL, "-b", "--factory-startup", "--python-exit-code", "2", "--python", str(script), "--", *map(str, args)], capture_output=True, text=True, timeout=240)
    except subprocess.TimeoutExpired: return "took over 4 minutes"
    log.write_text(r.stdout + r.stderr)
    if r.returncode == 0: return ""
    return ([x.strip() for x in (r.stdout + r.stderr).splitlines() if "Error" in x and "script failed" not in x] or ["see " + str(log)])[-1][:220]


def faces(dirs):
    subprocess.run(["uv", "run", "-q", "--no-project", str(TALK / "face_points.py"), *map(str, dirs)], capture_output=True, timeout=200)


def blank(p):
    r = subprocess.run(["uv", "run", "-q", "--no-project", "--with", "pillow", "python", "-c", "import sys;from PIL import Image,ImageStat;print(max(ImageStat.Stat(Image.open(sys.argv[1]).convert('L')).stddev))", str(p)], capture_output=True, text=True, timeout=100)
    return float(r.stdout or 0) < 4


def one(d):
    i = d.name; o = Path(a.out) / i; shutil.rmtree(o, ignore_errors=True); o.mkdir(parents=True); t = time.time(); r = {"id": i, "steps": {}}
    src = next(p for p in sorted(d.iterdir()) if p.name.startswith("model."))
    e = bl(o / "intake.log", HERE / "intake.py", src, o, i); S = r["steps"]
    if e: S["read"] = "FAIL " + e; return finish(o, r, t)
    k = json.loads((o / "intake.json").read_text()); r.update({x: k[x] for x in ("kind", "triangles", "problems", "notes", "face_shapes")}); S["read"] = "ok"
    if not (o / f"std/{i}_LOD0.glb").exists():
        S["skeleton"] = "NEEDS RIG"; ds = []
        for y in (0, 90, 180, 270):  # which way does it face, and can the mouth step work on it?
            f = o / f"look/{y}"; f.mkdir(parents=True); shutil.move(o / f"yaw{y}.png", f / "face.png"); (f / "view.json").write_text('{"x":0,"z":0,"scale":1}'); ds.append(f)
        faces(ds); ok = [f for f in ds if (f / "face.json").exists() and "error" not in json.loads((f / "face.json").read_text())]
        S["mouth"] = f"face found, front is at {ok[0].name} degrees" if ok else "NO FACE"; r["front"] = [int(f.name) for f in ok]
        return finish(o, r, t)
    S["skeleton"] = "ok" if not k["problems"] else "PROBLEM"; q = o / "qa"; q.mkdir(); s, w = o / "std", o / "talking"; w.mkdir()
    def body():
        e = bl(o / "clip.log", TALK / "talk.py", "clip", s / f"{i}_LOD0.glb", w / f"{i}_talk_anims.glb")
        if e: return "FAIL " + e
        e = bl(o / "pose.log", TALK / "pose_check.py", s / f"{i}_LOD0.glb", q / "pose", w / f"{i}_talk_anims.glb"); f = q / "pose/report.json"
        bad = json.loads(f.read_text())["fail"] if f.exists() else [e or "no report"]
        if not bad and blank(q / "pose/talk_1_34.jpg"): bad = ["nothing can be seen in the picture"]
        return "FAIL " + "; ".join(bad) if bad else "ok"
    def mouth():
        if k["face_shapes"]["mouth"]: return "already has one: " + k["face_shapes"]["mouth"][0]
        e = bl(o / "render.log", TALK / "talk.py", "render", s, i, q)
        if e: return "FAIL " + e
        faces([q])
        f = json.loads((q / "face.json").read_text()) if (q / "face.json").exists() else {"error": "face finder did not run"}
        if "error" in f: return "NO FACE " + f["error"]
        clean = o / "clean"; shutil.copytree(s, clean)  # the body checks are reading std/ at the same time
        e = bl(o / "cavity.log", HERE / "clean_mouth.py", clean, i, q)
        if e: return "FAIL " + e
        r["old_mouth_faces"] = json.loads((q / "cavity.json").read_text())
        e = bl(o / "build.log", TALK / "talk.py", "build", clean, i, q, w)
        if e: return "FAIL " + e
        e = bl(o / "check.log", TALK / "talk.py", "check", clean, i, q, w)
        bad = [e] if e else [x for x in json.loads((q / "mouth.json").read_text())["fail"] if not (x.endswith(" materials") and k["materials"] > 1)]
        return "FAIL " + "; ".join(bad)[:300] if bad else "ok"
    with ThreadPoolExecutor(2) as x: b, m = x.submit(body), x.submit(mouth); S["body"], S["mouth"] = b.result(), m.result()
    return finish(o, r, t)


def finish(o, r, t):
    r["seconds"] = round(time.time() - t); (o / "result.json").write_text(json.dumps(r, indent=1)); print(json.dumps(r), flush=True); return r


ds = [d for d in sorted(Path(a.src).iterdir()) if d.is_dir() and any(d.glob('model.*')) and (not a.only or d.name in a.only.split(","))]
with ThreadPoolExecutor(a.jobs) as ex: R = list(ex.map(one, ds))
(Path(a.out) / "summary.json").write_text(json.dumps(R, indent=1))
