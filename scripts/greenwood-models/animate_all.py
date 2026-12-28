"""Clips and pose checks for every game-ready character. Free: Blender only, no Tripo calls.

  python3 animate_all.py                          # dressed characters, clips next to the models
  python3 animate_all.py --set characters         # the bare bodies
  python3 animate_all.py --only gw-char-003-brawler-m --check-dir /tmp/qa --force

Writes <dir>/<asset>_anims.glb per character (one file serves all LODs), <check dir>/<id>/ with
report.json and pictures, and <check dir>/summary.json. Exits 1 if any character fails a check.
LOAR_ROOT and BLENDER work as in gameprep_all.py. --out writes the clips somewhere else.
"""
import argparse, json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("LOAR_ROOT", HERE.parents[1]))
BLENDER = os.environ.get("BLENDER", os.path.expanduser("~/Applications/blender-5.2.1-linux-x64/blender"))
ap = argparse.ArgumentParser()
ap.add_argument("--set", choices=["dressed", "characters"], default="dressed")
ap.add_argument("--only", default=""); ap.add_argument("--jobs", type=int, default=1)
ap.add_argument("--lod", type=int, default=0, help="LOD to check the poses on")
ap.add_argument("--out"); ap.add_argument("--check-dir"); ap.add_argument("--force", action="store_true")
a = ap.parse_args()
base = ROOT / "assets/greenwood/game" / a.set
checks = Path(a.check_dir) if a.check_dir else ROOT / "assets/greenwood/pose-check" / a.set
only = {x for x in a.only.split(",") if x}
dirs = [d for d in sorted(base.iterdir()) if d.is_dir() and (not only or d.name in only)]


def blender(script, *args):
    r = subprocess.run([BLENDER, "-b", "--factory-startup", "--python-exit-code", "2", "--python", str(HERE / script), "--", *map(str, args)],
                       capture_output=True, text=True)
    return r.returncode, r.stdout + r.stderr


def one(d):
    stem = d.name + ("_dressed" if a.set == "dressed" else "")
    lod0, model = d / f"{stem}_LOD0.glb", d / f"{stem}_LOD{a.lod}.glb"
    clips = (Path(a.out) / d.name if a.out else d) / f"{stem}_anims.glb"; qa = checks / d.name; qa.mkdir(parents=True, exist_ok=True)
    if a.force or not clips.exists() or clips.stat().st_mtime < lod0.stat().st_mtime:
        code, log = blender("animate.py", lod0, clips); (qa / "animate.log").write_text(log)
        if code:
            return d.name, [f"animate.py failed: {log.strip().splitlines()[-1][:200]}"], {}
    rep = qa / "report.json"; rep.unlink(missing_ok=True)
    code, log = blender("pose_check.py", model, qa, clips); (qa / "check.log").write_text(log)
    if not rep.exists():
        return d.name, [f"pose_check.py failed: {log.strip().splitlines()[-1][:200]}"], {}
    r = json.loads(rep.read_text())
    return d.name, r["fail"], r


bad, summary = 0, {}
with ThreadPoolExecutor(a.jobs) as ex:
    for name, fail, r in ex.map(one, dirs):
        bad += bool(fail); summary[name] = {"fail": fail, "clips": r.get("clips"), "poses": r.get("poses")}
        print(("FAIL " if fail else "ok   ") + name, "; ".join(fail), flush=True)
checks.mkdir(parents=True, exist_ok=True); (checks / "summary.json").write_text(json.dumps(summary, indent=1))
print(f"{len(dirs) - bad}/{len(dirs)} passed. Pictures and numbers: {checks}")
sys.exit(1 if bad or not dirs else 0)
