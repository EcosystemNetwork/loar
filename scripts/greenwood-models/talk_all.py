"""Make game-ready characters talk: mouth, gesture clip, checks and pictures. One command, no credits.

  python3 talk_all.py --only gw-char-010-ranger-m     # sample
  python3 talk_all.py                                  # every dressed character that is new or changed
  python3 talk_all.py --set characters --jobs 2        # the bare bodies

Reads  assets/greenwood/game/<set>/<id>/      (never changed)
Writes assets/greenwood/game/<set>-talking/<id>/ + manifest.json, and pictures in assets/greenwood/talk-check/<set>/
Exits 1 if any character fails; a failed one is left out of the manifest. LOAR_ROOT, BLENDER as in animate_all.py.
"""
import argparse, json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("LOAR_ROOT", HERE.parents[1]))
BLENDER = os.environ.get("BLENDER", os.path.expanduser("~/Applications/blender-5.2.1-linux-x64/blender"))
ap = argparse.ArgumentParser()
ap.add_argument("--set", choices=["dressed", "characters"], default="dressed")
ap.add_argument("--only", default=""); ap.add_argument("--jobs", type=int, default=1)
ap.add_argument("--out"); ap.add_argument("--check-dir"); ap.add_argument("--force", action="store_true")
a = ap.parse_args()
SRC = ROOT / "assets/greenwood/game" / a.set
OUT = Path(a.out) if a.out else SRC.with_name(a.set + "-talking")
QA = Path(a.check_dir) if a.check_dir else ROOT / "assets/greenwood/talk-check" / a.set
only = {x for x in a.only.split(",") if x}
ids = [d.name for d in sorted(SRC.iterdir()) if d.is_dir() and (not only or d.name in only)]
if missing := only - set(ids):
    sys.exit(f"not found in {SRC}: {', '.join(sorted(missing))}")
stem = lambda i: i + ("_dressed" if a.set == "dressed" else "")
CODE = max((HERE / f).stat().st_mtime for f in ("talk.py", "face_points.py", "animate.py", "pose_check.py"))


def blender(log, script, *args):
    r = subprocess.run([BLENDER, "-b", "--factory-startup", "--python-exit-code", "2", "--python", str(HERE / script), "--", *map(str, args)],
                       capture_output=True, text=True, timeout=900)
    log.write_text(r.stdout + r.stderr)
    lines = [x for x in (r.stdout + r.stderr).splitlines() if ("Error" in x or "lip" in x) and "script failed" not in x]
    return "" if r.returncode == 0 else f"{log.stem} failed: {(lines or ['see ' + str(log)])[-1][:200]}"


def current(i):
    f = QA / i / "result.json"
    if a.force or not f.exists() or json.loads(f.read_text())["fail"] or not (OUT / i / "talk.json").exists():
        return False
    newest = max([CODE] + [(SRC / i / f"{stem(i)}_LOD{n}.glb").stat().st_mtime for n in range(3)])
    face = QA / i / "face.json"  # may have been corrected by hand
    return f.stat().st_mtime > max(newest, face.stat().st_mtime)


def look(i):
    (QA / i).mkdir(parents=True, exist_ok=True); (QA / i / "result.json").unlink(missing_ok=True)
    return blender(QA / i / "render.log", "talk.py", "render", SRC / i, stem(i), QA / i)


def make(i):
    q, s, o = QA / i, SRC / i, OUT / i; o.mkdir(parents=True, exist_ok=True)
    face = json.loads((q / "face.json").read_text())
    if "error" in face:
        return ["face: " + face["error"]]
    clips = o / f"{stem(i)}_talk_anims.glb"
    with ThreadPoolExecutor(2) as two:  # the two halves do not depend on each other
        jobs = [two.submit(blender, q / "build.log", "talk.py", "build", s, stem(i), q, o),
                two.submit(blender, q / "clip.log", "talk.py", "clip", s / f"{stem(i)}_LOD0.glb", clips)]
        if e := [j.result() for j in jobs if j.result()]:
            return e
    (q / "mouth.json").unlink(missing_ok=True); (q / "pose/report.json").unlink(missing_ok=True)
    with ThreadPoolExecutor(2) as two:
        mouth = two.submit(blender, q / "check.log", "talk.py", "check", s, stem(i), q, o)
        pose = two.submit(blender, q / "pose.log", "pose_check.py", o / f"{stem(i)}_LOD2.glb", q / "pose", clips)
        e = mouth.result(); fail = [e] if e else json.loads((q / "mouth.json").read_text())["fail"]; e = pose.result()
    rep = q / "pose/report.json"
    return fail + (json.loads(rep.read_text())["fail"] if rep.exists() else [e or "no pose report"])


todo = [i for i in ids if not current(i)]
bad = 0
with ThreadPoolExecutor(a.jobs) as ex:
    looks = dict(zip(todo, ex.map(look, todo)))
    good = [i for i in todo if not looks[i]]
    if good:
        subprocess.run(["uv", "run", "--quiet", "--no-project", str(HERE / "face_points.py"), *(str(QA / i) for i in good)],
                       check=True, stderr=None if os.environ.get("VERBOSE") else subprocess.DEVNULL)
    runs = {ex.submit(lambda i=i: [looks[i]] if looks[i] else make(i)): i for i in todo}
    for r in as_completed(runs):  # saved one by one, so a stopped run carries on where it was
        i, fail = runs[r], r.result()
        bad += bool(fail); (QA / i / "result.json").write_text(json.dumps({"fail": fail}))
        print(("FAIL " if fail else "ok   ") + i, "; ".join(fail), flush=True)
assets = []
for t in sorted(OUT.glob("*/talk.json")):
    i = t.parent.name; r = QA / i / "result.json"
    if r.exists() and not json.loads(r.read_text())["fail"]:
        assets.append({"id": stem(i), "character": i, **json.loads(t.read_text()), "morph": "jawOpen", "files": {
            "fbx": f"{i}/{stem(i)}.fbx", "glb": [f"{i}/{stem(i)}_LOD{n}.glb" for n in range(3)],
            "web": [f"{i}/web/{stem(i)}_LOD{n}.glb" for n in range(3)], "clips": f"{i}/{stem(i)}_talk_anims.glb"}})
OUT.mkdir(parents=True, exist_ok=True)
(OUT / "manifest.json").write_text(json.dumps({"version": 1, "units": "metres", "assets": assets}, indent=1))
print(f"{len(todo) - bad} made, {len(ids) - len(todo)} already current, {bad} failed. Pictures: {QA}")
sys.exit(1 if bad or not ids else 0)
