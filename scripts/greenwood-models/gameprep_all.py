"""Run gameprep.py over every Greenwood asset and write the game manifest.

  python3 gameprep_all.py [--only id,id,...] [--jobs 4] [--force]

Reads  assets/greenwood/characters/<id>/rigged.glb  and  assets/greenwood/models/<id>/model.glb
Writes assets/greenwood/game/<characters|items>/<id>/...  and  assets/greenwood/game/manifest.json
"""
import argparse, json, math, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("LOAR_ROOT", Path(__file__).resolve().parents[2]))
GW = ROOT / "assets" / "greenwood"
GAME = GW / "game"
# catalog.json: the first text-prompt items. designs.json: drawing-first items made by pipeline.py.
CATALOG = {i["id"]: i for f in ("catalog.json", "designs.json") for i in json.load(open(HERE / f))["items"]}

# Standing height in metres by archetype and sex (matches the prompt's build/height words).
HEIGHT = {"archer": (1.76, 1.66), "brawler": (1.88, 1.76), "rogue": (1.64, 1.55),
          "friar": (1.70, 1.60), "ranger": (1.86, 1.76)}

# Longest dimension in metres, by catalog name stem.
SIZE = {
    "morning-star": .80, "war-hammer": .90, "flail": .80, "crossbow": .85, "quarterstaff": 1.80,
    "shortbow": 1.20, "halberd": 2.10, "hand-axe": .55, "spear": 2.00, "sling": .90,
    "flanged-mace": .70, "dagger": .35, "heater-shield": .75, "kite-shield": 1.00, "wicker-targe": .50,
    "leather-cap": .24, "padded-coif": .32, "mail-coif": .34, "nasal-helm": .30, "bascinet": .34,
    "gambeson": .80, "breastplate": .55, "tabard": 1.00, "mail-hauberk": 1.00, "vambraces": .28,
    "couters": .16, "pauldrons": .32, "archer-s-gloves": .25, "fingerless-gloves": .22,
    "gauntlets": .30, "greaves": .45, "hose-with-knee-cops": 1.00, "cuisses": .50, "sabatons": .30,
    "wrapped-foot-cloths": .28, "turnshoes": .28, "half-cape": .70, "hooded-cloak": 1.40,
    "mantle": .60, "back-quiver-full-of-arrows": .80, "bolt-case": .45, "hip-quiver": .55,
    "well": 1.80, "market-stall": 2.60, "anvil": .70, "cauldron": .70, "wooden-cart": 2.60,
    "coin-sack": .25, "signpost": 2.20, "gravestone": 1.10, "gibbet-cage": 2.00, "lute": .90,
    "hay-bale": 1.10, "mile-stone": 1.00, "lantern": .35, "rowing-boat": 3.60,
    "loaf-and-cheese-board": .45, "archery-target": 1.40, "barrel-of-ale": .90, "bee-skep": .50,
    "stocks": 1.60, "tax-ledger-on-a-lectern": 1.30, "bedroll": .70, "hourglass": .25,
    "bear-trap": .50, "treasure-chest": .90,
}
# How to find the grip on hand items: fraction t from the butt toward the head (wider end).
GRIP = {"morning-star": .2, "war-hammer": .2, "flail": .15, "hand-axe": .2, "flanged-mace": .2,
        "spear": .35, "halberd": .35, "quarterstaff": .5, "shortbow": .5, "crossbow": .3, "sling": .05}
CARRYABLE_PROPS = {"coin-sack", "lantern", "lute", "loaf-and-cheese-board", "bedroll", "hourglass",
                   "bear-trap"}
GRID = (10, 4)          # every character's inventory grid (PR #51)
CELL_M = 0.25           # one inventory cell ~ 25 cm of item

