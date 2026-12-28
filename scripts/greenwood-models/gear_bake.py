"""Second step after mocap.py: make the equipment swing, and keep equipment and arms out of the body.

  WIGGLE_DIR=<blender-wiggle-2> blender -b --factory-startup --python gear_bake.py -- <model_LOD0.glb> <clips.glb> <out.glb>

1. Swing: the add-on shteeve3d/blender-wiggle-2 simulates the dagger and hip quiver (Gear_* bones) and the lower edge of
   the chest armour (Cloth_* bones) for a few rounds of each loop; the last round is kept.
2. Colliders: on every frame the skinned surface is turned into a radius map around the spine (how far out is the body at
   this height and direction). Every point of the dagger, quiver and armour that is inside that radius, more than it is in
   the bind pose, is pushed out. Then forearms and hands are kept outside body, armour and equipment in the same way.
   (wiggle-2 has colliders too, but only for one point per bone, which cannot stop a whole dagger or plate.)
Everything ends up as ordinary bone keys, so it plays in any engine without a script. Check with gear_check.py."""
import bpy, sys, os, json, math, importlib.util, numpy as np
from mathutils import Vector, Matrix, Quaternion
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gear_check import pieces, Skin
src, clips, out = sys.argv[sys.argv.index("--") + 1:][:3]
bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.fps = 30
spec = importlib.util.spec_from_file_location("wiggle_2", os.path.join(os.environ["WIGGLE_DIR"], "wiggle_2.py")); wig = importlib.util.module_from_spec(spec); sys.modules["wiggle_2"] = wig; spec.loader.exec_module(wig); wig.register()
wig.update_prop = lambda *a: None  # its panel callback needs a bone selected in the interface; swing() does that work itself
bpy.ops.import_scene.gltf(filepath=src); arm = next(o for o in sc.objects if o.type == "ARMATURE")
ms = [o for o in sc.objects if o.type == "MESH" and o.find_armature() == arm]
names, V, I, WT, T, G = pieces(ms, arm); H = V[:, 2].max(); ix = {n: i for i, n in enumerate(names)}
for o in list(sc.objects):
    if o.type == "MESH": bpy.data.objects.remove(o)
had = set(sc.objects); bpy.ops.import_scene.gltf(filepath=clips); new = [o for o in sc.objects if o not in had]
info = json.loads(next(o for o in new if o.type == "ARMATURE")["greenwood_clips"]); acts = {x.name: x for x in bpy.data.actions if x.name in info}
for o in new: bpy.data.objects.remove(o)
skin = Skin(arm, names, V, I, WT); AW = np.array(arm.matrix_world); REST = np.array([AW @ np.array(b.matrix_local) for b in arm.data.bones])
PAR = [ix[b.parent.name] if b.parent else -1 for b in arm.data.bones]
UNDER = {i: [j for j in range(len(names)) if j == i or any(p == i for p in iter(lambda c=[j]: c.__setitem__(0, PAR[c[0]]) or c[0], -1))] for i in range(len(names))}
GEAR = [n for n in names if n.startswith("Gear_")]; CLOTH = sorted({n[:-2] for n in names if n.startswith("Cloth_")})
own = np.empty(len(V), object)
for k, x in G.items(): own[x] = k
share = lambda keys: (WT * np.isin(I, [i for i, n in enumerate(names) if any(k in n for k in keys)])).sum(1)
armw = share(["Upperarm", "Forearm", "Hand"]); soft = share(["Cloth_"])


def part(idx):
    s = Skin.__new__(Skin); s.inv = skin.inv; s.V = skin.V[idx]; s.I = I[idx]; s.W = WT[idx]; return s


def cover(sel):
    """Points that cover the triangles of a selection densely: corners, edge middles, centre."""
    t = T[sel[T].all(1)]; return t


def surface(M, t, sk, where):
    P = sk(M)[where[t]]; a, b, c = P[:, 0], P[:, 1], P[:, 2]; return np.concatenate([a, b, c, (a + b) / 2, (b + c) / 2, (a + c) / 2, (a + b + c) / 3])


