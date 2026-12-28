"""One-off clips (attacks, reactions, gestures) from motion files, for one game-ready character.

  blender -b --factory-startup --python motion_gen.py -- <character_LOD0.glb> <out_anims.glb> name=motion.npz [name=motion.npz ...]

Motion: NPZ files from mocap_moves.py (free CMU motion capture). NVIDIA Kimodo's SOMA NPZ output (30 or 77 joints,
30 fps) has the same layout and works too. Both give every joint's world rotation measured from a T-pose, so no retargeting add-on is needed: turn the
character's own rest limbs to that T-pose, then apply the rotation. Hip travel is scaled by leg length.
Feet labelled as down are held still with a two-bone reach. Clips are not looped: use mocap.py for gaits.
Prints CHECK lines (limb direction error against the source, foot slide, floor depth, largest turn per frame).
"""
import bpy, sys, os, json, math
import numpy as np
from mathutils import Matrix, Vector

args = sys.argv[sys.argv.index("--") + 1:]
src, out = args[:2]; clips = [x.split("=", 1) for x in args[2:]]
FPS, EASE = 30, 5  # EASE: frames to blend a foot in and out of its lock
SOMA30 = ("Hips Spine1 Spine2 Chest Neck1 Neck2 Head Jaw LeftEye RightEye LeftShoulder LeftArm LeftForeArm LeftHand LeftHandThumbEnd "
          "LeftHandMiddleEnd RightShoulder RightArm RightForeArm RightHand RightHandThumbEnd RightHandMiddleEnd LeftLeg LeftShin LeftFoot "
          "LeftToeBase RightLeg RightShin RightFoot RightToeBase").split()
_hand = lambda s: [f"{s}Hand"] + [f"{s}HandThumb{k}" for k in ("1", "2", "3", "End")] + [
    f"{s}Hand{f}{k}" for f in ("Index", "Middle", "Ring", "Pinky") for k in ("1", "2", "3", "4", "End")]
_leg = lambda s: [f"{s}{k}" for k in ("Leg", "Shin", "Foot", "ToeBase", "ToeEnd")]
SOMA77 = ("Hips Spine1 Spine2 Chest Neck1 Neck2 Head HeadEnd Jaw LeftEye RightEye LeftShoulder LeftArm LeftForeArm".split() + _hand("Left")
          + "RightShoulder RightArm RightForeArm".split() + _hand("Right") + _leg("Left") + _leg("Right"))
assert len(SOMA30) == 30 and len(SOMA77) == 77
MAP = {"Hip": "Hips", "Waist": "Spine1", "Spine01": "Spine2", "Spine02": "Chest", "NeckTwist01": "Neck1", "Head": "Head"}
for S, s in (("Left", "L"), ("Right", "R")):
    MAP.update({f"{s}_Clavicle": f"{S}Shoulder", f"{s}_Upperarm": f"{S}Arm", f"{s}_Forearm": f"{S}ForeArm", f"{s}_Hand": f"{S}Hand",
                f"{s}_Thigh": f"{S}Leg", f"{s}_Calf": f"{S}Shin", f"{s}_Foot": f"{S}Foot", f"{s}_ToeBase": f"{S}ToeBase"})
LIMB = {}  # bone: (its child, T-pose direction in Blender axes: +X is the character's left, -Y forward)
for s, x in (("L", 1), ("R", -1)):
    LIMB.update({f"{s}_Upperarm": (f"{s}_Forearm", (x, 0, 0)), f"{s}_Forearm": (f"{s}_Hand", (x, 0, 0)),
                 f"{s}_Thigh": (f"{s}_Calf", (0, 0, -1)), f"{s}_Calf": (f"{s}_Foot", (0, 0, -1))})
C = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)  # Kimodo Y up, +Z forward -> Blender Z up, -Y forward

bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.fps = FPS
bpy.ops.import_scene.gltf(filepath=src)
arm = next(o for o in sc.objects if o.type == "ARMATURE"); AW = np.array(arm.matrix_world)
meshes = [o for o in sc.objects if o.type == "MESH" and o.find_armature() == arm]
bones = list(arm.data.bones); names = [b.name for b in bones]; ix = {n: i for i, n in enumerate(names)}
par = [ix[b.parent.name] if b.parent else -1 for b in bones]
REST = np.array([AW @ np.array(b.matrix_local) for b in bones]); hd = REST[:, :3, 3]
REST_R = np.array([np.array(Matrix(m).to_quaternion().to_matrix()) for m in REST])
missing = [n for n in MAP if n not in ix]; assert not missing, f"bones not in the model: {missing}"


def rot(a, b):
    return np.array(Vector(a).rotation_difference(Vector(b)).to_matrix())


# rest pose turned to a T-pose, one rotation per bone; a hand follows its forearm, everything else keeps its rest rotation
T = {n: np.eye(3) for n in names}
for b, (c, d) in LIMB.items(): T[b] = rot(hd[ix[c]] - hd[ix[b]], d)
for s in "LR": T[f"{s}_Hand"] = T[f"{s}_Forearm"]

V, WI, WW = [], [], []
for o in meshes:
    gi = {g.index: ix[g.name] for g in o.vertex_groups if g.name in ix}
    for v in o.data.vertices:
        g = sorted(((x.weight, gi[x.group]) for x in v.groups if x.group in gi), reverse=True)[:4]; g += [(0, 0)] * (4 - len(g))
        t = sum(w for w, _ in g) or 1; V.append([*(o.matrix_world @ v.co), 1]); WI.append([i for _, i in g]); WW.append([w / t for w, _ in g])
V, WI, WW = map(np.array, (V, WI, WW)); RINV = np.linalg.inv(REST)
sole = {s: np.where(((WW * np.isin(WI, [ix[f"{s}_Foot"], ix[f"{s}_ToeBase"]])).sum(1) > 0.9) & (V[:, 2] < V[:, 2].min() + 0.03))[0] for s in "LR"}
skin = lambda W, idx: np.einsum("ij,ijk->ik", WW[idx], np.einsum("ijkl,il->ijk", (W @ RINV)[WI[idx]], V[idx])[:, :, :3])


def pose(G, hip):
    """World matrices of all bones from the mapped world rotations G {bone: 3x3} and the hip position."""
    W = np.zeros((len(names), 4, 4))
    for i, n in enumerate(names):
        p = par[i]; L = np.linalg.inv(REST[p]) @ REST[i] if p >= 0 else REST[i]
        W[i] = (W[p] if p >= 0 else np.eye(4)) @ L
        if n in G: W[i][:3, :3] = G[n]
        if n == "Hip": W[i][:3, 3] = hip
    return W


def reach(W, G, s, ankle):
    """Two-bone reach: move the ankle to a point, keep the knee's side, keep the foot's rotation."""
    t, k, f = (W[ix[f"{s}_{b}"]][:3, 3] for b in ("Thigh", "Calf", "Foot"))
    l1, l2 = np.linalg.norm(k - t), np.linalg.norm(f - k); d = ankle - t; n = min(np.linalg.norm(d), 0.999 * (l1 + l2)); u = d / np.linalg.norm(d)
    pole = (k - t) - u * np.dot(k - t, u); pole = pole + 0.05 * (np.array([0, -1, 0]) - u * -u[1]); pole /= np.linalg.norm(pole)
    x = (l1 * l1 - l2 * l2 + n * n) / (2 * n); knee = t + u * x + pole * math.sqrt(max(0, l1 * l1 - x * x)); end = t + u * n
    G[f"{s}_Thigh"] = rot(k - t, knee - t) @ G[f"{s}_Thigh"]; G[f"{s}_Calf"] = rot(f - k, end - knee) @ G[f"{s}_Calf"]
    return np.linalg.norm(ankle - end)


