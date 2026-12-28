"""How far does the equipment go into the body while the character moves?

  blender -b --factory-startup --python gear_check.py -- <model.glb> <anims.glb> [picture_dir]

Splits the mesh into its pieces (dagger, hip quiver, chest armour, back gear, body...), skins them on every frame and
counts the triangles of one piece that cut through triangles of another, beyond those that already do in the bind pose
(a belt loop that is sewn in does not count). Prints the average and the worst frame. With picture_dir: close-ups."""
import bpy, sys, os, json, math, numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def pieces(meshes, arm):
    """Welded loose parts, grouped by what they are: name -> vertex ids. Also positions, weights, triangles."""
    names = [b.name for b in arm.data.bones]; V, I, W, T, part = [], [], [], [], []
    for o in meshes:
        gi = {g.index: names.index(g.name) for g in o.vertex_groups if g.name in names}; off = len(V)
        for v in o.data.vertices:
            g = sorted(((x.weight, gi[x.group]) for x in v.groups if x.group in gi), reverse=True)[:4]; g += [(0, 0)] * (4 - len(g)); t = sum(w for w, _ in g) or 1
            V.append((o.matrix_world @ v.co)[:]); I.append([i for _, i in g]); W.append([w / t for w, _ in g])
        o.data.calc_loop_triangles(); T += [[off + i for i in t.vertices] for t in o.data.loop_triangles]
    V, I, W, T = np.array(V), np.array(I), np.array(W), np.array(T)
    _, weld = np.unique(np.round(V, 5), axis=0, return_inverse=True); weld = weld.ravel(); root = np.arange(weld.max() + 1)
    def find(x):
        while root[x] != x: root[x] = root[root[x]]; x = root[x]
        return x
    for a, b, c in weld[T]:
        a, b, c = find(a), find(b), find(c); root[b] = a; root[c] = a
    lab = np.array([find(x) for x in weld]); H = V[:, 2].max(); G = {}
    for l in np.unique(lab):
        idx = np.where(lab == l)[0]; s = np.zeros(len(names)); np.add.at(s, I[idx].ravel(), W[idx].ravel()); s /= len(idx)
        w = lambda *k: sum(s[i] for i, n in enumerate(names) if any(x in n for x in k)); lo, hi = V[idx].min(0), V[idx].max(0)
        gear = [n for i, n in enumerate(names) if n.startswith("Gear_") and s[i] > 0.5]
        if gear: k = gear[0].split("-", 2)[-1]
        elif w("Cloth_") > 0.02: k = "chest"
        elif w("Spine02") > 0.97 and lo[1] > 0: k = "back"
        elif w("Head") > 0.5: k = "head"
        elif w("Hand", "Forearm") > 0.5: k = "arms"
        elif w("Foot", "ToeBase", "Calf") > 0.8 and hi[2] < 0.25 * H: k = "boots"
        else: k = "body"
        G.setdefault(k, []).append(idx)
    return names, V, I, W, T, {k: np.concatenate(v) for k, v in G.items()}


class Skin:
    def __init__(s, arm, names, V, I, W):
        s.inv = np.array([np.array((arm.matrix_world @ arm.data.bones[n].matrix_local).inverted()) for n in names]); s.V = np.c_[V, np.ones(len(V))]; s.I, s.W = I, W
    def __call__(s, M):  # M: world matrix of every bone
        return np.einsum("ij,ijk->ik", s.W, np.einsum("ijkl,il->ijk", (np.asarray(M) @ s.inv)[s.I], s.V)[:, :, :3])


PAIRS = [("dagger", "body"), ("dagger", "chest"), ("hip-quiver", "body"), ("hip-quiver", "chest"), ("chest", "body"), ("back", "body"), ("back", "head"),
         ("arms", "body"), ("arms", "chest"), ("arms", "dagger"), ("arms", "hip-quiver"), ("arms", "back")]

