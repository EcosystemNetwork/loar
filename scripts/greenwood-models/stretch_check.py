"""How far do edges stretch in test poses? Numbers only, a few seconds for each character.

  blender -b --factory-startup --python stretch_check.py -- <out.json> <LOD0.glb> [more.glb ...]

For each pose: p999 = stretch of the 99.9th percentile edge (aim: at most 3), worst_mm = the longest edge that is
over 2.5x its length and 0.4% of the height longer. Also counts vertices with no bone or more than 4.
"""
import bpy, json, math, sys
import numpy as np
from mathutils import Matrix, Vector

out, *files = sys.argv[sys.argv.index("--") + 1:]; rep = {}
for path in files:
    bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=path)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE"); bones = [b.name for b in arm.data.bones]
    o = max((o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm), key=lambda o: len(o.data.vertices))
    V = np.array([(o.matrix_world @ v.co)[:] for v in o.data.vertices]); E = np.array([e.vertices[:] for e in o.data.edges])
    col = {g.index: bones.index(g.name) for g in o.vertex_groups if g.name in bones}; W = np.zeros((len(V), len(bones)))
    for v in o.data.vertices:
        for g in v.groups:
            if g.group in col: W[v.index, col[g.group]] += g.weight
    count = (W > 1e-4).sum(1); W /= np.maximum(W.sum(1, keepdims=True), 1e-9)
    head = lambda n: arm.matrix_world @ arm.data.bones[n].head_local
    H = V[:, 2].max() - V[:, 2].min(); left = head("L_Thigh") - head("R_Thigh"); ax = int(abs(left.y) > abs(left.x))
    left = Vector([math.copysign(1, left[i]) if i == ax else 0 for i in range(3)]); fwd = left.cross(Vector((0, 0, 1)))
    if fwd.dot(head("L_ToeBase") - head("L_Foot")) < 0: fwd = -fwd
    down = Vector((0, 0, -1))
    sf = 1 if (Matrix.Rotation(.5, 3, left) @ down).dot(fwd) > 0 else -1; so = 1 if (Matrix.Rotation(.5, 3, fwd) @ down).dot(left) > 0 else -1
    F = lambda n, d: (n, left, sf * d); O = lambda s, n, d: (f"{s}_{n}", fwd, so * d * (1 if s == "L" else -1))
    # child first: every turn is about the joint's rest position and carries its children along
    POSES = {"leg_L": [F("L_Calf", -50), F("L_Thigh", 60)], "leg_R": [F("R_Calf", -50), F("R_Thigh", 60)],
             "stride_L": [F("L_Thigh", 35), F("R_Calf", -25), F("R_Thigh", -30)], "stride_R": [F("R_Thigh", 35), F("L_Calf", -25), F("L_Thigh", -30)],
             "crouch": [F(f"{s}_{b}", d) for s in "LR" for b, d in (("Calf", -95), ("Thigh", 80))],
             "straddle": [O(s, "Thigh", 25) for s in "LR"], "arms_up": [O(s, "Upperarm", 60) for s in "LR"], "arms_down": [O(s, "Upperarm", -35) for s in "LR"]}
    kids = {n: [n] + [c.name for c in arm.data.bones[n].children_recursive] for n in bones}
    V1 = np.c_[V, np.ones(len(V))]; l0 = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1); r = {}
    for k, moves in POSES.items():
        B = np.repeat(np.eye(4)[None], len(bones), 0)
        for n, axis, d in moves:
            p = head(n); M = np.array(Matrix.Translation(p) @ Matrix.Rotation(math.radians(d), 4, axis) @ Matrix.Translation(-p))
            for c in kids[n]: B[bones.index(c)] = M @ B[bones.index(c)]
        X = np.einsum("vb,bij,vj->vi", W, B[:, :3], V1, optimize=True); l = np.linalg.norm(X[E[:, 0]] - X[E[:, 1]], axis=1)
        big = (l > 2.5 * l0) & (l - l0 > 0.004 * H)
        r[k] = {"p999": round(float(np.quantile((l / np.maximum(l0, 1e-9))[l0 > 1e-4 * H], .999)), 2), "edges": int(big.sum()), "worst_mm": round(1000 * float(l[big].max())) if big.any() else 0}
    name = path.split("/")[-1][:-4]; rep[name] = {"no_bone": int((count == 0).sum()), "over_4": int((count > 4).sum()), "poses": r}
    print("STRETCH", name, rep[name]["no_bone"], rep[name]["over_4"], " ".join(f"{k}={v['p999']}x/{v['worst_mm']}mm" for k, v in r.items()), flush=True)
json.dump(rep, open(out, "w"), indent=1)
