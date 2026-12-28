"""Idle, walk and run clips for one game-ready character, keyed in code (no Tripo credits).

  blender -b --factory-startup --python animate.py -- <character_LOD0.glb> <out_anims.glb>

Everything is measured from the character's own skeleton and mesh (leg length, ankle height, how far
the arms must hang out to clear the belly and belt gear), so one script fits every tripo-biped-41
body, bare or dressed. The output holds the skeleton and the clips only: clips bind by bone name, so
one file serves all LODs. Clips are in place; "speed_mps" in the armature's extras is the ground
speed at which the feet do not slide. Cloth_* and Gear_* bones are not keyed: the game's springs
drive them. Input is a gameprep GLB: metres, feet on 0, facing -Y once in Blender.
"""
import bpy, sys, math, json, os
from mathutils import Vector, Matrix, Quaternion
src, out = sys.argv[sys.argv.index("--") + 1:][:2]
FPS = 30
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene; sc.render.fps = FPS
bpy.ops.import_scene.gltf(filepath=src)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
meshes = [o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm]
AW = arm.matrix_world.copy(); AI = AW.inverted()
bones = [b for b in arm.data.bones]  # parents come before children
REST = {b.name: AW @ b.matrix_local for b in bones}
PAR = {b.name: b.parent.name if b.parent else None for b in bones}
hd = {n: m.to_translation() for n, m in REST.items()}
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))
assert hd["L_Thigh"].x > hd["R_Thigh"].x and hd["L_ToeBase"].y < hd["L_Foot"].y, "expected a gameprep GLB facing -Y"
H = max((o.matrix_world @ v.co).z for o in meshes for v in o.data.vertices)
LEG = {s: ((hd[f"{s}_Calf"] - hd[f"{s}_Thigh"]).length, (hd[f"{s}_Foot"] - hd[f"{s}_Calf"]).length) for s in "LR"}
L = min(sum(v) for v in LEG.values())
rad = math.radians
rx = lambda d: Matrix.Rotation(rad(d), 3, "X")  # + leans forward (top of a bone towards -Y), - lifts the toes
ry = lambda d: Matrix.Rotation(rad(d), 3, "Y")
rz = lambda d: Matrix.Rotation(rad(d), 3, "Z")


def hang_angle(side):
    """Degrees out from vertical at which the arm hangs clear of the belly and belt gear."""
    s = 1 if side == "L" else -1
    sh, el, ha = (hd[f"{side}_{b}"] for b in ("Upperarm", "Forearm", "Hand"))
    reach = (el - sh).length + (ha - el).length
    ids = {}
    wide = 0.0
    for o in meshes:
        arms = {g.index for g in o.vertex_groups if any(k in g.name for k in ("Upperarm", "Forearm", "Hand", "Clavicle"))}
        for v in o.data.vertices:
            p = o.matrix_world @ v.co
            if sh.z - 1.1 * reach < p.z < sh.z - 0.5 * reach and p.x * s > 0 and abs(p.y - sh.y) < 0.09 * H:
                if sum(g.weight for g in v.groups if g.group in arms) < 0.05:
                    wide = max(wide, p.x * s)
    need = wide + 0.035 * H - sh.x * s
    return max(10.0, min(48.0, math.degrees(math.asin(max(0.0, min(0.75, need / reach))))))


HANG = {s: hang_angle(s) for s in "LR"}


