"""Numbers and pictures for a rigged character: does it hold together when it moves?

  blender -b --factory-startup --python pose_check.py -- <model.glb> <out_dir> [anims.glb]

Writes report.json and one JPEG per view. Exits 1 on a failed check. Checks:
  weights   no vertex without a bone, at most 4 bones each
  clips     loop closes; a foot on the ground moves at one speed (no slide) and stays on the floor
Edge stretch is reported for every pose, not failed: the trouser crotch always opens somewhat. Compare
it with an earlier report of the same character, and look at the pictures.
"""
import bpy, sys, math, json, os
from mathutils import Vector, Matrix
a = sys.argv[sys.argv.index("--") + 1:]
model, out, anims = a[0], a[1], (a[2] if len(a) > 2 else None)
os.makedirs(out, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.fps = 30
bpy.ops.import_scene.gltf(filepath=model)
arm = next(o for o in sc.objects if o.type == "ARMATURE")
meshes = [o for o in sc.objects if o.type == "MESH" and o.find_armature() == arm]
for o in meshes:
    if o.data.shape_keys and "Dressed" in o.data.shape_keys.key_blocks:
        o.data.shape_keys.key_blocks["Dressed"].value = 1
if arm.animation_data:
    arm.animation_data_clear()
info, acts = {}, {}
if anims:
    had = set(sc.objects); bpy.ops.import_scene.gltf(filepath=anims)
    new = [o for o in sc.objects if o not in had]
    rig = next(o for o in new if o.type == "ARMATURE"); info = json.loads(rig.get("greenwood_clips", "{}"))
    acts = {x.name: x for x in bpy.data.actions if x.name in info}
    for o in new:
        bpy.data.objects.remove(o)
FULL = [o for o in sc.objects if o.type == "MESH" and o not in meshes]
for o in FULL:
    o.hide_render = True
W = lambda n: arm.matrix_world @ arm.data.bones[n].head_local
P = lambda n: arm.matrix_world @ arm.pose.bones[n].head
turned = lambda n: math.degrees((arm.data.bones[n].matrix_local.to_quaternion().rotation_difference(arm.pose.bones[n].matrix.to_quaternion())).angle)
left = W("L_Thigh") - W("R_Thigh"); left.z = 0
# the thigh joints of some Tripo rigs sit up to 6 degrees twisted: use the axis the asset is aligned to
left = Vector((math.copysign(1, left.x), 0, 0)) if abs(left.x) > abs(left.y) else Vector((0, math.copysign(1, left.y), 0))
fwd = left.cross(Vector((0, 0, 1)))
if fwd.dot(W("L_ToeBase") - W("L_Foot")) < 0:
    fwd = -fwd
zs = [(o.matrix_world @ v.co).z for o in meshes for v in o.data.vertices]
Z0, H = min(zs), max(zs) - min(zs); hip = W("Hip")
rep = {"model": os.path.basename(model), "height_m": round(H, 3), "fail": [], "poses": {}, "clips": {}}
none = over = 0
for o in meshes:
    dn = {g.index for g in o.vertex_groups if g.name in arm.data.bones}
    for v in o.data.vertices:
        k = sum(1 for g in v.groups if g.weight > 1e-4 and g.group in dn); none += k == 0; over += k > 4
rep["unweighted"], rep["over_4_bones"] = none, over
if none: rep["fail"].append(f"{none} vertices follow no bone")
if over: rep["fail"].append(f"{over} vertices follow more than 4 bones")


def coords():
    dg = bpy.context.evaluated_depsgraph_get(); r = []
    for o in meshes:
        e = o.evaluated_get(dg).data; M = o.matrix_world
        r.append([M @ v.co for v in e.vertices])
    return r


EDGES = [[tuple(e.vertices) for e in o.data.edges] for o in meshes]
base = coords(); L0 = [[(c[i] - c[j]).length for i, j in E] for c, E in zip(base, EDGES)]


def stretch():
    n = 0; worst = (0, None); cs = coords()
    for c, E, l in zip(cs, EDGES, L0):
        for (i, j), l0 in zip(E, l):
            d = (c[i] - c[j]).length
            if d > 2.5 * l0 and d - l0 > 0.025 * H:
                n += 1
                if d > worst[0]: worst = (d, (c[i] + c[j]) / 2)
    return {"edges": n, "worst_mm": round(worst[0] * 1000), "at_height": round((worst[1].z - Z0) / H, 2) if worst[1] else None}, cs


def reset():
    for pb in arm.pose.bones: pb.matrix_basis = Matrix()
    bpy.context.view_layer.update()


def rot(n, axis, deg):
    pb = arm.pose.bones[n]; bpy.context.view_layer.update(); m = arm.matrix_world @ pb.matrix; p = m.to_translation()
    pb.matrix = arm.matrix_world.inverted() @ Matrix.Translation(p) @ Matrix.Rotation(math.radians(deg), 4, axis) @ Matrix.Translation(-p) @ m
    bpy.context.view_layer.update()


sg = 1 if (Matrix.Rotation(0.5, 3, left) @ Vector((0, 0, -1))).dot(fwd) > 0 else -1
so = 1 if (Matrix.Rotation(0.5, 3, fwd) @ Vector((0, 0, -1))).dot(left) > 0 else -1
F = lambda n, d: rot(n, left, sg * d)
O = lambda s, b, d: rot(f"{s}_{b}", fwd, so * d * (1 if s == "L" else -1))
POSES = {"bind": lambda: None,
         "leg_L": lambda: (F("L_Thigh", 60), F("L_Calf", -50)), "leg_R": lambda: (F("R_Thigh", 60), F("R_Calf", -50)),
         "stride_L": lambda: (F("L_Thigh", 35), F("R_Thigh", -30), F("R_Calf", -25)),
         "stride_R": lambda: (F("R_Thigh", 35), F("L_Thigh", -30), F("L_Calf", -25)),
         "crouch": lambda: [F(f"{s}_Thigh", 80) or F(f"{s}_Calf", -95) for s in "LR"],
         "straddle": lambda: [O(s, "Thigh", 25) for s in "LR"],
         "arms_up": lambda: [O(s, "Upperarm", 60) for s in "LR"], "arms_down": lambda: [O(s, "Upperarm", -35) for s in "LR"]}
sc.render.engine = "BLENDER_EEVEE"; sc.render.resolution_x = sc.render.resolution_y = 420; sc.render.image_settings.file_format = "JPEG"
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True; w.node_tree.nodes["Background"].inputs[0].default_value = (.55, .57, .6, 1)
for e, z in ((50, 30), (30, 210)):
    s = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN")); sc.collection.objects.link(s)
    s.data.energy = 3; s.rotation_euler = (math.radians(e), 0, math.radians(z))
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam); sc.camera = cam; cam.data.lens = 50