if __name__ == "__main__":
    a = sys.argv[sys.argv.index("--") + 1:]; model, anims = a[:2]; pics = a[2] if len(a) > 2 else None
    bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.fps = 30
    bpy.ops.import_scene.gltf(filepath=model); arm = next(o for o in sc.objects if o.type == "ARMATURE")
    for o in list(sc.objects):
        if o.type == "MESH" and o.find_armature() != arm: bpy.data.objects.remove(o)
    ms = [o for o in sc.objects if o.type == "MESH"]; had = set(sc.objects); bpy.ops.import_scene.gltf(filepath=anims); new = [o for o in sc.objects if o not in had]
    info = json.loads(next(o for o in new if o.type == "ARMATURE")["greenwood_clips"]); acts = {x.name: x for x in bpy.data.actions if x.name in info}
    for o in new: bpy.data.objects.remove(o)
    names, V, I, W, T, G = pieces(ms, arm); skin = Skin(arm, names, V, I, W); H = V[:, 2].max(); reach = 0.07 * H
    own = np.empty(len(V), object)
    for k, x in G.items(): own[x] = k
    tris = {k: T[own[T[:, 0]] == k] for k in G}
    if "body" in G:  # sleeves belong to the arms, not to the body they rub against
        t = tris["body"]; sl = np.isin(I[t], [i for i, n in enumerate(names) if "arm" in n.lower()]) * W[t]; tris["body"] = t[sl.sum((1, 2)) < 0.06]
    pairs = [p for p in PAIRS if p[0] in G and p[1] in G]; tree = lambda P, k: BVHTree.FromPolygons(P.tolist(), tris[k].tolist()); used = {k for p in pairs for k in p}
    def cuts(P):
        tr = {k: tree(P, k) for k in used}; return {p: {x for x, _ in tr[p[0]].overlap(tr[p[1]])} for p in pairs}
    base = cuts(V); tot = 0
    for n, act in sorted(acts.items()):
        arm.animation_data_create(); arm.animation_data.action = act
        if act.slots: arm.animation_data.action_slot = act.slots[0]
        N = round(info[n]["seconds"] * 30); res = {p: [] for p in pairs}; fr = list(range(0, N, 12 if n == "idle" else 2))
        for f in fr:
            sc.frame_set(f); bpy.context.view_layer.update(); c = cuts(skin([np.array(arm.matrix_world @ arm.pose.bones[b].matrix) for b in names]))
            for p in pairs: res[p].append(len(c[p] - base[p]))
        for p, r in res.items():
            if max(r) > 2: print(f"GEAR {n:5} {p[0]:>10} / {p[1]:<10} average {np.mean(r):5.0f}  worst {max(r):4d} at frame {fr[int(np.argmax(r))]}")
            tot += np.mean(r)
    print("TOTAL", round(tot))
    if pics:
        os.makedirs(pics, exist_ok=True); w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True; w.node_tree.nodes["Background"].inputs[0].default_value = (.6, .64, .62, 1)
        for e, z in ((50, 30), (40, 200)):
            s = bpy.data.objects.new("s", bpy.data.lights.new("s", "SUN")); sc.collection.objects.link(s); s.data.energy = 3; s.rotation_euler = (math.radians(e), 0, math.radians(z))
        cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); sc.collection.objects.link(cam); sc.camera = cam; cam.data.lens = 60
        sc.render.engine = "BLENDER_EEVEE"; sc.render.resolution_x = sc.render.resolution_y = 420; sc.render.image_settings.file_format = "JPEG"
        for n, f in (("idle", 0), ("idle", 60), ("walk", 0), ("walk", 8), ("walk", 16), ("walk", 24), ("run", 2), ("run", 7), ("run", 13), ("run", 18)):
            if n not in acts: continue
            arm.animation_data.action = acts[n]
            if acts[n].slots: arm.animation_data.action_slot = acts[n].slots[0]
            sc.frame_set(f)
            for v, az in (("front", 10), ("right", -75), ("left", 75), ("back", 165)):
                r = math.radians(az); d = Vector((math.sin(r), -math.cos(r), .1)).normalized(); t = Vector((0, 0, H * .53)); cam.location = t + d * 1.35 * H; cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
                sc.render.filepath = f"{pics}/{n}_{f:02d}_{v}.jpg"; bpy.ops.render.render(write_still=True)