NA, DZ = 72, 0.012 * H
PLATE, SHIFT, LOOSE = math.radians(float(os.environ.get("PLATE", 35))), float(os.environ.get("SHIFT", 0.04)), 0.35  # chest armour: most it may tip (degrees) and move out (x height); how much a column may differ from the next


class Field:
    """Radius of a surface around the spine, by height and direction."""
    def __init__(s, M, pts):
        s.h, s.t = M[ix["Hip"]][:3, 3], M[ix["NeckTwist01"]][:3, 3]; s.nz = int(1.25 * H / DZ); s.R = np.zeros((s.nz, NA)); r, a, z, _ = s.polar(pts)
        np.maximum.at(s.R, (np.clip(z.astype(int), 0, s.nz - 1), a.astype(int) % NA), r)
        for _ in range(2):  # empty cells take their neighbours' value
            e = s.R == 0; n = np.maximum.reduce([np.roll(s.R, d, x) for d in (1, -1) for x in (0, 1)]); s.R[e] = n[e]
    def polar(s, p):
        f = np.clip((p[:, 2] - s.h[2]) / (s.t[2] - s.h[2]), 0, 1)[:, None]; c = s.h[:2] + (s.t[:2] - s.h[:2]) * f; d = p[:, :2] - c; r = np.linalg.norm(d, axis=1)
        return r, (np.arctan2(d[:, 1], d[:, 0]) / (2 * math.pi) % 1) * NA, np.clip(p[:, 2] / DZ, 0, s.nz - 1), d / np.maximum(r, 1e-6)[:, None]
    def inside(s, p):
        """How far each point is inside (m, negative = free space), and the way out."""
        r, a, z, d = s.polar(p); z0 = np.clip(z.astype(int), 0, s.nz - 1); a = a - 0.5; a0 = np.floor(a).astype(int); f = a - a0
        return s.R[z0, a0 % NA] * (1 - f) + s.R[z0, (a0 + 1) % NA] * f - r, np.c_[d, np.zeros(len(d))]


def rot(axis, ang):
    return np.array(Matrix.Rotation(ang, 3, Vector(axis)))


def turn(M, b, R, move=None):
    t = M[b][:3, 3].copy(); u = UNDER[b]; M[u, :3, 3] = (M[u, :3, 3] - t) @ R.T + t + (0 if move is None else move); M[u, :3, :3] = R @ M[u, :3, :3]


def hold(x, w=2):
    """Smooth over the loop without ever going below the values."""
    x = np.max([np.roll(x, q, 0) for q in range(-w, w + 1)], 0)
    for _ in range(w): x = (np.roll(x, 1, 0) + 2 * x + np.roll(x, -1, 0)) / 4
    return x


def ease(x, n):
    for _ in range(n): x = (np.roll(x, 1, 0) + 2 * x + np.roll(x, -1, 0)) / 4
    return x


bodysel = (own == "body") & (armw < 0.02); BT = cover(bodysel)
def index(t):
    u = np.unique(t); w = np.zeros(len(V), int); w[u] = np.arange(len(u)); return part(u), w
BS, BW = index(BT); base = Field(REST, surface(REST, BT, BS, BW)); GT = cover(bodysel | (own == "chest")); GS, GW = index(GT); gbase = Field(REST, surface(REST, GT, GS, GW))
hard = armw < 0.02; hard &= (own != "arms") & (own != "back") & (own != "head"); AT = cover(hard); AS, AWh = index(AT)
# the shield and back gear sit on Spine02 and only have to be passed in front: a map of how far forward they reach
BK = np.zeros((0, 3)); BC = 0.015 * H
if "back" in G:
    t = T[(own == "back")[T].all(1)]; a, b, c = V[t[:, 0]], V[t[:, 1]], V[t[:, 2]]; BK = np.concatenate([a, b, c, (a + b) / 2, (b + c) / 2, (a + c) / 2, (a + b + c) / 3])
    BM = np.full((200, 200), 9.0); np.minimum.at(BM, ((BK[:, 0] / BC + 100).astype(int), (BK[:, 2] / BC).astype(int)), BK[:, 1])


