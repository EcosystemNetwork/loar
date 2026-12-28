"""Give one game-ready character a mouth that opens, and a talking clip. No generation credits.

  blender -b --factory-startup --python talk.py -- render <model_dir> <stem> <qa_dir>
  blender -b --factory-startup --python talk.py -- build  <model_dir> <stem> <qa_dir> <out_dir>
  blender -b --factory-startup --python talk.py -- check  <model_dir> <stem> <qa_dir> <out_dir>
  blender -b --factory-startup --python talk.py -- clip   <LOD0.glb> <out_anims.glb>

talk_all.py runs these in order. Generated heads have their lips fused, so `build` cuts the skin along
the lip line found by face_points.py, puts a dark pocket and upper teeth behind it, and adds the morph
target "jawOpen" to every LOD in GLB, web GLB and FBX. LOAR's NPC kits look for that name. The closed
mouth looks as before. Input: gameprep GLBs, metres, facing -Y once in Blender.
"""
import bpy, bmesh, heapq, json, math, os, shutil, struct, sys
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

MODE, *ARGS = sys.argv[sys.argv.index("--") + 1:]
KEY = "jawOpen"
EDGE = (.16, .28, .5)  # longest skin edge around the mouth per LOD, in half mouth widths
smooth = lambda t: (lambda t: t * t * (3 - 2 * t))(max(0.0, min(1.0, t)))


def load(path):
    had = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path, merge_vertices=True)
    new = [o for o in bpy.data.objects if o not in had]
    arm = next(o for o in new if o.type == "ARMATURE")
    mesh = [o for o in new if o.type == "MESH" and o.find_armature() == arm]
    assert len(mesh) == 1, f"{path}: expected one skinned mesh, found {len(mesh)}"
    for o in new:
        if o is not arm and o is not mesh[0]:
            bpy.data.objects.remove(o)
    return arm, mesh[0]


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def camera(centre, scale, yaw, px):
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"
    sh = sc.display.shading; sh.light = "STUDIO"; sh.color_type = "TEXTURE"; sh.show_specular_highlight = False
    sc.render.resolution_x = sc.render.resolution_y = px
    cam = sc.camera
    if not cam:
        cam = sc.camera = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam)
        cam.data.type = "ORTHO"
    a = math.radians(yaw); v = Vector((math.sin(a), -math.cos(a), 0))
    cam.data.ortho_scale = scale; cam.location = centre + v * 3
    cam.rotation_euler = (-v).to_track_quat("-Z", "Y").to_euler()


def snap(path):
    r = bpy.context.scene.render
    r.image_settings.file_format = "PNG" if path.endswith(".png") else "JPEG"
    r.filepath = path; bpy.ops.render.render(write_still=True)


def render(src, stem, qa):
    os.makedirs(qa, exist_ok=True); fresh()
    arm, o = load(f"{src}/{stem}_LOD0.glb")
    g = o.vertex_groups["Head"].index
    p = np.array([o.matrix_world @ v.co for v in o.data.vertices if any(x.group == g and x.weight > .5 for x in v.groups)])
    lo, hi = p.min(0), p.max(0)
    c = Vector(((arm.matrix_world @ arm.data.bones["Head"].head_local).x, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2))
    s = (hi[2] - lo[2]) * 1.1
    camera(c, s, 0, 768); snap(f"{qa}/face.png")
    json.dump({"x": c.x, "z": c.z, "scale": float(s)}, open(f"{qa}/view.json", "w"))


