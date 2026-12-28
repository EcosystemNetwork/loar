"""Front door for any character file: work out what it is, say what is missing, put it in one standard form.

  blender -b --factory-startup --python intake.py -- <model.glb|vrm|fbx|obj> <work_dir> <id> [yaw]

Writes <work_dir>/intake.json (the findings), and for a usable skeleton <work_dir>/std/<id>_LOD{0,1,2}.glb:
metres, feet on the floor, facing -Y in Blender, one mesh, tripo-style bone names so that talk.py and
animate.py work on it. intake.json keeps the owner's bone names ("bones") so they can be put back.
Without a skeleton it writes four head pictures; intake_all.py finds the face in them. Source is never changed.
"""
import bpy, json, math, os, re, shutil, sys, tempfile
import numpy as np
from mathutils import Matrix, Vector
SRC, OUT, ID, *REST = sys.argv[sys.argv.index("--") + 1:]
os.makedirs(OUT + "/std", exist_ok=True)
rep = {"id": ID, "file": os.path.basename(SRC), "mb": round(os.path.getsize(SRC) / 1e6, 1), "problems": [], "notes": []}

# ---- skeleton names -------------------------------------------------------------------------------------------
PARTS = {"Clavicle": ("shoulder", "clavicle", "collar", "collarbone"), "Upperarm": ("upperarm", "arm", "uparm"), "Forearm": ("forearm", "lowerarm", "lowarm", "elbow"),
         "Hand": ("hand", "palm", "wrist"), "Thigh": ("thigh", "upleg", "upperleg"), "Calf": ("calf", "leg", "lowerleg", "shin", "knee", "lowleg"),
         "Foot": ("foot", "ankle"), "ToeBase": ("toebase", "toe", "toes", "ball")}
MID = {"Hip": ("hips", "hip", "pelvis"), "Head": ("head",)}
NEED = ["Hip", "Head"] + [f"{s}_{p}" for s in "LR" for p in ("Upperarm", "Forearm", "Hand", "Thigh", "Calf", "Foot")]


def split(name):
    """'mixamorig:LeftArm' -> ('L', 'arm')"""
    n = re.sub(r"^(.*:|mixamorig\d*_?|J_Bip_|Bip\d+[ _]|DEF-|ORG-|CC_Base_|Armature_)", "", name)
    n = re.sub(r"\.\d{3}$", "", n); n = re.sub(r"([a-z])([A-Z])", r"\1_\2", n).lower()
    t = [x for x in re.split(r"[^a-z]+", n) if x]; side = None
    for x, s in (("left", "L"), ("right", "R"), ("l", "L"), ("r", "R")):
        if x in t:
            t.remove(x); side = s; break
    return side, "".join(x for x in t if x != "c")


def recognise(bones):
    got = {}
    for b in bones:
        side, core = split(b.name)
        table = PARTS if side else MID
        for part, names in table.items():
            if core in names:
                key = f"{side}_{part}" if side else part; rank = names.index(core)
                if key not in got or rank < got[key][0]:
                    got[key] = (rank, b.name)
    m = {k: v[1] for k, v in got.items()}
    if "Hip" in m and "Head" in m:  # the back is whatever lies between hip and head, whatever it is called
        up, b = [], bones[m["Head"]].parent
        while b and b.name != m["Hip"]:
            up.append(b.name); b = b.parent
        up = up[::-1]
        if b and up:
            neck = [u for u in up if "neck" in u.lower()] or ([up[-1]] if len(up) > 2 else [])
            spine = [u for u in up if u not in neck]
            for k, v in zip(("NeckTwist01", "NeckTwist02"), neck): m[k] = v
            for k, v in zip({1: ("Spine02",), 2: ("Spine01", "Spine02")}.get(len(spine), ("Waist", "Spine01", "Spine02")), spine if len(spine) < 3 else [spine[0], spine[-2], spine[-1]]): m[k] = v
        else:
            rep["notes"].append("head is not joined to the hips by bones")
    return m