def behind(M, p):
    """How far points are behind the front of the back gear, and the way forward."""
    if not len(BK): return np.zeros(len(p)), np.zeros((len(p), 3))
    A = REST[ix["Spine02"]] @ np.linalg.inv(M[ix["Spine02"]]); q = p @ A[:3, :3].T + A[:3, 3]
    d = q[:, 1] - BM[np.clip((q[:, 0] / BC + 100).astype(int), 0, 199), np.clip((q[:, 2] / BC).astype(int), 0, 199)]
    return np.where(d > 0.15 * H, 0, d), np.tile(A[:3, :3].T @ np.array([0, -1.0, 0]), (len(p), 1))


rng = np.random.default_rng(1); some = lambda x, n: x if len(x) <= n else np.sort(rng.choice(x, n, replace=False))
GP = {}
for g in GEAR:
    idx = some(np.where(share([g]) > 0.5)[0], 700); s = part(idx); p = s(REST); GP[g] = (s, np.maximum(0, gbase.inside(p)[0]), p[:, 2])
cidx = some(np.where((own == "chest") & (soft > 0.05))[0], 1200); CS = part(cidx); cp = CS(REST); CB = np.maximum(0, base.inside(cp)[0])
CW = np.array([(WT[cidx] * np.isin(I[cidx], [ix[f"{c}_{k}"] for k in range(9) if f"{c}_{k}" in ix])).sum(1) for c in CLOTH]) if CLOTH else np.zeros((0, len(cidx)))
AP = {}
for s in "LR":
    idx = np.where((own == "arms") & (share([f"{s}_Upperarm", f"{s}_Forearm", f"{s}_Hand"]) > 0.9))[0]
    sh, el = REST[ix[f"{s}_Upperarm"]][:3, 3], REST[ix[f"{s}_Forearm"]][:3, 3]; idx = some(idx[(V[idx] - sh) @ (el - sh) / ((el - sh) @ (el - sh)) > 0.7], 700); e, h = REST[ix[f"{s}_Forearm"]][:3, 3], REST[ix[f"{s}_Hand"]][:3, 3]
    AP[s] = (part(idx), np.clip((V[idx] - e) @ (h - e) / ((h - e) @ (h - e)), 0, 1))


def swing(n, N):
    """World matrices of the clip's bones, with the gear and cloth bones moved by wiggle-2."""
    act = acts[n]; arm.animation_data_create(); arm.animation_data.action = act
    if act.slots: arm.animation_data.action_slot = act.slots[0]
    for pb in arm.pose.bones: pb.matrix_basis = Matrix()
    sc.frame_start, sc.frame_end = 0, N - 1; sc.frame_set(0); bpy.context.view_layer.objects.active = arm
    sc.wiggle_enable = True; arm.wiggle_enable = True; sc.wiggle.loop = True; sc.wiggle.iterations = 4
    for pb in arm.pose.bones:
        if pb.name.startswith(("Gear_", "Cloth_")):
            c = pb.name.startswith("Cloth_"); pb.wiggle_enable = True; pb.wiggle_tail = True; pb.wiggle_mass = 1; pb.wiggle_stiff = 900 if c else 500; pb.wiggle_damp = 6 if c else 4; pb.wiggle_gravity = 0.0 if c else 0.3; pb.wiggle_stretch = 0
    wig.build_list(); wig.reset_scene(); sc.wiggle.lastframe = 0; sc.wiggle.is_rendering = False; F = []
    for lap in range(max(3, math.ceil(90 / N) + 1)):
        F = []
        for f in range(N): sc.frame_set(f); F.append([np.array(arm.matrix_world @ pb.matrix) for pb in arm.pose.bones])
    sc.wiggle_enable = False
    for pb in arm.pose.bones: pb.wiggle_tail = False; pb.matrix_basis = Matrix()
    F = np.array(F)
    for n_ in GEAR + [x for x in names if x.startswith("Cloth_")]:  # keep the turn, drop any stretch or shift
        i, p = ix[n_], PAR[ix[n_]]; lr = np.linalg.inv(REST[p]) @ REST[i]
        for k in range(N):
            M = F[k][p] @ lr; q = Matrix(M[:3, :3]).to_quaternion().rotation_difference(Matrix(F[k][i][:3, :3]).to_quaternion())
            if q.angle > math.radians(25): q = Quaternion(q.axis, math.radians(25))
            M[:3, :3] = np.array(Matrix(M[:3, :3]).to_quaternion().to_matrix() @ q.to_matrix()); F[k][i] = M
    return F