# Tripo biped (41 bones) -> Unity Humanoid / generic humanoid names, for retargeting.
HUMANOID = {
    "Hips": "Hip", "Spine": "Waist", "Chest": "Spine01", "UpperChest": "Spine02",
    "Neck": "NeckTwist01", "Head": "Head",
    "LeftShoulder": "L_Clavicle", "LeftUpperArm": "L_Upperarm", "LeftLowerArm": "L_Forearm",
    "LeftHand": "L_Hand", "RightShoulder": "R_Clavicle", "RightUpperArm": "R_Upperarm",
    "RightLowerArm": "R_Forearm", "RightHand": "R_Hand",
    "LeftUpperLeg": "L_Thigh", "LeftLowerLeg": "L_Calf", "LeftFoot": "L_Foot", "LeftToes": "L_ToeBase",
    "RightUpperLeg": "R_Thigh", "RightLowerLeg": "R_Calf", "RightFoot": "R_Foot",
    "RightToes": "R_ToeBase",
}
# Equipment slot -> bone the item attaches to (sockets are bone-relative; offsets TBD per item).
SLOT_BONE = {"main_hand": "R_Hand", "off_hand": "L_Hand", "head": "Head", "back": "Spine02",
             "quiver": "Spine02", "torso": "Spine01", "arms": "L_Forearm", "hands": "R_Hand",
             "legs": "Pelvis", "feet": "R_Foot"}


def stem(item_id):
    return item_id.split("-", 2)[2]


def char_spec(cid, meta):
    arche, sex = cid.split("-")[3], cid.split("-")[4]
    h = HEIGHT[arche][0 if sex == "m" else 1]
    return {"id": cid, "kind": "character", "slot": "base_body", "size_m": h, "axis": "height",
            "pivot": "feet", "lods": [20000, 8000, 3000], "tex": [2048, 1024, 512],
            "collision": "none", "archetype": arche, "sex": sex}


def item_spec(iid):
    it = CATALOG[iid]; st = stem(iid); size = it.get("size_m") or SIZE[st]
    prop = it["slot"] == "prop"
    big = size >= 1.5
    if prop:
        lods, tex = ([15000, 6000, 2000], [2048, 1024, 512]) if big else ([8000, 3000, 1000], [1024, 512, 256])
    else:
        lods, tex = [8000, 3000, 1000], [1024, 512, 256]
    grip = None
    if it.get("grip"):
        grip = it["grip"]
    elif it["slot"] == "off_hand":
        grip = {"mode": "shield"}
    elif it["slot"] == "main_hand":
        grip = {"mode": "blade"} if st == "dagger" else {"mode": "haft", "t": GRIP[st]}
    return {"id": iid, "kind": "item", "slot": it["slot"], "size_m": size, "axis": "longest", "grip": grip,
            "pivot": "bottom" if prop else "center", "lods": lods, "tex": tex,
            "collision": "hull" if prop else "box", "name": it["name"], "rarity": it.get("rarity"),
            "faction": it.get("faction"), "material": it.get("material")}


def grid_cells(size_xyz):
    dims = sorted(size_xyz, reverse=True)
    h = max(1, min(GRID[1], math.ceil(dims[0] / CELL_M - 0.15)))
    w = max(1, min(2, math.ceil(dims[1] / CELL_M - 0.15)))
    return [w, h]


def pack_web(out, iid):
    """Rigged models: replace the Draco + WebP web files with Meshopt + KTX2 (web_pack.mjs)."""
    st = json.loads((out / "stats.json").read_text())
    names = [f"{iid}_LOD{l['lod']}.glb" for l in st["lods"]]
    subprocess.run(["node", str(HERE / "web_pack.mjs"), *(str(p) for n in names for p in (out / n, out / "web" / n))],
                   check=True, capture_output=True, text=True, timeout=1800)
    for l, n in zip(st["lods"], names):
        l["web_bytes"] = (out / "web" / n).stat().st_size
    st["web_compression"] = "meshopt+ktx2"
    (out / "stats.json").write_text(json.dumps(st, indent=1))


