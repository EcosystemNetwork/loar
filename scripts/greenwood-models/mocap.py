"""Idle, walk and run from real motion capture, for one game-ready character.

  blender -b --factory-startup --python mocap.py -- <character_LOD0.glb> <out_anims.glb> [clip,clip]

Motion: CMU Graphics Lab database (free for commercial use), BVH files in $MOCAP_DIR.
Transfer: the add-on Mwni/blender-animation-retargeting, folder in $RETARGET_DIR.
On top of the raw transfer this script cuts one clean cycle, turns the travel to -Y and takes it out
(the clip plays in place, "speed_mps" is in the armature's extras), rolls each foot on the floor without
sliding while it is down, and levels the head. The idle puts the captured sway on a relaxed standing pose.
Arms and equipment still pass through the body here: gear_bake.py is the next step. Check with contact_check.py.
"""
import bpy, sys, os, math, json, importlib.util
import numpy as np
from mathutils import Vector, Matrix, Quaternion
a = sys.argv[sys.argv.index("--") + 1:]
src, out = a[:2]; want = a[2].split(",") if len(a) > 2 else ["idle", "walk", "run"]
MOCAP, TOOL = os.environ["MOCAP_DIR"], os.environ["RETARGET_DIR"]
FPS = 30
DIG = -0.012  # how far (x height) a sole may point below the floor before the foot is levelled
STRIDE = {"walk": 0.88}  # booted characters cannot reach the actor's full step without sinking at the hips
# file, first and last second to search, shortest and longest cycle (s)
TAKES = {"idle": ("111_28", 0.5, 99, 4.0, 7.0), "walk": ("07_01", 0.2, 99, 0.85, 1.3), "run": ("09_01", 0.1, 99, 0.55, 0.9)}
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.preferences.filepaths.use_scripts_auto_execute = True  # the add-on works through Python drivers
sc = bpy.context.scene; sc.render.fps = FPS
spec = importlib.util.spec_from_file_location("retarget_addon", os.path.join(TOOL, "__init__.py"), submodule_search_locations=[TOOL])
addon = importlib.util.module_from_spec(spec); sys.modules["retarget_addon"] = addon; spec.loader.exec_module(addon); addon.register()
from retarget_addon import alignment, drivers

bpy.ops.import_scene.gltf(filepath=src)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
meshes = [o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm]
for o in list(bpy.data.objects):
    if o.type == "MESH" and o not in meshes: bpy.data.objects.remove(o)
AW = arm.matrix_world.copy()
bones = list(arm.data.bones); names = [b.name for b in bones]
PAR = {b.name: b.parent.name if b.parent else None for b in bones}
REST = {b.name: AW @ b.matrix_local for b in bones}; hd = {n: m.to_translation() for n, m in REST.items()}
H = max((o.matrix_world @ v.co).z for o in meshes for v in o.data.vertices)
LEG = {s: ((hd[f"{s}_Calf"] - hd[f"{s}_Thigh"]).length, (hd[f"{s}_Foot"] - hd[f"{s}_Calf"]).length) for s in "LR"}
MAP = {"Hips": "Hip", "LowerBack": "Waist", "Spine": "Spine01", "Spine1": "Spine02", "Neck1": "NeckTwist01", "Head": "Head"}
for S, s in (("Left", "L"), ("Right", "R")):
    MAP.update({f"{S}Shoulder": f"{s}_Clavicle", f"{S}Arm": f"{s}_Upperarm", f"{S}ForeArm": f"{s}_Forearm", f"{S}Hand": f"{s}_Hand",
                f"{S}UpLeg": f"{s}_Thigh", f"{S}Leg": f"{s}_Calf", f"{S}Foot": f"{s}_Foot", f"{S}ToeBase": f"{s}_ToeBase"})

# skinned samples: soles for floor contact, arms and everything else for clearance (numpy, 4 bones a vertex)
V, WI, WW = [], [], []
for o in meshes:
    gi = {g.index: names.index(g.name) for g in o.vertex_groups if g.name in names}
    for v in o.data.vertices:
        g = sorted(((x.weight, gi[x.group]) for x in v.groups if x.group in gi), reverse=True)[:4]; g += [(0, 0)] * (4 - len(g))
        t = sum(w for w, _ in g) or 1; V.append((o.matrix_world @ v.co)[:]); WI.append([i for _, i in g]); WW.append([w / t for w, _ in g])
