"""Add speech shapes and blinks to a character that talk.py already gave a mouth (jawOpen).
  blender -b --factory-startup --python faces.py -- <talking.glb> <qa_dir> <out.glb>
Morphs, by their ARKit names: mouthPucker, mouthStretch, mouthUpperUp, mouthRollLower, eyeBlinkLeft, eyeBlinkRight."""
import bpy, bmesh, json, sys, math
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
src, qa, out = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src, merge_vertices=True)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
o = next(o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm)
for x in list(bpy.data.objects):
    if x not in (arm, o): bpy.data.objects.remove(x)
f = json.load(open(f"{qa}/face.json")); lids = json.load(open(f"{qa}/lids.json")); line = np.array(f["line"])
xc = (line[0, 0] + line[-1, 0]) / 2; hw = (line[-1, 0] - line[0, 0]) / 2
M = o.matrix_world.copy(); MI = M.inverted(); me = o.data
P = np.array([M @ v.co for v in me.vertices])
sm = lambda t: (lambda t: t * t * (3 - 2 * t))(np.clip(t, 0, 1))

# eyelids: a strip per eye, folded away under the skin above the eye until the blink
o.data.calc_loop_triangles(); tris = [tuple(t.vertices) for t in me.loop_triangles]; tl = [tuple(t.loops) for t in me.loop_triangles]
bvh = BVHTree.FromPolygons([Vector(p) for p in P], tris); uvd = me.uv_layers[0].data
def surf(x, z):
    h = bvh.ray_cast(Vector((x, -5, z)), Vector((0, 1, 0))); return h[0], h[2]
def uv_at(x, z):
    c, t = surf(x, z); A = [Vector(P[i]) for i in tris[t]]
    from mathutils.interpolate import poly_3d_calc
    w = poly_3d_calc(A, c); return sum((uvd[l].uv * k for l, k in zip(tl[t], w)), Vector((0, 0)))