class Face:
    def __init__(self, qa):
        f = json.load(open(f"{qa}/face.json"))
        assert "error" not in f, f["error"]
        self.line = np.array(f["line"]); self.xl, self.xr = self.line[0, 0], self.line[-1, 0]
        self.xc = (self.xl + self.xr) / 2; self.hw = (self.xr - self.xl) / 2
        self.zc = self.m(self.xc); self.chin = self.zc - f["chin"][1]; self.eye = f["eyes"][1] - self.zc
        self.open = min(.8 * self.hw, .5 * self.chin)  # how far the lower lip drops

    def m(self, x):
        return float(np.interp(x, self.line[:, 0], self.line[:, 1]))

    def lip(self, x):
        return max(0.0, 1 - ((x - self.xc) / self.hw) ** 2) ** .85  # a steeper start folds the skin at the corners

    def jaw(self, p, front):
        """Share of the jaw's turn that a skin point below the lip line takes."""
        u = abs(p.x - self.xc) / self.hw; d = (self.m(p.x) - p.z) / self.chin
        if d < 0:
            return 0.0
        side = 1 - smooth((u - 1.1) / 1.5)
        k = smooth(d / .55)
        return (self.lip(p.x) * (1 - k) + side * k) * (1 - smooth((d - 1) / max(.8, 2.6 * self.open / self.chin))) * (1 - smooth((p.y - front - .7 * self.eye) / (.8 * self.eye)))

    def hinge(self, front):
        """The jaw turns about a line near the ears, by the angle that opens the lips by self.open."""
        h = Vector((self.xc, front + 1.4 * self.eye, self.zc + .55 * self.eye)); lip = Vector((self.xc, front, self.zc))
        a = self.open / abs(lip.y - h.y)
        for sign in (1, -1):
            R = Matrix.Rotation(sign * a, 3, "X")
            if (R @ (lip - h) + h).z < lip.z:
                return lambda p: R @ (p - h) + h - p


def swatches(mat):
    """Flat spots in the character's own texture to colour the mouth with: no new texture or draw call."""
    b = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")

    def pixels(socket):
        n = b.inputs[socket].links[0].from_node if b.inputs[socket].links else None
        while n and n.type != "TEX_IMAGE":
            n = next((i.links[0].from_node for i in n.inputs if i.links), None)
        if not n:
            return None
        w, h = n.image.size; a = np.empty(w * h * 4, np.float32); n.image.pixels.foreach_get(a)
        k = w // 256; a = a.reshape(h, w, 4)[:h // k * k, :w // k * k, :3].reshape(256, k, 256, k, 3)
        return a.mean((1, 3)), a.max((1, 3)) - a.min((1, 3))
    (col, var), orm = pixels("Base Color"), pixels("Metallic")
    out = []
    for want in ((.05, .015, .012), (.80, .75, .66)):
        cost = np.abs(col - want).sum(2) + var.sum(2) * .7 + (orm[0][..., 2] * 1.5 + (1 - orm[0][..., 1]) * .3 if orm else 0)  # not metal, not shiny
        cost[[0, -1]] = 9; cost[:, [0, -1]] = 9
        y, x = np.unravel_index(cost.argmin(), cost.shape)
        out.append((((x + .5) / 256, (y + .5) / 256), float(np.abs(col[y, x] - want).max())))
    return out


def path(edges, a, b):
    """Shortest chain of edges from a to b."""
    near = {}
    for e in edges:
        for v in e.verts:
            near.setdefault(v, []).append(e)
    best, back, heap, n = {a: 0.0}, {}, [(0.0, 0, a)], 1
    while heap:
        d, _, v = heapq.heappop(heap)
        if v is b:
            out = []
            while v is not a:
                e = back[v]; out.append(e); v = e.other_vert(v)
            return out[::-1]
        for e in near.get(v, []):
            w = e.other_vert(v); t = d + e.calc_length()
            if t < best.get(w, 1e9):
                best[w] = t; back[w] = e; heapq.heappush(heap, (t, n, w)); n += 1
    raise AssertionError("the lip line does not cut through the skin in one piece")