V, WI, WW = np.array(V), np.array(WI), np.array(WW); V1 = np.c_[V, np.ones(len(V))]
RINV = np.array([np.array(REST[n].inverted()) for n in names])
share = lambda keys: (WW * np.isin(WI, [i for i, n in enumerate(names) if any(k in n for k in keys)])).sum(1)
SOLE = {s: np.where((share([f"{s}_Foot", f"{s}_ToeBase"]) > 0.9) & (V[:, 2] < V[:, 2].min() + 0.08 * H))[0] for s in "LR"}


def skin(W, idx):
    M = np.array([np.array(W[n]) for n in names]) @ RINV
    return np.einsum("ij,ijk->ik", WW[idx], np.einsum("ijkl,il->ijk", M[WI[idx]], V1[idx])[:, :, :3])


for o in meshes: bpy.data.objects.remove(o)  # evaluating the skin on every frame is slow


def capture(file):
    """Retarget one take. Returns world matrices of every bone per frame, at 30 fps."""
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.import_anim.bvh(filepath=os.path.join(MOCAP, file + ".bvh"), use_fps_scale=False, update_scene_fps=False, rotate_mode="NATIVE")
    rig = bpy.context.object; act = rig.animation_data.action
    n = int(act.frame_range[1])
    sb = rig.data.bones; sl = (sb["LeftUpLeg"].head_local - sb["LeftLeg"].head_local).length + (sb["LeftLeg"].head_local - sb["LeftFoot"].head_local).length
    rig.scale = [sum(LEG["L"]) / sl] * 3; bpy.context.view_layer.update()
    SW = rig.matrix_world
    bpy.context.view_layer.objects.active = arm; arm.select_set(True)
    for pb in arm.pose.bones: pb.matrix_basis = Matrix(); pb.rotation_mode = "XYZ"
    ctx = arm.retargeting_context; ctx.mappings.clear(); ctx.source, ctx.target = rig, arm
    for s, t in MAP.items():
        m = ctx.mappings.add(); m.source, m.target = s, t
    # alignment pose: target limbs along the source's rest limbs; feet and hands keep their own rest direction
    kids = {"Clavicle": None, "Upperarm": "Forearm", "Forearm": "Hand", "Thigh": "Calf", "Calf": "Foot"}
    inv = {t: s for s, t in MAP.items()}
    for s in "LR":
        for b, c in kids.items():
            if not c: continue
            pb = arm.pose.bones[f"{s}_{b}"]; ch = arm.pose.bones[f"{s}_{c}"]; bpy.context.view_layer.update()
            d = SW.to_3x3() @ (sb[inv[ch.name]].head_local - sb[inv[pb.name]].head_local)
            m = AW @ pb.matrix; h = m.to_translation(); q = (AW @ ch.head - h).rotation_difference(d)
            pb.matrix = AW.inverted() @ Matrix.Translation(h) @ q.to_matrix().to_4x4() @ Matrix.Translation(-h) @ m
        bpy.context.view_layer.update(); pb = arm.pose.bones[f"{s}_Foot"]; m = AW @ pb.matrix
        pb.matrix = AW.inverted() @ Matrix.Translation(m.to_translation()) @ REST[f"{s}_Foot"].to_3x3().to_4x4()
    bpy.context.view_layer.update()
    alignment.store_alignments(ctx); ctx.did_setup_empty_alignment = True
    drivers.update_drivers(ctx)
    frames = []
    for f in range(1, n + 1, 4):  # 120 -> 30 fps
        sc.frame_set(f); e = arm.evaluated_get(bpy.context.evaluated_depsgraph_get())
        frames.append({b.name: AW @ b.matrix for b in e.pose.bones})
    drivers.clear_drivers(ctx); ctx.mappings.clear(); ctx.source = None; bpy.data.objects.remove(rig)
    return frames


pos = lambda W, n: W[n].to_translation()
KEYS = ["Head", "L_Hand", "R_Hand", "L_Foot", "R_Foot", "L_Calf", "R_Calf", "L_Forearm", "R_Forearm", "Spine02"]
sm = lambda t: t * t * (3 - 2 * t)


def fk(L, move):
    W = {}
    for n in names:
        p = PAR[n]; W[n] = W[p] @ L[n] if p else L[n].copy()
        if n == "Hip": W[n] = Matrix.Translation(move) @ W[n]
    return W


def local(W):
    return {n: (W[PAR[n]].inverted() @ W[n]) if PAR[n] else W[n].copy() for n in names}