def image(sock):
    n = next(n for n in me.materials[0].node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs[sock].links[0].from_node
    while n.type != "TEX_IMAGE": n = next(i.links[0].from_node for i in n.inputs if i.links)
    w, h = n.image.size; a = np.empty(w * h * 4, np.float32); n.image.pixels.foreach_get(a); return a.reshape(h, w, 4)
IC, IR = image("Base Color"), image("Roughness")
def col_at(p):
    g = lambda I: I[max(0, int(p.y * I.shape[0]) - 1):int(p.y * I.shape[0]) + 2, max(0, int(p.x * I.shape[1]) - 1):int(p.x * I.shape[1]) + 2, :3].mean((0, 1))
    return g(IC), float(g(IR)[1])
N, R = 11, 6; patches = []
for k in ("a", "b"):
    up, lo = np.array(lids[k]["up"]), np.array(lids[k]["low"]); w = up[-1, 0] - up[0, 0]; h = (up[:, 1] - lo[:, 1]).max()
    xs = np.linspace(up[0, 0] - .10 * w, up[-1, 0] + .10 * w, N); g = []
    skin = uv_at(xs.mean(), lo[:, 1].min() - 1.1 * h)  # cheek under the eye
    for r in range(R):
        row = []
        for x in xs:
            zu = np.interp(x, up[:, 0], up[:, 1]) + .22 * h; zl = np.interp(x, lo[:, 0], lo[:, 1]) - .12 * h
            t = (0, .25, .5, .72, .87, 1)[r]; z = zu + (zl - zu) * t
            c, _ = surf(x, z); c0, _ = surf(x, zu)
            edge = min(1, 4 * min((x - xs[0]), (xs[-1] - x)) / w)
            bulge = .0007 + .0012 * math.sin(math.pi * t) * edge
            row.append((Vector((x, c0.y + .004, zu + .001 * r * -.2)), Vector((x, c.y - bulge, z))))
        g.append(row)
    want = np.mean([col_at(uv_at(x, np.interp(x, up[:, 0], up[:, 1]) + .3 * h))[0] for x in xs[2:-2]], 0)
    spots = [uv_at(x, z) for x in np.linspace(xs[0], xs[-1], 24) for z in np.linspace(lo[:, 1].min() - 3 * h, up[:, 1].max() + .5 * h, 40)]
    def cost(p):
        c, r = col_at(p); return np.abs(c - want).sum() + 1.5 * max(0, .75 - r)
    skin = min(spots, key=cost); lash = min(spots, key=lambda p: col_at(p)[0].sum() + 1.5 * max(0, .6 - col_at(p)[1]))
    print("eye", k, "want", want.round(2), "skin", col_at(skin), "lash", col_at(lash))
    patches.append((k, g, (skin, lash), xs.mean()))
bm = bmesh.new(); bm.from_mesh(me)
uv = bm.loops.layers.uv.active; dl = bm.verts.layers.deform.verify(); head = o.vertex_groups["Head"].index
shapes = [bm.verts.layers.shape[n] for n in bm.verts.layers.shape.keys()]; blink = {}
n0 = len(bm.verts)
for k, g, skin, mx in patches:
    vs = []
    for row in g:
        r = []
        for hid, shut in row:
            v = bm.verts.new(MI @ hid); v[dl][head] = 1.0
            for s in shapes: v[s] = v.co
            r.append(v); blink[len(P) + len(blink)] = (k, shut, mx)
        vs.append(r)
    for i in range(R - 1):
        for j in range(N - 1):
            q = bm.faces.new((vs[i][j], vs[i + 1][j], vs[i + 1][j + 1], vs[i][j + 1])); q.smooth = True
            for l in q.loops: l[uv].uv = skin[i == R - 2]
bm.to_mesh(me); bm.free()
assert len(me.vertices) == n0 + len(blink)

# speech shapes: smooth fields around the mouth, the same for skin, lining and teeth
co = np.array([M @ v.co for v in me.vertices]); jaw = np.empty(len(co) * 3, np.float32)
me.shape_keys.key_blocks["jawOpen"].data.foreach_get("co", jaw); jaw = jaw.reshape(-1, 3) @ np.array(M)[:3, :3].T + np.array(M)[:3, 3]
drop = np.linalg.norm(jaw - co, axis=1); drop /= drop.max()
u = (co[:, 0] - xc) / hw; v = (co[:, 2] - np.interp(co[:, 0], line[:, 0], line[:, 1])) / hw
c, _ = surf(xc, np.interp(xc, line[:, 0], line[:, 1]) + .1 * hw); front = c.y; depth = (co[:, 1] - front) / hw
isblink = np.zeros(len(co), bool); isblink[len(P):] = True
face = (1 - sm((depth - 1.6) / 1.0)) * (depth > -1.2) * ~isblink
near = lambda a, b, c_, d: (1 - sm((np.abs(u) - a) / b)) * (1 - sm((np.abs(v) - c_) / d)) * face
lipz = np.exp(-(v / .30) ** 2)
lower = (v < -.004) | (drop > .02); below = lower.astype(float)
arch = np.clip(1 - u ** 2, 0, 1) ** .7
def D(x=0, y=0, z=0): return np.stack(np.broadcast_arrays(x, y, z), 1).astype(float) * hw
g = near(.9, 1.0, .25, .95)
teeth = np.zeros(len(co), bool)
F = {
 "mouthPucker": D(-.42 * u * near(1.0, .8, .25, .8), -.34 * np.exp(-(u / .75) ** 2) * near(1, 1, .2, .75), (-.10 * np.sign(v) * lipz * 0)),
 "mouthStretch": D(.20 * np.sign(u) * sm(np.abs(u) / .9) * near(1.05, .8, .3, .9), .10 * sm(np.abs(u)) * g, .07 * sm(np.abs(u)) * g),
 "mouthUpperUp": D(0, -.03 * arch * lipz * (1 - below), .17 * arch * (1 - below) * near(1.0, .3, .15, .75)),
 "mouthRollLower": D(0, .16 * arch * below * np.exp(-(v / .22) ** 2) * face, .15 * arch * below * np.exp(-(v / .30) ** 2) * face),
}
# upper teeth stay on the skull: they take no part in the upper lip's lift
col = {}
for p in me.polygons:
    us = [uv_.uv.copy() for uv_ in (me.uv_layers[0].data[l] for l in p.loop_indices)]
    if max((a - us[0]).length for a in us) < 1e-4: col.setdefault((round(us[0].x, 3), round(us[0].y, 3)), set()).update(p.vertices)
sets = sorted((s for s in col.values() if not any(isblink[i] for i in s)), key=len); print("lining sets", [len(s) for s in sets])
if len(sets) > 1:
    t = list(sets[0]); F["mouthUpperUp"][t] = 0; F["mouthPucker"][t, 1] *= .3; F["mouthPucker"][t, 2] = .24 * hw
for n, d in F.items():
    k = o.shape_key_add(name=n, from_mix=False); q = (co + d - np.array(M)[:3, 3]) @ np.linalg.inv(np.array(M)[:3, :3]).T
    k.data.foreach_set("co", q.astype(np.float32).ravel()); k.value = 0; print(n, round(float(np.linalg.norm(d, axis=1).max() * 1000), 1), "mm")
for n, k0 in (("eyeBlinkLeft", 1), ("eyeBlinkRight", -1)):  # the character faces -Y, so its left is +X
    k = o.shape_key_add(name=n, from_mix=False); k.value = 0
    for i, (_, shut, mx) in blink.items():
        if (mx - xc) * k0 > 0: k.data[i].co = MI @ shut
bpy.ops.object.select_all(action="DESELECT"); o.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = o
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", use_selection=True, export_animations=False, export_morph=True, export_morph_normal=True)
print("FACES OK")