def open_mouth(o, F, lod):
    hw = F.hw
    if "custom_normal" in o.data.attributes:  # gameprep shades smooth: let it be computed again
        o.data.attributes.remove(o.data.attributes["custom_normal"])
    (dark, _), (light, off) = swatches(o.data.materials[0])
    bm = bmesh.new(); bm.from_mesh(o.data); bm.transform(o.matrix_world)
    tag = bm.verts.layers.int.new("skin"); dl = bm.verts.layers.deform.verify()  # before any point is kept: adding a layer drops them
    bm.faces.ensure_lookup_table()
    hit = BVHTree.FromBMesh(bm).ray_cast(Vector((F.xc, -5, F.zc - .1 * hw)), Vector((0, 1, 0)))
    assert hit[0], "nothing in front of the mouth"
    front = hit[0].y
    bmesh.ops.remove_doubles(bm, dist=1e-6, verts=[v for v in bm.verts if (v.co - hit[0]).length < 2.5 * hw])  # texture seams
    bm.faces.ensure_lookup_table(); bm.normal_update()
    hit = BVHTree.FromBMesh(bm).ray_cast(Vector((F.xc, -5, F.zc - .1 * hw)), Vector((0, 1, 0)))
    seed = bm.faces[hit[2]].verts[0]; skin = {seed}; todo = [seed]  # the skin: all that hangs together with the lips
    while todo:
        for e in todo.pop().link_edges:
            for v in e.verts:
                if v not in skin:
                    skin.add(v); todo.append(v)
    for v in skin:
        v[tag] = 1

    def region(wide, high, turned=-.05):
        return [f for f in bm.faces if f.normal.y < turned and all(v[tag] for v in f.verts) and
                abs(f.calc_center_median().y - front) < 1.6 * hw and
                min(abs(v.co.x - F.xc) for v in f.verts) < wide * hw and min(abs(v.co.z - F.m(v.co.x)) for v in f.verts) < high * hw]

    for _ in range(24):  # enough skin points to bend; only the longest side of a face is cut, which keeps faces well shaped
        es = {max(f.edges, key=lambda e: e.calc_length()) for f in region(1.3, .9)}
        es = {e for e in es if e.calc_length() > EDGE[lod] * hw}
        if not es:
            break
        for e in es:  # halve the edge and join the new point to the corner opposite, on both sides
            v = bmesh.utils.edge_split(e, e.verts[0], .5)[1]; v[tag] = 1
            for f in list(v.link_faces):
                ls = [l for l in f.loops if l.vert is v][0]
                bmesh.utils.face_split(f, v, ls.link_loop_next.link_loop_next.vert)
        bm.normal_update()
    bmesh.ops.remove_doubles(bm, dist=1e-6, verts=[v for v in bm.verts if v[tag] and (v.co - hit[0]).length < 2.5 * hw])
    bm.normal_update()

    # Cut. Straighten the lip line first, so that one flat cut follows it.
    fs = region(1.4, .5, .5)  # with the undersides of the lips
    flat = {v: v.co.z for f in fs for v in f.verts}
    for v in flat:
        v.co.z -= F.m(v.co.x)
    eps = .015 * hw; live = set(fs)

    def cut(co, no, faces):
        geom = list({v for f in faces for v in f.verts}) + list({e for f in faces for e in f.edges}) + list(faces)
        old = set(bm.verts); r = bmesh.ops.bisect_plane(bm, geom=geom, dist=eps, plane_co=co, plane_no=no)
        live.difference_update([f for f in live if not f.is_valid]); live.update(g for g in r["geom"] if isinstance(g, bmesh.types.BMFace))
        for v in set(bm.verts) - old:
            v[tag] = 1; flat[v] = None
    for x in (F.xl, F.xr):
        cut(Vector((x, 0, 0)), Vector((1, 0, 0)), [f for f in live if min(abs(v.co.z) for v in f.verts) < .3 * hw])
    cut(Vector((0, 0, 0)), Vector((0, 0, 1)), list(live))
    near = [e for e in {e for f in live for e in f.edges} if len(e.link_faces) == 2 and all(abs(v.co.z) <= eps * 1.01 for v in e.verts)]
    ends = {v for e in near for v in e.verts}
    assert ends, "the lip line does not touch the skin"
    a, b = (min(ends, key=lambda v: abs(v.co.x - x)) for x in (F.xl, F.xr))
    chain = path(near, a, b)
    order = [a]
    for e in chain:
        order.append(e.other_vert(order[-1]))
    pos = [v.co.copy() for v in order]
    bmesh.ops.split_edges(bm, edges=chain)
    # Every inner lip point now exists twice. Faces wind anticlockwise seen from the front, so along the
    # cut from left to right the face above runs with us and the face below runs against us.
    lipverts = [v for v in bm.verts if v[tag] and abs(v.co.x - F.xc) < 1.5 * hw and abs(v.co.z) < hw and abs(v.co.y - front) < 2 * hw]
    at = [{v for v in lipverts if (v.co - p).length < 1e-7} for p in pos]
    up, low = [None] * len(pos), [None] * len(pos)
    for i in range(len(pos) - 1):
        for e in {e for v in at[i] for e in v.link_edges if e.other_vert(v) in at[i + 1]}:
            assert len(e.link_loops) == 1, "the lips did not come apart"
            l = e.link_loops[0]; side = up if l.vert in at[i] else low
            v, w = (l.vert, l.link_loop_next.vert) if side is up else (l.link_loop_next.vert, l.vert)
            assert side[i] in (None, v), "the lip line crosses itself"
            side[i], side[i + 1] = v, w
    up, low = up[1:-1], low[1:-1]
    assert None not in up + low and not set(up) & set(low), "the lips did not come apart"
    for v in flat:
        if v.is_valid:
            v.co.z += F.m(v.co.x)
    for v in up + low:  # copies made by the split
        if v not in flat:
            v.co.z += F.m(v.co.x)
    bm.normal_update()

    # Pocket and teeth, coloured from the atlas, moving with the bone weights of the nearest lip point.
    end = [next(v for v in lipverts if v.is_valid and abs(v.co.x - p.x) < 1e-7 and abs(v.co.y - p.y) < 1e-7) for p in (pos[0], pos[-1])]
    uv = bm.loops.layers.uv.active
    share = {}  # inside points: how much of the lower lip's drop they take
    rows = {}

    def row(name, lips, back, rise, squeeze, take):
        r = []
        for v in [end[0], *lips, end[1]]:
            k = F.lip(v.co.x)
            n = bm.verts.new(Vector((F.xc + (v.co.x - F.xc) * squeeze, v.co.y + back * hw, v.co.z + rise * hw * k)))
            for g, w in v[dl].items():
                n[dl][g] = w
            share[n] = take * k; r.append(n)
        rows[name] = r

    def strip(r, s, spot, view):
        for i in range(len(r) - 1):
            f = bm.faces.new((r[i], r[i + 1], s[i + 1], s[i])); f.smooth = True; f.normal_update()
            if f.normal.dot(view) < 0:
                f.normal_flip()
            for l in f.loops:
                l[uv].uv = spot
    row("roof0", up, 0, 0, 1, 0); row("roof1", up, .35, .35, .95, 0); row("roof2", up, 1.1, .3, .75, 0)
    row("floor0", low, 0, 0, 1, 1); row("floor1", low, .35, -.2, .95, 1); row("floor2", low, 1.1, -.1, .75, .8)
    F_, D_, U_ = Vector((0, -1, 0)), Vector((0, -.2, -1)), Vector((0, -.2, 1))
    strip(rows["roof0"], rows["roof1"], dark, D_); strip(rows["roof1"], rows["roof2"], dark, D_)
    strip(rows["floor0"], rows["floor1"], dark, U_); strip(rows["floor1"], rows["floor2"], dark, U_)
    strip(rows["roof2"], rows["floor2"], dark, F_)
    if off < .3 and lod < 2:
        inner = [v for v in up if abs(v.co.x - F.xc) < .68 * hw]
        keep = end[:]; end[:] = [inner[0], inner[-1]]
        row("t0", inner[1:-1], .3, .3, .95, 0); row("t1", inner[1:-1], .3, -.13, .95, 0); end[:] = keep
        strip(rows["t0"], rows["t1"], light, F_)

    turn = F.hinge(front); lows, ups = set(low), set(up); move = []
    bm.verts.index_update()
    for v in bm.verts:
        if v in share: w = share[v]
        elif v in lows: w = F.lip(v.co.x)
        elif v in ups or v in end or not v[tag]: w = 0.0
        else: w = F.jaw(v.co, front)
        move.append(turn(v.co) * w if w > 1e-4 else None)
    base = [v.co.copy() for v in bm.verts]
    tris = sum(len(f.verts) - 2 for f in bm.faces)
    bm.verts.layers.int.remove(tag)
    MI = o.matrix_world.inverted(); bm.transform(MI); bm.to_mesh(o.data); bm.free()
    o.data.shade_smooth()
    o.shape_key_add(name="Basis"); k = o.shape_key_add(name=KEY); k.value = 0
    for i, d in enumerate(move):
        if d:
            k.data[i].co = MI @ (base[i] + d)
    return tris