def shot(name, h, dist, side, el):
    s, e = math.radians(side), math.radians(el); d = (fwd * math.cos(s) + left * math.sin(s)) * math.cos(e) + Vector((0, 0, math.sin(e)))
    cam.location = Vector((hip.x, hip.y, Z0 + h * H)) + d * dist * H; cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    sc.render.filepath = os.path.join(out, name + ".jpg"); bpy.ops.render.render(write_still=True)


for n, f in POSES.items():
    reset(); f(); bpy.context.view_layer.update(); rep["poses"][n] = stretch()[0]
    if n.startswith("arms"): shot(n + "_front", .78, 1.1, 0, 5); shot(n + "_back", .78, 1.1, 180, 5)
    else: shot(n + "_front", .47, .6, 0, -20); shot(n + "_back", .47, .6, 180, -10)

for n, act in acts.items():
    reset(); arm.animation_data_create(); arm.animation_data.action = act
    if act.slots: arm.animation_data.action_slot = act.slots[0]
    N = round(info[n]["seconds"] * 30); v = info[n]["speed_mps"]; track = {"L": [], "R": []}; worst = {"worst_mm": 0}; low = 1e9; ends = []
    for f in range(N + 1):
        sc.frame_set(f)
        st, cs = stretch() if f % max(1, N // 12) == 0 else (None, coords())
        if st and st["worst_mm"] > worst["worst_mm"]: worst = {**st, "frame": f}
        low = min(low, min(p.z for c in cs for p in c) - Z0)
        if f in (0, N): ends.append(cs)
        for s in "LR": track[s].append((P(f"{s}_ToeBase"), turned(f"{s}_Foot")))
        if f in {round(N * k / 8) for k in range(8)}:
            k = round(f * 8 / N); shot(f"{n}_{k}_side", .5, 2.3, 90, 3); shot(f"{n}_{k}_34", .5, 2.3, 30, 8)
    gap = max((p - q).length for a, b in zip(*ends) for p, q in zip(a, b))
    slide, planted = 0.0, 0
    for s in "LR":  # frames where the foot bone lies as in bind pose: flat on the floor
        rest = W(f"{s}_ToeBase").z; t = track[s]; flat = [a < 1.0 and b.z < rest + 0.002 * H for b, a in t]
        for k in range(N):
            if flat[k] and flat[k + 1]:
                d = t[k + 1][0] - t[k][0]; planted += 1
                slide = max(slide, abs(d.dot(fwd) + v / 30), abs(d.dot(left)))
    r = rep["clips"][n] = {**info[n], "loop_gap_mm": round(gap * 1000, 2), "slide_mm_per_frame": round(slide * 1000, 2), "planted_frames": planted, "lowest_mm": round(low * 1000), "stretch": worst}
    if gap > 0.001: rep["fail"].append(f"{n}: loop does not close ({gap * 1000:.1f} mm)")
    if not planted: rep["fail"].append(f"{n}: no foot is ever flat on the ground")
    if slide > 0.002: rep["fail"].append(f"{n}: planted foot slides {slide * 1000:.1f} mm per frame")
    if low < -0.02 * H: rep["fail"].append(f"{n}: goes {-low * 1000:.0f} mm through the floor")
json.dump(rep, open(os.path.join(out, "report.json"), "w"), indent=1)
print("REPORT", json.dumps(rep))
sys.stdout.flush(); os._exit(1 if rep["fail"] else 0)