# ---- face shapes ----------------------------------------------------------------------------------------------
MOUTH = r"(^|[._])(jawopen|mouthopen|mouth_open|viseme_aa|fcl_mth_a|mth_a|vrc\.?v_aa|aa|a)$"
SOUNDS = r"(viseme_|fcl_mth_[aiueo]$|vrc\.?v_|(^|[._])(aa|ih|ou|ee|oh)$|mouthpucker|mouthfunnel)"
BLINK = r"(blink|fcl_eye_close(_[lr])?$|eyes?_?closed?$)"


def find(keys, rx):
    return [k for k in keys if re.search(rx, k, re.I)]


# ---- read the file --------------------------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene
ext = SRC.lower().rsplit(".", 1)[-1]
if ext in ("glb", "vrm"):  # a VRM is a GLB with another ending
    tmp = tempfile.mkdtemp(dir=OUT); f = tmp + "/m.glb"; shutil.copyfile(SRC, f); bpy.ops.import_scene.gltf(filepath=f, merge_vertices=True); shutil.rmtree(tmp)
elif ext == "gltf": bpy.ops.import_scene.gltf(filepath=SRC, merge_vertices=True)
elif ext == "fbx": bpy.ops.import_scene.fbx(filepath=SRC)
elif ext == "obj": bpy.ops.wm.obj_import(filepath=SRC)
else: raise SystemExit(f"Error: .{ext} files are not supported")
arms = [o for o in sc.objects if o.type == "ARMATURE"]
arm = max(arms, key=lambda a: sum(o.find_armature() == a for o in sc.objects if o.type == "MESH"), default=None)
shapes = {pb.custom_shape for a in arms for pb in a.pose.bones if pb.custom_shape}
meshes = [o for o in sc.objects if o.type == "MESH" and o not in shapes and len(o.data.polygons) and not o.hide_render]
if arm and any(o.find_armature() == arm for o in meshes):
    loose = [o for o in meshes if o.find_armature() != arm]
    held = [o for o in loose if o.parent_type == "BONE" and o.parent == arm]
    if held: rep["notes"].append(f"{len(held)} parts hang on bones without skin weights: joined to that bone")
    meshes = [o for o in meshes if o.find_armature() == arm or o in held]
else:
    held, arm = [], None
assert meshes, "no model in this file"
for a in arms:
    if a.animation_data: a.animation_data_clear()
    a.data.pose_position = "REST"
bpy.context.view_layer.update()
keys = sorted({k.name for o in meshes if o.data.shape_keys for k in o.data.shape_keys.key_blocks[1:]})
rep["triangles"] = sum(len(p.vertices) - 2 for o in meshes for p in o.data.polygons)
rep["meshes"], rep["materials"] = len(meshes), len({m for o in meshes for m in o.data.materials if m})
rep["face_shapes"] = {"count": len(keys), "mouth": find(keys, MOUTH)[:4], "sounds": len(find(keys, SOUNDS)), "blink": find(keys, BLINK)[:4]}
bones = recognise(arm.data.bones) if arm else {}
missing = [n for n in NEED if n not in bones]
rep["skeleton"] = {"bones": len(arm.data.bones) if arm else 0, "recognised": bool(arm) and not missing, "missing": missing if arm else []}
rep["bones"] = bones
names = {b.name for b in arm.data.bones} if arm else set()
rep["kind"] = ("no skeleton" if not arm else "VRM / VRoid" if any(n.startswith("J_Bip_") for n in names) else "Mixamo" if any(n.startswith("mixamorig") for n in names)
               else "Tripo" if {"L_Thigh", "Waist", "NeckTwist01"} <= names else "Mixamo-style names (Meshy, Ready Player Me)" if {"LeftUpLeg", "LeftForeArm"} <= names
               else "Unreal-style" if {"upperarm_l", "calf_l"} <= names else "custom")
if not any(n.image for m in {m for o in meshes for m in o.data.materials if m and m.node_tree} for n in m.node_tree.nodes if n.type == "TEX_IMAGE"):
    rep["notes"].append("no textures")