def build(src, stem, qa, out):
    F = Face(qa); fresh()
    for d in ("web", "textures"):
        os.makedirs(f"{out}/{d}", exist_ok=True)
    arm, tris, lods = None, [], []
    for n in range(3):
        a, o = load(f"{src}/{stem}_LOD{n}.glb")
        whole = o.data.copy(); line = F.line.copy()
        for nudge in (0, .04, -.04, .08, -.08):  # an odd triangle on the lip line can spoil a cut: move it by a hair
            F.line = line + (0, nudge * F.hw)
            try:
                tris.append(open_mouth(o, F, n)); break
            except AssertionError as e:
                print(f"LOD{n} nudge {nudge}: {e}"); why = e; o.data = whole.copy()
        else:
            raise why
        F.line = line
        if arm:
            assert [b.name for b in a.data.bones] == [b.name for b in arm.data.bones], "the LODs have different skeletons"
            o.parent = arm; next(m for m in o.modifiers if m.type == "ARMATURE").object = arm; bpy.data.objects.remove(a)
        else:
            arm = a
        o.name = o.data.name = f"{stem}_LOD{n}"; lods.append(o)

    def select(obs):
        bpy.ops.object.select_all(action="DESELECT")
        for o in obs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = obs[0]
    for n, o in enumerate(lods):
        for web in (False, True):
            select([o, arm])
            bpy.ops.export_scene.gltf(
                filepath=f"{out}/{'web/' if web else ''}{stem}_LOD{n}.glb", export_format="GLB", use_selection=True, export_yup=True,
                export_apply=False, export_skins=True, export_animations=False, export_morph=True, export_morph_normal=True,
                export_image_format="WEBP" if web else "AUTO", export_draco_mesh_compression_enable=web,
                export_draco_mesh_compression_level=6, export_draco_position_quantization=14,
                export_draco_normal_quantization=10, export_draco_texcoord_quantization=12)
    if os.path.isdir(f"{src}/textures"):
        shutil.copytree(f"{src}/textures", f"{out}/textures", dirs_exist_ok=True)
    mat = lods[0].data.materials[0]
    for node in mat.node_tree.nodes:
        if node.type == "TEX_IMAGE":
            f = next((f for f in os.listdir(f"{out}/textures") for k in ("Color", "Normal", "ORM") if k in node.image.name and k in f), None)
            if not f:  # a character from elsewhere: write its picture out beside the FBX
                f = "".join(c if c.isalnum() or c in "-_" else "_" for c in node.image.name) + ".png"
                node.image.file_format = "PNG"; node.image.save(filepath=f"{out}/textures/{f}")
            if node.image.packed_file:
                node.image.unpack(method="REMOVE")
            node.image.source = "FILE"; node.image.filepath = f"{out}/textures/{f}"
    for o in lods[1:]:
        o.data.materials[0] = mat
    select(lods + [arm])
    bpy.ops.export_scene.fbx(filepath=f"{out}/{stem}.fbx", use_selection=True, apply_unit_scale=True, apply_scale_options="FBX_SCALE_UNITS",
                             axis_forward="-Z", axis_up="Y", add_leaf_bones=False, bake_anim=False, path_mode="RELATIVE",
                             mesh_smooth_type="FACE", use_mesh_modifiers=True)
    json.dump({"tris": tris, "mouth_width_mm": round(2000 * F.hw, 1), "opens_mm": round(1000 * F.open, 1)}, open(f"{out}/talk.json", "w"))
    print("TALK BUILD OK", tris)