class Pose:
    """World-space pose built root to tip. Rotations are world rotations about the bone's own head."""
    def __init__(self):
        self.rot = {}; self.aim = {}; self.move = Vector(); self.feet = {}; self.miss = 0.0

    def solve(self):
        W = {}
        for b in bones:
            n = b.name; p = PAR[n]
            m = W[p] @ REST[p].inverted() @ REST[n] if p else REST[n].copy()
            if n == "Hip":
                m = Matrix.Translation(self.move) @ m
            R = None
            if n in self.aim:  # point the bone at its child along a world direction
                child, d = self.aim[n]
                cur = m.to_3x3() @ (REST[n].to_3x3().inverted() @ (hd[child] - hd[n]))
                R = cur.rotation_difference(d).to_matrix()
            elif n[2:] in ("Thigh", "Calf") and n[0] in self.feet:
                s = n[0]; ankle, _, _ = self.feet[s]; h = m.to_translation(); l1, l2 = LEG[s]
                if n.endswith("Thigh"):
                    t = ankle - h; dist = t.length
                    self.miss = max(self.miss, dist - 0.9995 * (l1 + l2))
                    dist = min(dist, 0.9995 * (l1 + l2)); u = t.normalized()
                    a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist)
                    k = math.sqrt(max(0.0, l1 * l1 - a * a))
                    pole = Vector((0.12 if s == "L" else -0.12, -1, 0)); pole = (pole - u * pole.dot(u)).normalized()
                    want = u * a + pole * k; child = f"{s}_Calf"
                else:
                    want = ankle - h; child = f"{s}_Foot"
                cur = m.to_3x3() @ (REST[n].to_3x3().inverted() @ (hd[child] - hd[n]))
                R = cur.rotation_difference(want).to_matrix()
            elif n[2:] in ("Foot", "ToeBase") and n[0] in self.feet:
                _, foot, toe = self.feet[n[0]]
                R = (foot if n.endswith("Foot") else toe) @ REST[n].to_3x3() @ m.to_3x3().inverted()
            elif n in self.rot:
                R = self.rot[n]
            if R is not None:
                t = m.to_translation(); m = Matrix.Translation(t) @ R.to_4x4() @ Matrix.Translation(-t) @ m
            W[n] = m
        return W


def key(name, n, fn):
    act = bpy.data.actions.new(name); act.use_fake_user = True
    arm.animation_data_create(); arm.animation_data.action = act
    miss = 0.0; prev = {}
    for f in range(n + 1):  # the last frame repeats the first: a closed loop
        P = Pose(); fn(P, (f % n) / n); W = P.solve(); miss = max(miss, P.miss)
        for b in bones:
            nme = b.name
            if nme.startswith(("Cloth_", "Gear_")):
                continue
            p = PAR[nme]
            base = W[p] @ REST[p].inverted() @ REST[nme] if p else REST[nme]
            loc, q, _ = (base.inverted() @ W[nme]).decompose()
            if nme in prev and prev[nme].dot(q) < 0:
                q.negate()
            prev[nme] = q
            pb = arm.pose.bones[nme]; pb.rotation_mode = "QUATERNION"; pb.rotation_quaternion = q
            pb.keyframe_insert("rotation_quaternion", frame=f)
            if nme == "Hip":
                pb.location = loc; pb.keyframe_insert("location", frame=f)
    arm.animation_data.action = None
    assert miss < 0.004 * H, f"{name}: foot target {miss:.3f} m out of reach"
    return act


sin = lambda p, k=1, ph=0.0: math.sin(2 * math.pi * (k * p + ph))
smooth = lambda t: t * t * (3 - 2 * t)


def arm_dir(side, out, fwd):
    s = 1 if side == "L" else -1
    return Vector((s * math.sin(rad(out)), -math.sin(rad(fwd)) * math.cos(rad(out)), -math.cos(rad(fwd)) * math.cos(rad(out))))


def arms(P, side, swing, elbow, tuck=0.55):
    P.aim[f"{side}_Upperarm"] = (f"{side}_Forearm", arm_dir(side, HANG[side], swing))
    P.aim[f"{side}_Forearm"] = (f"{side}_Hand", arm_dir(side, HANG[side] * tuck, swing + elbow))


def idle(P, p):
    drop = 0.004 * H + 0.0015 * H * sin(p)
    P.move = Vector((0.010 * H * sin(p, 1, 0.25), 0, -drop))
    for s in "LR":
        P.feet[s] = (hd[f"{s}_Foot"], Matrix.Identity(3), Matrix.Identity(3))
    b = sin(p, 1)  # one breath
    P.rot["Spine01"] = rx(0.8 * b); P.rot["Spine02"] = rx(1.2 * b)
    P.rot["NeckTwist01"] = rx(-1.0 * b); P.rot["Head"] = rz(5 * sin(p, 1, 0.1)) @ rx(-1.0 * b)
    for s, k in (("L", 1), ("R", -1)):
        P.rot[f"{s}_Clavicle"] = ry(-k * 1.2 * b)
        arms(P, s, 2 + 1.2 * b, 14 + 1.5 * b, 0.8)