def bake(n):
    N = round(info[n]["seconds"] * 30); F = swing(n, N); fld = [Field(M, surface(M, BT, BS, BW)) for M in F]; rep = {}; gap = 0.003 * H
    if CLOTH:  # lower chest armour: stiff leather. Each column of bones tips and moves out a little, and takes its neighbours along
        root = [ix[c + "_0"] for c in CLOTH]; A = np.zeros((N, len(CLOTH), 2)); C = len(CLOTH); top = np.array([PLATE, SHIFT * H])
        for k in range(N):
            for i in [i for r in root for i in UNDER[r]]: F[k][i] = F[k][PAR[i]] @ np.linalg.inv(REST[PAR[i]]) @ REST[i]
        stiff = lambda x: np.max([x if d == 0 else np.array([x[c + d] * (1 - LOOSE) ** abs(d) if 0 <= c + d < C else x[c] * 0 for c in range(C)]) for d in range(1 - C, C)], 0)
        def posed(k, x):
            Q = F[k].copy()
            for b, (ang, out_) in zip(root, x):
                o = Q[b][:3, 3] - Q[ix["Hip"]][:3, 3]; o = np.array([0.8 * o[0], o[1], 0]); o /= np.linalg.norm(o); turn(Q, b, rot(np.cross([0, 0, -1.0], o), ang), o * out_)
            return Q
        for k in range(N):
            for _ in range(24):
                Q = posed(k, stiff(A[k])); e = fld[k].inside(CS(Q))[0] - np.minimum(CB, 0.004 * H) + gap; old = A[k].copy()
                for c in range(C):
                    m = (CW[c] > 0.3) & (e > 0.002)
                    if m.sum() > 2: A[k, c] = np.minimum(top, A[k, c] + top * min(0.25, np.percentile(e[m], 90) / (0.05 * H)))
                if np.allclose(old, A[k]): break
        A = np.array([stiff(x) for x in hold(A)]); A = np.minimum(A, top)
        for k in range(N): F[k] = posed(k, A[k])
        rep["chest"] = [[round(math.degrees(x)), round(y * 1000)] for x, y in A.max(0)]
    fld = [Field(M, surface(M, GT, GS, GW)) for M in F]  # the dagger and quiver also stay out of the armour
    for g in GEAR:  # push out at the belt, then swing the lower end out
        S, b0, z0 = GP[g]; b = ix[g]; top = z0 > np.percentile(z0, 65); way, push, ang = [], np.zeros(N), np.zeros(N)
        for k, M in enumerate(F):
            o = S(M).mean(0) - M[ix["Hip"]][:3, 3]; o[2] = 0; way.append(o / np.linalg.norm(o))
        way = ease(np.array(way), 4); way /= np.linalg.norm(way, axis=1, keepdims=True)
        need = lambda M, m: np.percentile((fld[k].inside(S(M))[0] - b0 + 2 * gap)[m], 98)
        for k, M in enumerate(F): push[k] = np.clip(need(M, top), 0, 0.02 * H)
        push = hold(push); axis = np.cross([0, 0, -1.0], way)
        for k, M in enumerate(F):
            turn(M, b, np.eye(3), way[k] * push[k])
            while ang[k] < 60:
                Q = M.copy(); turn(Q, b, rot(axis[k], math.radians(ang[k])))
                if need(Q, slice(None)) <= 0.002: break
                ang[k] += 2
        ang = hold(ang)
        for k, M in enumerate(F): turn(M, b, rot(axis[k], math.radians(ang[k])))
        rep[g.split("-", 2)[-1]] = [round(push.max() * 1000), round(ang.max())]
    af = [Field(M, surface(M, AT, AS, AWh)) for M in F]
    for s in "LR":  # forearm and hand: elbow end and wrist end are pushed out separately
        S, u = AP[s]; ua, fa, ha = (ix[f"{s}_{b}"] for b in ("Upperarm", "Forearm", "Hand")); E, Wr = np.zeros((N, 3)), np.zeros((N, 3))
        def reach(k, e, w):
            Q = F[k].copy(); h, el, wr = (Q[b][:3, 3].copy() for b in (ua, fa, ha))
            turn(Q, ua, np.array(Vector(el - h).rotation_difference(Vector(el + e - h)).to_matrix())); el2, wr2 = Q[fa][:3, 3].copy(), Q[ha][:3, 3].copy()
            turn(Q, fa, np.array(Vector(wr2 - el2).rotation_difference(Vector(wr + w - el2)).to_matrix())); return Q
        for sweep in range(3):
            for k in range(N):
                for _ in range(10):
                    p = S(reach(k, E[k], Wr[k])); out = False
                    for (e, d), slack in ((af[k].inside(p), 0.006 * H * (1 - u)), (behind(F[k], p), 0)):  # the sleeve side may rest against the shirt
                        e = e + gap + 0.004 * H * (u > 0.8) - slack; m = e > 0.002
                        if m.sum() < 3: continue
                        out = True
                        for D, w, cap in ((E, 1 - u, 0.06 * H), (Wr, u, 0.13 * H)):
                            x = e * w * m; q = np.argsort(x)[-8:]; D[k] += 0.6 * (d[q] * x[q, None]).mean(0); l = np.linalg.norm(D[k]); D[k] *= min(1, cap / max(l, 1e-9))
                    if not out: break
            for D in (E, Wr):  # spread each push over its neighbours in time
                l = np.linalg.norm(D, axis=1); way = ease(D, 3); way /= np.maximum(np.linalg.norm(way, axis=1, keepdims=True), 1e-9); D[:] = way * (hold(l, 2) if sweep < 2 else ease(l, 1))[:, None]
        for k in range(N): F[k] = reach(k, E[k], Wr[k])
        rep["arm_" + s] = [round(np.linalg.norm(E, axis=1).max() * 1000), round(np.linalg.norm(Wr, axis=1).max() * 1000)]
    print("BAKE", n, json.dumps(rep))
    act = acts[n]; arm.animation_data.action = None; res = bpy.data.actions.new(n + "_new"); arm.animation_data.action = res; prev = {}
    for k in range(N + 1):
        M = F[k % N]
        for i, nm in enumerate(names):
            p = PAR[i]; b = Matrix(M[p] @ np.linalg.inv(REST[p]) @ REST[i]) if p >= 0 else Matrix(REST[i]); loc, q, _ = (b.inverted() @ Matrix(M[i])).decompose()
            if nm in prev and prev[nm].dot(q) < 0: q.negate()
            prev[nm] = q; pb = arm.pose.bones[nm]; pb.rotation_mode = "QUATERNION"; pb.rotation_quaternion = q; pb.keyframe_insert("rotation_quaternion", frame=k)
            if nm == "Hip" or nm in GEAR or (nm.startswith("Cloth_") and nm.endswith("_0")): pb.location = loc; pb.keyframe_insert("location", frame=k)
    arm.animation_data.action = None; bpy.data.actions.remove(act); return res


done = {n: bake(n) for n in list(acts)}
for n, x in done.items(): x.name = n; x.use_fake_user = True
arm["greenwood_clips"] = json.dumps(info)
for pb in arm.pose.bones: pb.matrix_basis = Matrix(); pb.rotation_mode = "QUATERNION"
for x in list(bpy.data.actions):
    if x.name not in info: bpy.data.actions.remove(x)
for o in list(bpy.data.objects):
    if o != arm: bpy.data.objects.remove(o)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_animations=True, export_animation_mode="ACTIONS", export_extras=True, export_yup=True)
d = open(out, "rb").read(); n = int.from_bytes(d[12:16], "little"); j = json.loads(d[20:20 + n])  # take the add-on's settings out of the file
for x in j["nodes"]:
    if "extras" in x: x["extras"] = {k: v for k, v in x["extras"].items() if not k.startswith("wiggle")}
t = json.dumps(j, separators=(",", ":")).encode(); t += b" " * (-len(t) % 4); rest = d[20 + n:]
open(out, "wb").write(d[:8] + (20 + len(t) + len(rest)).to_bytes(4, "little") + len(t).to_bytes(4, "little") + b"JSON" + t + rest)