def check(src, stem, qa, out):
    F = Face(qa); fail, rep = [], {"files": {}}

    def measure(o):
        """(basis, opened) world positions."""
        k = o.data.shape_keys and o.data.shape_keys.key_blocks.get(KEY)
        if not k:
            return None
        n = len(o.data.vertices); r = []
        for b in (o.data.shape_keys.key_blocks[0], k):
            c = np.empty(n * 3, np.float32); b.data.foreach_get("co", c); c = c.reshape(-1, 3)
            M = np.array(o.matrix_world); r.append(c @ M[:3, :3].T + M[:3, 3])
        return r

    def judge(name, o, old):
        got = measure(o)
        if got is None:
            fail.append(f"{name}: no {KEY}"); return
        p, q = got; d = np.linalg.norm(q - p, axis=1)
        o.data.calc_loop_triangles(); T = [tuple(t.vertices) for t in o.data.loop_triangles]
        new = BVHTree.FromPolygons([Vector(v) for v in p], T); M = old.matrix_world
        moved = max(new.find_nearest(M @ v.co)[3] for v in old.data.vertices)
        t = np.array(T); n0 = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]]); n1 = np.cross(q[t[:, 1]] - q[t[:, 0]], q[t[:, 2]] - q[t[:, 0]])
        big = np.linalg.norm(n0, axis=1) > (.03 * F.hw) ** 2
        flips = int(((n0 * n1).sum(1) < 0)[big].sum())
        uv = o.data.uv_layers[0].data  # lining and teeth take their colour from one point, skin never does
        lining = [max((uv[a].uv - uv[t.loops[0]].uv).length for a in t.loops) < 1e-4 for t in o.data.loop_triangles]
        opened = BVHTree.FromPolygons([Vector(v) for v in q], T); blocked = 0
        for u in np.linspace(-.6, .6, 41):  # look into the open mouth: nothing may hang across it
            x = F.xc + u * F.hw; z = F.m(x); ahead = Vector((0, 1, 0))
            seen = opened.ray_cast(Vector((x, -5, z - .55 * F.open * F.lip(x))), ahead)[2]
            blocked += int(seen is None or not lining[seen])
        if blocked: fail.append(f"{name}: something hangs across the open mouth ({blocked} of 41 looks)")
        folded = float(np.linalg.norm(n0, axis=1)[(n0 * n1).sum(1) < 0].sum() / 2 / F.hw ** 2)
        gap = float(d.max()); stray = float(d[p[:, 2] > F.zc + .5 * F.hw].max(initial=0))
        rep["files"][name] = {"rest_shift_mm": round(moved * 1000, 2), "opens_mm": round(gap * 1000, 1), "flipped": flips, "folded_area": round(folded, 4), "blocked": blocked, "above_mouth_mm": round(stray * 1000, 2)}
        if moved > .0015: fail.append(f"{name}: closed face differs by {moved * 1000:.1f} mm")
        if not .7 * F.open < gap < 1.8 * F.open: fail.append(f"{name}: mouth opens {gap * 1000:.1f} mm, planned {F.open * 1000:.1f}")
        if flips > 6: fail.append(f"{name}: {flips} faces turn inside out")
        if stray > .001: fail.append(f"{name}: face above the mouth moves {stray * 1000:.1f} mm")
    fresh(); olds = [load(f"{src}/{stem}_LOD{n}.glb")[1] for n in range(3)]
    for n in range(3):
        for sub in ("", "web/"):
            name = f"{sub}{stem}_LOD{n}.glb"
            raw = open(f"{out}/{name}", "rb").read(); g = json.loads(raw[20:20 + struct.unpack("<I", raw[12:16])[0]])
            if not any(KEY in m.get("extras", {}).get("targetNames", []) for m in g["meshes"]):
                fail.append(f"{name}: {KEY} is not named in the file")
            if len(g["materials"]) != 1: fail.append(f"{name}: {len(g['materials'])} materials")
            a, o = load(f"{out}/{name}"); judge(name, o, olds[n])
            bpy.data.objects.remove(o); bpy.data.objects.remove(a)
    had = set(bpy.data.objects); bpy.ops.import_scene.fbx(filepath=f"{out}/{stem}.fbx")
    fb = [o for o in bpy.data.objects if o not in had and o.type == "MESH"]
    if len(fb) != 3: fail.append(f"fbx: {len(fb)} meshes")
    bpy.context.view_layer.update()
    for o in fb:
        judge("fbx " + o.name.split(".")[0], o, olds[int(o.name.split("_LOD")[1][0])])
    for n in range(3):  # pictures
        fresh(); a, o = load(f"{out}/{stem}_LOD{n}.glb"); k = o.data.shape_keys.key_blocks[KEY]
        y = min((o.matrix_world @ v.co).y for v in o.data.vertices if abs((o.matrix_world @ v.co).z - F.zc) < F.hw)
        for view, yaw in (("front", 0), ("34", 35)):
            for val in ((0, .5, 1) if n == 0 else (1,)):
                k.value = val; camera(Vector((F.xc, y + F.eye, F.zc + .35 * F.eye)), 4.6 * F.eye, yaw, 400)
                snap(f"{qa}/LOD{n}_{view}_{int(val * 10):02d}.jpg")
    rep["fail"] = fail; json.dump(rep, open(f"{qa}/mouth.json", "w"), indent=1)
    print("CHECK", json.dumps(rep))