def run(job, force):
    src, out, spec = job
    if (out / "stats.json").exists() and not force:
        return spec["id"], "skip", None
    out.mkdir(parents=True, exist_ok=True)
    (out / "spec.json").write_text(json.dumps(spec, indent=1))
    r = subprocess.run(["blender", "-b", "--factory-startup", "-P", str(HERE / "gameprep.py"), "--",
                        str(src), str(out), str(out / "spec.json")],
                       capture_output=True, text=True, timeout=1800)
    ok = "GAMEPREP OK" in r.stdout
    (out / "blender.log").write_text(r.stdout[-20000:] + "\n--- stderr ---\n" + r.stderr[-8000:])
    if ok and spec["kind"] == "character":
        try:
            pack_web(out, spec["id"])
        except (subprocess.SubprocessError, OSError) as e:
            (out / "stats.json").unlink()  # so the next run does it again
            return spec["id"], "FAIL", f"web pack: {getattr(e, 'stderr', '') or e}"[-1500:]
    return spec["id"], "ok" if ok else "FAIL", None if ok else (r.stderr or r.stdout)[-1500:]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only"); ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    only = set(a.only.split(",")) if a.only else None

    jobs = []
    for d in sorted((GW / "characters").glob("*")):
        if (d / "rigged.glb").exists() and (not only or d.name in only):
            meta = json.load(open(d / "meta.json"))
            jobs.append((d / "rigged.glb", GAME / "characters" / d.name, char_spec(d.name, meta)))
    for d in sorted((GW / "models").glob("*")):
        if (d / "model.glb").exists() and d.name in CATALOG and (not only or d.name in only):
            jobs.append((d / "model.glb", GAME / "items" / d.name, item_spec(d.name)))

    with ThreadPoolExecutor(a.jobs) as ex:
        for iid, status, err in ex.map(lambda j: run(j, a.force), jobs):
            print(f"{status:5} {iid}" + (f"\n{err}" if err else ""), flush=True)

    # Manifest over everything that has been prepared so far.
    entries = []
    for kind in ("characters", "items"):
        base = GAME / kind
        if not base.exists():
            continue
        for d in sorted(base.iterdir()):
            if not (d / "stats.json").exists():
                continue
            spec, st = json.load(open(d / "spec.json")), json.load(open(d / "stats.json"))
            rel = lambda p: str((d / p).relative_to(GAME))
            e = {"id": spec["id"], "kind": spec["kind"], "slot": spec["slot"],
                 "size_m": st["bbox_m"]["size"], "pivot": spec["pivot"],
                 "files": {"fbx": rel(f"{spec['id']}.fbx"),
                           "glb": [rel(f"{spec['id']}_LOD{l['lod']}.glb") for l in st["lods"]],
                           "web": [rel(f"web/{spec['id']}_LOD{l['lod']}.glb") for l in st["lods"]],
                           "icon": rel("icon.png")},
                 "lods": st["lods"], "web_compression": st.get("web_compression", "draco+webp")}
            if spec["kind"] == "character":
                known = set(HUMANOID.values()) <= set(st.get("bones", []))
                if not known:
                    print(f"CHECK {spec['id']}: bones differ from tripo-biped-41, so the humanoid map does not fit it")
                e.update(archetype=spec["archetype"], sex=spec["sex"], skeleton="tripo-biped-41" if known else "unmapped",
                         height_m=spec["size_m"])
            else:
                carry = spec["slot"] != "prop" or stem(spec["id"]) in CARRYABLE_PROPS
                e.update(name=spec["name"], rarity=spec["rarity"], faction=spec["faction"],
                         material=spec["material"], collision=spec["collision"],
                         inventory={"cells": grid_cells(st["bbox_m"]["size"])} if carry else None,
                         attach_bone=SLOT_BONE.get(spec["slot"]), grip=st.get("grip"))
            entries.append(e)
    manifest = {
        "universe": "greenwood-outlaws", "version": 1, "units": "metres",
        "axes": {"up": "+Y", "forward": "+Z", "note": "glTF convention; FBX exported -Z fwd/Y up for Unity/Unreal"},
        "inventory_grid": {"cols": GRID[0], "rows": GRID[1], "cell_m": CELL_M},
        "skeleton": {"id": "tripo-biped-41", "humanoid_map": HUMANOID, "fingers": False},
        "lod_screen_size": [0.5, 0.2, 0.05],
        "assets": entries,
    }
    GAME.mkdir(parents=True, exist_ok=True)
    (GAME / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"manifest: {len(entries)} assets -> {GAME / 'manifest.json'}")


if __name__ == "__main__":
    main()
