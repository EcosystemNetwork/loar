"""Run gameprep_dressed.py over every dressed character and write dressed/manifest.json.

  python3 gameprep_dressed_all.py [--only id,id] [--jobs 2] [--force]

Reads  assets/greenwood/dress-full/<id>/dressed.glb   (dress.py)
Writes assets/greenwood/game/dressed/<id>/...  and  assets/greenwood/game/dressed/manifest.json
"""
import argparse, json, subprocess
from concurrent.futures import ThreadPoolExecutor
from gameprep_all import GW, GAME, HERE, HEIGHT, HUMANOID

OUT = GAME / "dressed"


def height(cid):
    _, _, _, arche, sex = cid.split("-")
    return HEIGHT[arche][0 if sex == "m" else 1]


def run(cid, force):
    out = OUT / cid
    if (out / "stats.json").exists() and not force:
        return cid, "skip", ""
    out.mkdir(parents=True, exist_ok=True)
    (out / "stats.json").unlink(missing_ok=True)
    r = subprocess.run(["blender", "-b", "--factory-startup", "-P", str(HERE / "gameprep_dressed.py"), "--",
                        str(GW / "dress-full" / cid / "dressed.glb"), str(out), cid, str(height(cid))],
                       capture_output=True, text=True, timeout=1800)
    (out / "blender.log").write_text(r.stdout[-20000:] + "\n--- stderr ---\n" + r.stderr[-8000:])
    ok = "GAMEPREP OK" in r.stdout
    return cid, "ok" if ok else "FAIL", "" if ok else (r.stderr or r.stdout)[-1500:]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only"); ap.add_argument("--jobs", type=int, default=2)
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    ids = sorted(p.parent.name for p in (GW / "dress-full").glob("*/dressed.glb"))
    if a.only:
        ids = [i for i in ids if i in a.only.split(",")]
    with ThreadPoolExecutor(a.jobs) as ex:
        for cid, status, err in ex.map(lambda i: run(i, a.force), ids):
            print(f"{status:5} {cid} {err}", flush=True)
    assets = []
    for d in sorted(p.parent for p in OUT.glob("*/stats.json")):
        st = json.load(open(d / "stats.json")); i = st["id"]; n = [l["lod"] for l in st["lods"]]
        assets.append({"id": i, "character": d.name, "height_m": height(d.name), "size_m": st["bbox_m"]["size"],
                       "files": {"fbx": f"{d.name}/{i}.fbx", "glb": [f"{d.name}/{i}_LOD{k}.glb" for k in n],
                                 "web": [f"{d.name}/web/{i}_LOD{k}.glb" for k in n]},
                       "lods": st["lods"], "materials": 1,
                       "extra_bones": [b for b in st["bones"] if b.startswith(("Gear_", "Cloth_"))]})
    (OUT / "manifest.json").write_text(json.dumps({
        "universe": "greenwood-outlaws", "version": 1, "units": "metres", "axes": {"up": "+Y", "forward": "+Z"},
        "skeleton": {"id": "tripo-biped-41", "humanoid_map": HUMANOID}, "assets": assets}, indent=1))
    print(f"manifest: {len(assets)} dressed characters")


if __name__ == "__main__":
    main()