def gait(half, duty, lift, bob, drop, lean, swing, elbow, toe_up, heel_up, sway, twist):
    """half: half stride (m); duty: share of the cycle a foot is on the ground."""
    def foot(s, p):
        ank, ball = hd[f"{s}_Foot"], hd[f"{s}_ToeBase"]
        heel = Vector((ank.x, ank.y, 0.0)); ball = Vector((ball.x, ball.y, 0.0))
        mid = (hd["L_Thigh"].y + hd["R_Thigh"].y) / 2 - (ank.y + ball.y) / 2  # stride centred under the hips
        if p < duty:  # on the ground: moves back at constant speed, rolls heel to toe
            t = p / duty; y = -half + 2 * half * t; z = 0.0
            pitch = toe_up * (1 - smooth(min(1, t / 0.2))) - heel_up * smooth(max(0, (t - 0.6) / 0.4))
        else:
            t = (p - duty) / (1 - duty); v = 2 * half * (1 - duty) / duty  # leaves and lands at ground speed
            h00, h10 = 2 * t**3 - 3 * t * t + 1, t**3 - 2 * t * t + t
            h01, h11 = 3 * t * t - 2 * t**3, t**3 - t * t
            y = h00 * half + h10 * v - h01 * half + h11 * v
            z = lift * math.sin(math.pi * t) ** 1.5
            pitch = -heel_up + (toe_up + heel_up) * smooth(t)
        R = rx(-pitch)  # + pitch lifts the toes
        pivot = heel if pitch > 0 else ball
        off = Vector((0, y + mid, z))
        return pivot + R @ (ank - pivot) + off, R, (R if pitch > 0 else Matrix.Identity(3) if p < duty else rx(-pitch * 0.4))

    def fn(P, p):
        P.feet["L"], P.feet["R"] = foot("L", p), foot("R", (p + 0.5) % 1)
        mid = duty / 2  # middle of the left stance
        up = math.cos(4 * math.pi * (p - mid)) * bob
        P.move = Vector((sway * math.cos(2 * math.pi * (p - mid)), 0, -drop + up))
        c = math.cos(2 * math.pi * p)  # +1: left foot in front
        P.rot["Hip"] = rz(-twist * c) @ rx(lean * 0.4)
        P.rot["Spine01"] = rz(twist * 0.9 * c) @ rx(lean * 0.3)
        P.rot["Spine02"] = rz(twist * 0.9 * c) @ rx(lean * 0.3)
        P.rot["Head"] = rz(-twist * 0.8 * c) @ rx(-lean * 0.8)
        arms(P, "L", -swing * c, elbow + 6 * (1 - c)); arms(P, "R", swing * c, elbow + 6 * (1 + c))
    return fn


def fit_gait(**k):
    """Lower the hips just enough for both feet to stay within reach through the whole cycle."""
    d = 0.01 * H
    while d < 0.2 * H:
        fn = gait(drop=d, **k); worst = 0.0
        for i in range(60):
            P = Pose(); fn(P, i / 60); P.solve(); worst = max(worst, P.miss)
        if worst <= 0.0:
            return fn, d
        d += 0.004 * H
    raise SystemExit("no hip height reaches both feet")


walk, wd = fit_gait(half=0.34 * L, duty=0.60, lift=0.07 * L, bob=0.010 * H, lean=3, swing=20, elbow=16,
                    toe_up=14, heel_up=26, sway=0.012 * H, twist=5)
run, rd = fit_gait(half=0.36 * L, duty=0.36, lift=0.24 * L, bob=-0.018 * H, lean=19, swing=30, elbow=82,
                   toe_up=6, heel_up=34, sway=0.006 * H, twist=8)
N = {"idle": 4 * FPS, "walk": 32, "run": 21}
speed = {"idle": 0.0, "walk": 2 * 0.34 * L / (0.60 * N["walk"] / FPS), "run": 2 * 0.36 * L / (0.36 * N["run"] / FPS)}
for nme, fn in (("idle", idle), ("walk", walk), ("run", run)):
    key(nme, N[nme], fn)
info = {k: {"seconds": round(N[k] / FPS, 3), "loop": True, "speed_mps": round(speed[k], 3)} for k in N}
arm["greenwood_clips"] = json.dumps(info)
print("CLIPS", json.dumps({"height": round(H, 3), "leg": round(L, 3), "hang": {k: round(v) for k, v in HANG.items()},
                           "drop": [round(wd / H, 3), round(rd / H, 3)], **info}))
for pb in arm.pose.bones:
    pb.matrix_basis = Matrix()
for o in list(bpy.data.objects):
    if o != arm:
        bpy.data.objects.remove(o)
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_animations=True, export_animation_mode="ACTIONS",
                          export_extras=True, export_optimize_animation_size=True, export_yup=True)