def turn(W, n, R):
    """Rotate bone n and everything below it about its head by world rotation R."""
    t = pos(W, n); M = Matrix.Translation(t) @ R.to_4x4() @ Matrix.Translation(-t); under = {n}
    for b in names:
        if PAR[b] in under: under.add(b)
    for b in under: W[b] = M @ W[b]


def leg_to(W, s, ankle, foot, toe, steady=False):
    """Two-bone reach that keeps the captured knee direction; foot and toe keep their given rotation."""
    h, k, f = (pos(W, f"{s}_{b}") for b in ("Thigh", "Calf", "Foot")); l1, l2 = LEG[s]
    t = ankle - h; d = min(t.length, 0.9995 * (l1 + l2)); miss = t.length - d; u = t.normalized()
    pole = (k - h) - u * (k - h).dot(u)
    # a nearly straight leg has no bend direction of its own: lean it towards "knees forward"
    ahead = Vector((0.15 * math.copysign(1, hd[f"{s}_Foot"].x), -1, 0)).normalized(); ahead -= u * ahead.dot(u)
    pole = ahead if steady else pole + ahead * 0.25 * l1
    pole = pole.normalized() if pole.length > 0.01 * l1 else (Vector((0, -1, 0)) - u * -u.y).normalized()
    x = (l1 * l1 - l2 * l2 + d * d) / (2 * d); knee = h + u * x + pole * math.sqrt(max(0, l1 * l1 - x * x))
    turn(W, f"{s}_Thigh", (k - h).rotation_difference(knee - h).to_matrix()); k = pos(W, f"{s}_Calf"); f = pos(W, f"{s}_Foot")
    turn(W, f"{s}_Calf", (f - k).rotation_difference(ankle - k).to_matrix())
    for b, q in ((f"{s}_Foot", foot), (f"{s}_ToeBase", toe)):
        turn(W, b, (q @ W[b].to_quaternion().inverted()).to_matrix())
    return miss


def mean_q(qs):
    m = sum(np.array(q if q.dot(qs[0]) >= 0 else -q) for q in qs)
    return Quaternion(m / np.linalg.norm(m))  # not Vector.normalized(): on 4D vectors it skips w


def relaxed():
    """Standing pose for the idle: the model's own stance, arms hanging, elbows a little bent."""
    W = {n: REST[n].copy() for n in names}
    for s in "LR":
        x = math.copysign(1, hd[f"{s}_Upperarm"].x)
        for b, c, d in (("Upperarm", "Forearm", (x * 0.20, 0.04, -1)), ("Forearm", "Hand", (x * 0.06, -0.26, -1))):
            turn(W, f"{s}_{b}", (pos(W, f"{s}_{c}") - pos(W, f"{s}_{b}")).rotation_difference(Vector(d)).to_matrix())
    return W


