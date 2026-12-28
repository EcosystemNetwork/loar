"""Add eyebrows and mood shapes to a character that faces.py already gave speech shapes.
  blender -b --factory-startup --python brows.py -- <in.glb> <qa_dir> <out.glb>
Morphs (ARKit names): browInnerUp, browOuterUp*, browDown*, mouthSmile*, mouthFrown* (* = Left and Right)."""
import bpy, json, sys
import numpy as np
from mathutils import Vector
src, qa, out = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=src, merge_vertices=True)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE"); o = next(o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm)
for x in list(bpy.data.objects):
    if x not in (arm, o): bpy.data.objects.remove(x)
f = json.load(open(f"{qa}/face.json")); lids = json.load(open(f"{qa}/lids.json")); line = np.array(f["line"])
xc = (line[0, 0] + line[-1, 0]) / 2; hw = (line[-1, 0] - line[0, 0]) / 2; M = np.array(o.matrix_world); me = o.data
co = np.array([v.co for v in me.vertices]) @ M[:3, :3].T + M[:3, 3]; x, y, z = co.T
sm = lambda t: (lambda t: t * t * (3 - 2 * t))(np.clip(t, 0, 1))
K = me.shape_keys.key_blocks
def key(n):
    a = np.empty(len(co) * 3, np.float32); K[n].data.foreach_get("co", a); return a.reshape(-1, 3)
base = key(K[0].name); lid = (np.linalg.norm(key("eyeBlinkLeft") - base, axis=1) + np.linalg.norm(key("eyeBlinkRight") - base, axis=1)) > 1e-5

# only the skin moves, not the hat: everything that hangs together with the lower lip, seams counted as joined
ids = {}; at = np.array([ids.setdefault(tuple(c), len(ids)) for c in np.round(co, 5)]); par = list(range(len(ids)))
def find(a):
    while par[a] != a: par[a] = par[par[a]]; a = par[a]
    return a
for e in me.edges:
    a, b = find(at[e.vertices[0]]), find(at[e.vertices[1]]); par[a] = b
root = np.array([find(a) for a in at]); lip = np.argmax(np.linalg.norm(key("jawOpen") - base, axis=1) * (np.abs(x - xc) < .5 * hw) * (z < f["chin"][1] * .4 + line[5, 1] * .6)); skin = (root == root[lip]) & ~lid
front = y[skin & (np.abs(x - xc) < hw) & (np.abs(z - line[5, 1]) < hw)].min()
skin_f = skin * (1 - sm((y - front - 1.8 * hw) / (1.4 * hw)))
print("skin points", int(skin.sum()), "in front", int((skin_f > .5).sum()))
F = {}
for k, side in (("a", "Right"), ("b", "Left")):  # it faces -Y, so its left is +X
    b = np.array(lids[k]["brow"]); up = np.array(lids[k]["up"]); s = 1 if side == "Left" else -1
    if s < 0: b, up = b[::-1], up[::-1]
    bx, bz = np.abs(b[:, 0] - xc), b[:, 1]; ux, uz = np.abs(up[:, 0] - xc), up[:, 1]; o1, o2 = np.argsort(bx), np.argsort(ux)
    X = (x - xc) * s; line_z = np.interp(X, bx[o1], bz[o1]); lid_z = np.interp(X, ux[o2], uz[o2]) + .0015
    gap = np.maximum(line_z - lid_z, .004); H = 1.0 * hw
    v = np.where(z < line_z, sm((z - lid_z) / gap), 1 - sm((z - line_z - .1 * hw) / H))  # all of the brow, fading out to lid and hat
    w = bx.max() - bx.min(); t = (X - bx.min()) / w; W = v * skin_f
    inner = 1 - sm((np.abs(t - .05) - .15) / .55); outer = 1 - sm((np.abs(t - .72) - .2) / .45); all_ = 1 - sm((np.abs(t - .42) - .5) / .4)
    mid = sm((X + .3 * hw) / (.35 * hw))
    m = lambda dx, dy, dz: np.stack([dx * s, dy, dz], 1) * hw
    F.setdefault("browInnerUp", np.zeros_like(co)); F["browInnerUp"] += m(0 * x, 0 * x, 0.33 * inner * W * sm((X + .01 * hw) / (.02 * hw)))
    F[f"browOuterUp{side}"] = m(0 * x, 0 * x, .22 * outer * W)
    F[f"browDown{side}"] = m(-.09 * inner * W * mid, -.03 * inner * W * mid, (-.17 * inner - .05 * all_) * W * mid)
    U = X / hw; V = (z - np.interp(x, line[:, 0], line[:, 1])) / hw; half = sm((U + .1) / .5)
    c = np.exp(-((U - 1.05) / .55) ** 2 - (V / .60) ** 2) * half; cheek = np.exp(-((U - 1.35) / .5) ** 2 - ((V - .75) / .5) ** 2) * half
    fs = (1 - sm((y - front - 1.6 * hw) / hw)) * ~lid * ((root == root[lip]) | ((np.abs(U) < 1.2) & (np.abs(V) < .8)))
    F[f"mouthSmile{side}"] = m(.19 * c * fs, (.09 * c - .07 * cheek) * fs, (.35 * c + .10 * cheek) * fs)
    F[f"mouthFrown{side}"] = m(.03 * c * fs, .02 * c * fs, -.22 * c * fs)
inv = np.linalg.inv(M[:3, :3]).T
for n, d in F.items():
    k = o.shape_key_add(name=n, from_mix=False); k.data.foreach_set("co", (base + d @ inv).astype(np.float32).ravel()); k.value = 0
    print(n, round(float(np.linalg.norm(d, axis=1).max() * 1000), 1), "mm")
hat = max(float(np.linalg.norm(d[~skin & (z > line[5, 1] + 1.2 * hw)], axis=1).max(initial=0)) for d in F.values()); assert hat < 1e-6, "the hat moves"
bpy.ops.object.select_all(action="DESELECT"); o.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = o
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", use_selection=True, export_animations=False, export_morph=True, export_morph_normal=True)
print("BROWS OK")