clear = []
for m in {m for o in meshes for m in o.data.materials if m and m.node_tree}:
    for b in (n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"):
        if not b.inputs["Alpha"].is_linked and b.inputs["Alpha"].default_value < .02:
            b.inputs["Alpha"].default_value = 1; m.diffuse_color[3] = 1; clear.append(m.name)
            if hasattr(m, "surface_render_method"): m.surface_render_method = "DITHERED"
if clear: rep["notes"].append(f"{len(clear)} of {rep['materials']} materials were fully transparent, so it was invisible: made solid")


def world():
    return np.concatenate([(lambda c, M: c @ M[:3, :3].T + M[:3, 3])(np.array([v.co for v in o.data.vertices]), np.array(o.matrix_world)) for o in meshes])


def snap(path, centre, scale, yaw):
    sc.render.engine = "BLENDER_WORKBENCH"; sh = sc.display.shading; sh.light = "FLAT"; sh.color_type = "TEXTURE"
    sc.render.resolution_x = sc.render.resolution_y = 640
    if not sc.camera:
        sc.camera = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(sc.camera); sc.camera.data.type = "ORTHO"
    a = math.radians(yaw); v = Vector((math.sin(a), -math.cos(a), 0)); far = scale * 20
    sc.camera.data.ortho_scale = scale; sc.camera.data.clip_end = far * 3; sc.camera.location = Vector(centre) + v * far
    sc.camera.rotation_euler = (-v).to_track_quat("-Z", "Y").to_euler(); sc.render.filepath = path; bpy.ops.render.render(write_still=True)


def done():
    json.dump(rep, open(OUT + "/intake.json", "w"), indent=1); print("INTAKE", json.dumps({k: v for k, v in rep.items() if k != "bones"})); sys.exit(0)


if not arm or missing:
    rep["problems"].append("no skeleton: it needs auto-rigging first" if not arm else f"skeleton not understood (missing {', '.join(missing[:6])}): it needs re-rigging")
    P = world(); lo, hi = P.min(0), P.max(0); rep["size"] = (hi - lo).round(3).tolist(); H = hi[2] - lo[2]
    if H < .8 * max(hi - lo): rep["notes"].append("not standing upright, or arms wider than it is tall")
    top = P[P[:, 2] > hi[2] - .16 * H]; c = [float(np.median(P[:, 0])), float(np.median(P[:, 1])), float(hi[2] - .1 * H)]
    for y in (0, 90, 180, 270): snap(f"{OUT}/yaw{y}.png", c, float(.3 * H), y)
    done()

# ---- standard form --------------------------------------------------------------------------------------------
hd = lambda k: arm.matrix_world @ arm.data.bones[bones[k]].head_local
up = (hd("Head") - hd("Hip")).normalized(); left = hd("L_Upperarm") - hd("R_Upperarm"); left = (left - up * left.dot(up)).normalized()
snapax = lambda v: Vector([round(c) if abs(c) > .97 else c for c in v]).normalized()
up, left = snapax(up), snapax(left); fwd = left.cross(up)
R = Matrix((left, -fwd, up)).to_4x4()  # its left -> +X, its front -> -Y
if up.z < .9 or fwd.y > -.9: rep["notes"].append("turned to stand upright and face forward")
for o in held:  # rigid parts: full weight on the bone they hang from
    b = o.parent_bone; M = o.matrix_world.copy(); o.parent = None; o.matrix_world = M
    o.vertex_groups.clear(); o.vertex_groups.new(name=b).add(range(len(o.data.vertices)), 1, "REPLACE")
P = world() @ np.array(R.to_3x3()).T; lo, hi = P.min(0), P.max(0); H = float(hi[2] - lo[2]); s = 1.0
if not .9 < H < 2.6:
    s = 1.7 / H; rep["notes"].append(f"was {H:.2f} m tall: made 1.70 m")
rep["height_m"] = round(H * s, 2)
mid = (Vector(R.to_3x3() @ hd("L_Thigh")) + Vector(R.to_3x3() @ hd("R_Thigh"))) / 2
T = Matrix.Scale(s, 4) @ Matrix.Translation((-mid.x, -mid.y, -float(lo[2]))) @ R
AM = T @ arm.matrix_world
for o in meshes:
    M = T @ o.matrix_world; o.parent = None
    if o.data.users > 1: o.data = o.data.copy()
    o.data.transform(M, shape_keys=True); o.matrix_world = Matrix()
    if M.determinant() < 0: o.data.flip_normals()
    for m in list(o.modifiers): o.modifiers.remove(m)
for b in list(arm.children): b.parent = None
arm.parent = None; arm.data.transform(AM); arm.matrix_world = Matrix()
for pb in arm.pose.bones:
    pb.custom_shape = None
    for c in list(pb.constraints): pb.constraints.remove(c)
taken = {b.name for b in arm.data.bones}
for std, own in bones.items():  # the standard name may already be used by another bone of theirs
    if std != own and std in taken and std not in bones.values(): arm.data.bones[std].name = std + "_own"
for std, own in bones.items(): arm.data.bones[own].name = "tmp__" + std
for std in bones: arm.data.bones["tmp__" + std].name = std
bpy.ops.object.select_all(action="DESELECT")
for o in meshes:
    for std, own in bones.items():
        g = o.vertex_groups.get(own)
        if g: g.name = "tmp__" + std
    for std in bones:
        g = o.vertex_groups.get("tmp__" + std)
        if g:
            x = o.vertex_groups.get(std)
            if x: x.name = std + "_own"
            g.name = std
    o.select_set(True)
main = max(meshes, key=lambda o: len(o.data.polygons)); bpy.context.view_layer.objects.active = main
if len(meshes) > 1: bpy.ops.object.join()
main.name = main.data.name = f"{ID}_LOD0"; main.parent = arm; main.modifiers.new("Armature", "ARMATURE").object = arm
for o in list(sc.objects):
    if o not in (main, arm): bpy.data.objects.remove(o)
if "L_ToeBase" not in bones:  # the clips roll the foot on the toe joint
    bpy.context.view_layer.objects.active = arm; bpy.ops.object.mode_set(mode="EDIT")
    for x in "LR":
        f = arm.data.edit_bones[f"{x}_Foot"]; t = arm.data.edit_bones.new(f"{x}_ToeBase"); t.head = Vector((f.head.x, f.head.y - .13 * rep["height_m"] * .6, .02)); t.tail = t.head + Vector((0, -.04, 0)); t.parent = f
    bpy.ops.object.mode_set(mode="OBJECT"); rep["notes"].append("no toe bones: added")
chain = lambda a, b: any(q == b for q in (lambda n: [n.name] + [p.name for p in n.parent_recursive])(arm.data.bones[a]))
for a, b in [(f"{x}_{p}", f"{x}_{q}") for x in "LR" for p, q in (("Foot", "Calf"), ("Calf", "Thigh"), ("Hand", "Forearm"), ("Forearm", "Upperarm"))]:
    if not chain(a, b): rep["problems"].append(f"{a} is not joined to {b} (a control rig, not a game skeleton)")
arm.data.pose_position = "POSE"
g = main.vertex_groups.get("Head"); head = [v.co for v in main.data.vertices if g and any(x.group == g.index and x.weight > .5 for x in v.groups)]
if not head: rep["problems"].append("no skin follows the head bone")
base, full = main.data, sum(len(p.vertices) - 2 for p in main.data.polygons); target = min(full, 80000)
for n, k in enumerate((1, .4, .16)):
    r = target * k / full
    if r < .999 and not base.shape_keys:
        main.data = base.copy(); d = main.modifiers.new("d", "DECIMATE"); d.ratio = r; bpy.context.view_layer.objects.active = main
        bpy.ops.object.modifier_move_to_index(modifier="d", index=0); bpy.ops.object.modifier_apply(modifier="d")
    elif n: rep["notes"].append("has face shapes: lighter versions not made") if n == 1 else None
    main.name = f"{ID}_LOD{n}"
    bpy.ops.object.select_all(action="DESELECT"); main.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
    bpy.ops.export_scene.gltf(filepath=f"{OUT}/std/{ID}_LOD{n}.glb", export_format="GLB", use_selection=True, export_yup=True, export_skins=True, export_animations=False, export_morph=True)
done()