def clip(name):
    file, t0, t1, lo, hi = TAKES[name]; F = capture(file)
    lo, hi = round(lo * FPS), round(hi * FPS); i0, i1 = round(t0 * FPS), min(len(F) - 2, round(t1 * FPS))
    hi = min(hi, i1 - i0 - 1)
    # travel direction over the whole take, turned to -Y
    P = np.array([[(pos(W, k) - pos(W, "Hip"))[:] for k in KEYS] for W in F]) / H; vel = np.gradient(P, axis=0) * 4
    hip = np.array([pos(W, "Hip")[:] for W in F])
    gait = name != "idle"
    feet = np.array([[pos(W, "L_ToeBase")[:], pos(W, "R_ToeBase")[:], pos(W, "L_Foot")[:], pos(W, "R_Foot")[:]] for W in F]) / H
    best = None
    for i in range(i0, i1 - lo):
        for j in range(i + lo, min(i + hi, i1) + 1):
            c = np.abs(P[i] - P[j]).mean() + np.abs(vel[i] - vel[j]).mean() + (0.5 * abs(hip[i, 2] - hip[j, 2]) / H)
            if not gait: c += 3 * np.ptp(feet[i:j + 1], axis=0).max()  # an idle in which the feet stay where they are
            if best is None or c < best[0]: best = (c, i, j)
    cost, i, j = best; N = j - i
    tr = Vector(hip[j] - hip[i]) if gait else Vector(); tr.z = 0
    if gait: yaw = math.atan2(-1, 0) - math.atan2(tr.y, tr.x)
    else:  # an idle faces forward: use the hip line
        l = pos(F[i], "L_Thigh") - pos(F[i], "R_Thigh"); yaw = -math.atan2(l.y, l.x)
    Z = Matrix.Rotation(yaw, 4, "Z"); speed = tr.length / (N / FPS)
    G = [{n: Z @ m for n, m in F[k].items()} for k in range(i, j + 1)]
    # close the loop: spread the leftover difference evenly over the cycle
    L = [local(W) for W in G]; h = [pos(W, "Hip") for W in G];
    step = h[-1] - h[0]; moved = []
    for k in range(N):
        t = k / N; Lk = {}
        for n in names:
            q0, q1 = L[0][n].to_quaternion(), L[N][n].to_quaternion()
            fix = Quaternion().slerp(q1.inverted() @ q0 if (q1.inverted() @ q0).w >= 0 else -(q1.inverted() @ q0), t)
            q = L[k][n].to_quaternion() @ fix
            Lk[n] = Matrix.Translation(L[0][n].to_translation() if n != "Hip" else L[k][n].to_translation()) @ q.to_matrix().to_4x4()
        moved.append((Lk, -step * t))
    C = []; calm = [{} for _ in moved]
    for Lk, d in moved:
        W = fk(Lk, Vector()); p = pos(W, "Hip"); q = h[len(C)] + d
        for n in names: W[n] = Matrix.Translation(q - p) @ W[n]
        C.append(W)
    if not gait:  # take the marker noise out (a hand jumped 5 degrees in one frame)
        for n in names:
            q = np.array([x[n].to_quaternion() for x, _ in moved]); q *= np.where(np.sum(q * q[:1], 1, keepdims=True) < 0, -1, 1)
            for _ in range(16): q = (np.roll(q, 1, 0) + 2 * q + np.roll(q, -1, 0)) / 4
            for k, W in enumerate(q / np.linalg.norm(q, axis=1, keepdims=True)): calm[k][n] = Matrix.Translation(moved[k][0][n].to_translation()) @ Quaternion(W).to_matrix().to_4x4()
        t = np.array([pos(W, "Hip")[:] for W in C])
        for _ in range(16): t = (np.roll(t, 1, 0) + 2 * t + np.roll(t, -1, 0)) / 4
        for k in range(N):
            W = fk(calm[k], Vector()); d = Vector(t[k]) - pos(W, "Hip"); C[k] = {n: Matrix.Translation(d) @ m for n, m in W.items()}
    if not gait:  # keep the captured sway and breathing, but around a relaxed stance instead of the actor's posture
        B = local(relaxed()); Lc = [local(W) for W in C]; mq = {n: mean_q([x[n].to_quaternion() for x in Lc]) for n in names}
        ch = sum((pos(W, "Hip") for W in C), Vector()) / N; D = []
        for x, W0 in zip(Lc, C):
            x = {n: Matrix.Translation(B[n].to_translation()) @ (B[n].to_quaternion() @ mq[n].inverted() @ x[n].to_quaternion()).to_matrix().to_4x4() for n in names}
            W = fk(x, Vector()); q = hd["Hip"] + pos(W0, "Hip") - ch - Vector((0, 0, 0.008 * H)) - pos(W, "Hip")
            D.append({n: Matrix.Translation(q) @ m for n, m in W.items()})
        C = D
    # the source head bone rests at another angle: level the head, on average, half in the neck and half in the head
    nod = Matrix.Rotation(math.radians({"run": 9, "walk": 3}.get(name, 0)), 3, "X").to_quaternion()  # a runner looks a little down; it also keeps the hair off the shield
    fix = nod @ REST["Head"].to_quaternion() @ mean_q([W["Head"].to_quaternion() for W in C]).inverted()
    for W in C:
        turn(W, "NeckTwist01", Quaternion().slerp(fix, 0.5).to_matrix()); turn(W, "Head", Quaternion().slerp(fix, 0.5).to_matrix())
    cen = sum((pos(W, "Hip") for W in C), Vector()) / N; sh = Vector((hd["Hip"].x - cen.x, hd["Hip"].y - cen.y, 0))
    for W in C:
        for n in names: W[n] = Matrix.Translation(sh) @ W[n]
    # floor: the soles set the height, then each foot is held still (relative to the ground) while it is down
    raw = Vector((0, speed / FPS, 0)); speed *= STRIDE.get(name, 1); back = Vector((0, speed / FPS, 0))
    low = {s: np.array([skin(W, SOLE[s])[:, 2].min() for W in C]) for s in "LR"}
    drop = np.percentile(np.minimum(low["L"], low["R"]), 25) if gait else -min(-V[SOLE[s], 2].min() for s in "LR")
    for W in C:
        for n in names: W[n] = Matrix.Translation((0, 0, -drop)) @ W[n]
    if gait:  # long boot toes dig in at push-off: level the foot just enough there, instead of jerking the leg up
        for s in "LR":
            ease = np.zeros(N); both = [f"{s}_Foot", f"{s}_ToeBase"]
            def level(W, b):
                Q = dict(W)
                for n in both: turn(Q, n, (W[n].to_quaternion().slerp(REST[n].to_quaternion(), b) @ Q[n].to_quaternion().inverted()).to_matrix())
                return Q
            for k, W in enumerate(C):
                while ease[k] < 0.8 and skin(level(W, ease[k]), SOLE[s])[:, 2].min() < DIG * H: ease[k] += 0.05
            ease = np.maximum(np.maximum(ease, np.roll(ease, 1)), np.roll(ease, -1))
            for _ in range(3): ease = (np.roll(ease, 1) + 2 * ease + np.roll(ease, -1)) / 4
            C = [level(W, e) for W, e in zip(C, ease)]
            low[s] = np.array([skin(W, SOLE[s])[:, 2].min() for W in C]) + drop
    ball = {s: [pos(W, f"{s}_ToeBase") for W in C] for s in "LR"}; info = {}
    target, on = {}, {}
    for s in "LR":
        z = low[s] - drop; sp = np.array([((ball[s][(k + 1) % N] - ball[s][k - 1]) / 2 - raw).length for k in range(N)])
        own = np.percentile(z, 25)  # boots differ in height, so each foot has its own floor level
        down = (z < max(own, 0) + 0.016 * H) & (sp < (0.30 * raw.y + 0.004 * H)) if gait else np.ones(N, bool)
        if gait:  # fill one-frame gaps, drop one-frame touches
            down = np.array([down[k] or (down[k - 1] and down[(k + 1) % N]) for k in range(N)])
            down = np.array([down[k] and (down[k - 1] or down[(k + 1) % N]) for k in range(N)])
        on[s] = down; info[s] = int(down.sum()); corr = [Vector()] * N
        if down.all():
            m = sum(ball[s], Vector()) / N; corr = [m - b for b in ball[s]]
        elif down.any():
            st = next(k for k in range(N) if down[k] and not down[k - 1]); order = [(st + k) % N for k in range(N)]
            runs, cur = [], []
            for k in order:
                if down[k]: cur.append(k)
                elif cur: runs.append(cur); cur = []
            if cur: runs.append(cur)
            known = {}
            sk = {k: skin(C[k], SOLE[s]) for k in range(N) if down[k]}
            for r in runs:  # roll on whatever touches the floor (heel, sole, toes): those points move with the ground
                c = [np.zeros(2)]
                for k, k1 in zip(r, r[1:]):
                    touch = np.maximum(sk[k][:, 2] - sk[k][:, 2].min(), sk[k1][:, 2] - sk[k1][:, 2].min()); touch = touch <= touch.min() + 0.003 * H
                    c.append(c[-1] + np.array(back[:2]) - np.median((sk[k1] - sk[k])[touch, :2], 0))
                m = np.mean(c, 0)
                for k, v in zip(r, c): known[k] = Vector((*(v - m), -z[k]))
            for q, k in enumerate(order):  # in the air: ease from the last correction to the next
                if k in known: corr[k] = known[k]; continue
                b = 1
                while order[(q - b) % N] not in known: b += 1
                f = 1
                while order[(q + f) % N] not in known: f += 1
                corr[k] = known[order[(q - b) % N]].lerp(known[order[(q + f) % N]], sm(b / (b + f)))
        lift = np.array([corr[k].z if down[k] else max(corr[k].z, 0.006 * H - z[k]) for k in range(N)])  # clear of the floor in the air
        target[s] = [Vector((corr[k].x, corr[k].y, lift[k])) for k in range(N)]
    # an idle keeps both feet exactly where the model stands (its boots reach below the floor, so stand it on them)
    sink = {s: -V[SOLE[s], 2].min() for s in "LR"}
    ankle = lambda W, s, k: pos(W, f"{s}_Foot") + target[s][k] if gait else hd[f"{s}_Foot"] + Vector((0, 0, sink[s]))
    # lower the hips where a leg cannot reach
    # and, in a walk, raise them until the leg that carries the weight is about as straight as a walker's (the capture reads bent)
    need, want_h = np.full(N, -1.0), np.full(N, -1.0)
    for k, W in enumerate(C):
        for s in "LR":
            t = ankle(W, s, k) - pos(W, f"{s}_Thigh"); hz = math.hypot(t.x, t.y); r = 0.997 * sum(LEG[s])
            need[k] = max(need[k], -t.z - math.sqrt(max(0.0, r * r - hz * hz)))
            if name != "run":
                kn = (pos(W, f"{s}_Calf") - pos(W, f"{s}_Thigh")).angle(pos(W, f"{s}_Foot") - pos(W, f"{s}_Calf"))
                kn = math.radians(9) if not gait else max(math.radians(6), 0.5 * kn) if on[s][k] else math.radians(6); l1, l2 = LEG[s]
                r = min(r, math.sqrt(l1 * l1 + l2 * l2 + 2 * l1 * l2 * math.cos(kn)))
                want_h[k] = max(want_h[k], -t.z - math.sqrt(max(0.0, r * r - hz * hz)))
    base = want_h if name != "run" else np.maximum(need, 0)
    dip = np.array([max(base[(k + q) % N] for q in range(-1, 2)) for k in range(N)])
    for _ in range(4): dip = (np.roll(dip, 1) + 2 * dip + np.roll(dip, -1)) / 4
    dip = np.maximum(dip, need)
    miss = 0.0
    for k, W in enumerate(C):
        ft = {s: (ankle(W, s, k), *((W if gait else REST)[f"{s}_{b}"].to_quaternion() for b in ("Foot", "ToeBase"))) for s in "LR"}
        for n in names: W[n] = Matrix.Translation((0, 0, -dip[k])) @ W[n]
        for s in "LR": miss = max(miss, leg_to(W, s, *ft[s], steady=not gait))
    print("CLIP", name, json.dumps({"take": file, "from_s": round(i / FPS, 2), "seconds": round(N / FPS, 2), "speed": round(speed, 2), "loop_cost": round(float(cost), 4),
          "down": info, "hip_dip_mm": [round(float(dip.min()) * 1000), round(float(dip.max()) * 1000)], "miss_mm": round(miss * 1000, 1)}))
    # keys
    act = bpy.data.actions.new(name); act.use_fake_user = True; arm.animation_data_create(); arm.animation_data.action = act; prev = {}
    for k in range(N + 1):
        W = dict(C[k % N]); W["Root"] = REST["Root"]  # the root stays put: hips carry all movement
        for n in names:
            if n.startswith(("Cloth_", "Gear_")): continue
            p = PAR[n]; b = W[p] @ REST[p].inverted() @ REST[n] if p else REST[n]; loc, q, _ = (b.inverted() @ W[n]).decompose()
            if n == "Root": loc, q = Vector(), Quaternion()
            if n in prev and prev[n].dot(q) < 0: q.negate()
            prev[n] = q; pb = arm.pose.bones[n]; pb.rotation_mode = "QUATERNION"; pb.rotation_quaternion = q; pb.keyframe_insert("rotation_quaternion", frame=k)
            if n == "Hip": pb.location = loc; pb.keyframe_insert("location", frame=k)
    arm.animation_data.action = None
    return {"seconds": round(N / FPS, 4), "loop": True, "speed_mps": round(speed, 3), "source": f"CMU {file}"}


info = {n: clip(n) for n in want}
arm["greenwood_clips"] = json.dumps(info)
for pb in arm.pose.bones: pb.matrix_basis = Matrix(); pb.rotation_mode = "QUATERNION"
for act in list(bpy.data.actions):
    if act.name not in info: bpy.data.actions.remove(act)
for o in list(bpy.data.objects):
    if o != arm: bpy.data.objects.remove(o)
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_animations=True, export_animation_mode="ACTIONS", export_extras=True, export_yup=True)
# the add-on's settings end up in the exported extras: take them out of the file
d = open(out, "rb").read(); n = int.from_bytes(d[12:16], "little"); j = json.loads(d[20:20 + n])
for x in j["nodes"]: x.get("extras", {}).pop("retargeting_context", None)
t = json.dumps(j, separators=(",", ":")).encode(); t += b" " * (-len(t) % 4); rest = d[20 + n:]
open(out, "wb").write(d[:8] + (20 + len(t) + len(rest)).to_bytes(4, "little") + len(t).to_bytes(4, "little") + b"JSON" + t + rest)
print("DONE", json.dumps(info))