def clip(name, path):
    d = np.load(path, allow_pickle=False); R = np.asarray(d["global_rot_mats"], float); P = np.asarray(d["posed_joints"], float) @ C.T
    J = {n: i for i, n in enumerate(SOMA30 if R.shape[1] == 30 else SOMA77)}; assert R.shape[1] == len(J), R.shape
    R = np.einsum("ij,tnjk,lk->tnil", C, R, C); N = len(R); con = np.asarray(d["foot_contacts"]) > 0.5
    # contact labels: 4 = heel, toe per side; 6 = heel, toe, toe end per side
    h = con.shape[1] // 2; down = {"L": con[:, :h].any(1), "R": con[:, h:].any(1)}
    seg = lambda q, a, b: np.linalg.norm(q[a] - q[b])
    leg = sum(seg(hd, ix[a], ix[b]) for a, b in (("L_Thigh", "L_Calf"), ("L_Calf", "L_Foot"))) / sum(seg(P[0], J[a], J[b]) for a, b in (("LeftLeg", "LeftShin"), ("LeftShin", "LeftFoot")))
    GS = [{n: R[t, J[j]] @ T[n] @ REST_R[ix[n]] for n, j in MAP.items()} for t in range(N)]
    hips = P[:, J["Hips"]] * leg; hips[:, :2] -= hips[0, :2]
    WS = [pose(G, x) for G, x in zip(GS, hips)]
    # floor: the lowest sole of the frames that have a foot down, one height for the whole clip
    low = {s: np.array([skin(W, sole[s])[:, 2].min() for W in WS]) for s in "LR"}
    lows = [low[s][t] for s in "LR" for t in range(N) if down[s][t]]; drop = np.median(lows) if lows else 0.0
    hips[:, 2] -= drop; low = {s: v - drop for s, v in low.items()}
    at = lambda b: np.array([W[ix[b]][:3, 3] for W in WS]) - [0, 0, drop]
    ank, toe = {s: at(f"{s}_Foot") for s in "LR"}, {s: at(f"{s}_ToeBase") for s in "LR"}; fix = {}
    heel_on, toe_on = {"L": con[:, 0], "R": con[:, h]}, {"L": con[:, 1:h].any(1), "R": con[:, h + 1:].any(1)}; held = 0.0
    for s in "LR":
        f = np.zeros((N, 3)); known = np.zeros(N, bool); t = 0
        while t < N:
            if not down[s][t]: t += 1; continue
            e = t
            while e < N and down[s][e]: e += 1
            # hold the part that touches (heel, toes or both), so a foot can still pivot on its toes
            c = np.zeros((e - t, 2))
            for q in range(t + 1, e):
                a, b = (heel_on[s][q] and heel_on[s][q - 1]), (toe_on[s][q] and toe_on[s][q - 1]); a, b = (a, b) if a or b else (True, True)
                c[q - t] = c[q - t - 1] - (a * (ank[s][q] - ank[s][q - 1]) + b * (toe[s][q] - toe[s][q - 1]))[:2] / (int(a) + int(b))
            c -= c.mean(0); held = max(held, float(np.linalg.norm(c, axis=1).max()))
            f[t:e, :2] = c; f[t:e, 2] = -low[s][t:e]; known[t:e] = True; t = e
        g = f.copy(); K = np.where(known)[0]
        for t in np.where(~known)[0]:  # in the air: let go of the lock smoothly
            for k in ([K[K < t][-1]] if (K < t).any() else []) + ([K[K > t][0]] if (K > t).any() else []):
                x = max(0.0, 1 - abs(t - k) / (EASE + 1)); g[t] += f[k] * x * x * (3 - 2 * x)
            g[t, 2] = max(g[t, 2], -low[s][t])  # never below the floor
        fix[s] = g
    # hips come down where a leg cannot reach its foot
    L = {s: seg(hd, ix[f"{s}_Thigh"], ix[f"{s}_Calf"]) + seg(hd, ix[f"{s}_Calf"], ix[f"{s}_Foot"]) for s in "LR"}; dip = np.zeros(N)
    for t in range(N):
        for s in "LR":
            v = ank[s][t] + fix[s][t] - (WS[t][ix[f"{s}_Thigh"]][:3, 3] - [0, 0, drop]); r = 0.998 * L[s]; hz = min(np.hypot(*v[:2]), r)
            dip[t] = max(dip[t], -v[2] - math.sqrt(r * r - hz * hz))
    pad = np.pad(dip, 3, "edge"); w = np.maximum.reduce([pad[i:i + N] for i in range(7)]); k = np.array([1, 2, 3, 2, 1]) / 9
    hips[:, 2] -= np.maximum(np.convolve(np.pad(w, 2, "edge"), k, "valid"), dip)
    miss = 0.0
    for t in range(N):
        W = pose(GS[t], hips[t])
        for s in "LR": miss = max(miss, reach(W, GS[t], s, ank[s][t] + fix[s][t]))
        WS[t] = pose(GS[t], hips[t])
    # checks, on the result
    err = {}
    for b, (c, _) in LIMB.items():
        kid = next(j for n, j in MAP.items() if n == c)
        a = np.array([W[ix[c]][:3, 3] - W[ix[b]][:3, 3] for W in WS]); q = P[:, J[kid]] - P[:, J[MAP[b]]]
        err[b] = np.degrees(np.arccos(np.clip((a * q).sum(1) / np.linalg.norm(a, axis=1) / np.linalg.norm(q, axis=1), -1, 1))).max()
    arms = max(v for b, v in err.items() if "arm" in b); legs = max(v for b, v in err.items() if "arm" not in b)
    A = {s: (np.array([W[ix[f"{s}_Foot"]][:3, 3] for W in WS]), np.array([W[ix[f"{s}_ToeBase"]][:3, 3] for W in WS])) for s in "LR"}
    slide = [min(np.linalg.norm(q[t + 1, :2] - q[t, :2]) for q in A[s]) * 1000 for s in "LR" for t in range(N - 1) if down[s][t] and down[s][t + 1]]  # a pivot is not a slide
    floor = min(skin(W, sole[s])[:, 2].min() for W in WS for s in "LR")
    Q = np.array([W[:, :3, :3] / np.linalg.norm(W[:, :3, :3], axis=1, keepdims=True) for W in WS])
    turn = np.degrees(np.arccos(np.clip((np.einsum("tbij,tbij->tb", Q[1:], Q[:-1]) - 1) / 2, -1, 1))); tt, bb = np.unravel_index(turn.argmax(), turn.shape)
    print("CHECK", name, json.dumps({"seconds": round(N / FPS, 2), "arm_error_deg": round(float(arms), 1), "leg_error_deg": round(float(legs), 1), "slide_max_mm": round(max(slide, default=0), 1),
          "foot_moved_mm": round(held * 1000), "floor_min_mm": round(float(floor) * 1000, 1), "reach_miss_mm": round(miss * 1000, 1), "hip_dip_mm": round(float(dip.max()) * 1000), "max_turn_deg": round(float(turn.max()), 1), "at": f"{names[bb]} frame {tt}"}))
    act = bpy.data.actions.new(name); act.use_fake_user = True; arm.animation_data_create(); arm.animation_data.action = act; prev = {}
    for t, W in enumerate(WS):
        for n in ["Hip"] + [m for m in MAP if m != "Hip"]:
            i = ix[n]; p = par[i]; base = W[p] @ np.linalg.inv(REST[p]) @ REST[i] if p >= 0 else REST[i]
            loc, q, _ = Matrix(np.linalg.inv(base) @ W[i]).decompose(); pb = arm.pose.bones[n]; pb.rotation_mode = "QUATERNION"
            if n in prev and prev[n].dot(q) < 0: q.negate()
            prev[n] = q; pb.rotation_quaternion = q; pb.keyframe_insert("rotation_quaternion", frame=t)
            if n == "Hip": pb.location = loc; pb.keyframe_insert("location", frame=t)
    arm.animation_data.action = None
    return {"seconds": round((N - 1) / FPS, 4), "loop": False, "travel_m": [round(float(x), 3) for x in hips[-1, :2] - hips[0, :2]]}


info = {n: clip(n, p) for n, p in clips}
arm["greenwood_clips"] = json.dumps(info)
for pb in arm.pose.bones: pb.matrix_basis = Matrix()
for o in list(bpy.data.objects):
    if o != arm: bpy.data.objects.remove(o)
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_animations=True, export_animation_mode="ACTIONS", export_extras=True, export_yup=True)
print("DONE", json.dumps(info))