def clip(src, out):
    """A 6 s loop: weight shifts, nods and hand gestures. Uses animate.py's skeleton fitting and solver."""
    code = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "animate.py")).read()
    head, mark, _ = code.partition("\nwalk, wd = fit_gait(")
    assert mark, "animate.py changed: talk.py uses everything above its 'walk, wd = fit_gait(' line"
    sys.argv = ["animate.py", "--", src, out]; A = {"__name__": "animate"}; exec(compile(head, "animate.py", "exec"), A)
    rx, ry, rz, sin, hd, H, hang, arm = (A[k] for k in ("rx", "ry", "rz", "sin", "hd", "H", "HANG", "arm"))
    # (start, end) of each gesture as a share of the loop, and beats of the hand within it
    GEST = {"R": ((.04, .40, 3), (.62, .90, 2)), "L": ((.20, .52, 2),)}

    def raised(side, p):
        up = beat = 0.0
        for a, b, n in GEST[side]:
            if a < p < b:
                t = (p - a) / (b - a); up = smooth(t / .3) * smooth((1 - t) / .3); beat = up * math.sin(2 * math.pi * n * t)
        return up, beat

    def talk(P, p):
        P.move = Vector((.014 * H * sin(p, 1), 0, -.006 * H - .0015 * H * sin(p, 2)))
        for s in "LR":
            P.feet[s] = (hd[f"{s}_Foot"], Matrix.Identity(3), Matrix.Identity(3))
        ru, rb = raised("R", p); lu, lb = raised("L", p)
        P.rot["Spine01"] = rz(2.5 * sin(p, 1, .1)) @ rx(1 + sin(p, 2))
        P.rot["Spine02"] = rz(2 * (ru - lu)) @ rx(1.5 * sin(p, 2, .1))
        P.rot["NeckTwist01"] = rx(1.5 * sin(p, 3))
        P.rot["Head"] = rz(5 * sin(p, 1, .3) + 2 * sin(p, 3, .2)) @ ry(2.5 * sin(p, 2, .15)) @ rx(2 * sin(p, 5) + 2 * sin(p, 3, .4) + 1.5 * (rb + lb))
        for s, u, b in (("R", ru, rb), ("L", lu, lb)):
            P.rot[f"{s}_Clavicle"] = ry((1 if s == "R" else -1) * 3 * u)
            P.aim[f"{s}_Upperarm"] = (f"{s}_Forearm", A["arm_dir"](s, hang[s], 2 + 10 * u + 3 * b))
            P.aim[f"{s}_Forearm"] = (f"{s}_Hand", A["arm_dir"](s, hang[s] * .8 * (1 - u) - 8 * u, 16 + 86 * u + 11 * b))
    n = 6 * A["FPS"]; A["key"]("talk", n, talk)
    arm["greenwood_clips"] = json.dumps({"talk": {"seconds": 6.0, "loop": True, "speed_mps": 0.0}})
    for pb in arm.pose.bones:
        pb.matrix_basis = Matrix()
    for o in list(bpy.data.objects):
        if o != arm:
            bpy.data.objects.remove(o)
    bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_animations=True, export_animation_mode="ACTIONS",
                              export_extras=True, export_optimize_animation_size=True, export_yup=True)


{"render": render, "build": build, "check": check, "clip": clip}[MODE](*ARGS)
