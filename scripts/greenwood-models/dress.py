"""Greenwood Outlaws: dress one rigged body in Blender (headless).
blender -b --factory-startup --python scripts/greenwood-models/dress.py -- <rigged.glb> <items_dir> <loadout.json> <out_dir>
Writes out_dir/dressed.glb (body + every piece as its own skinned/bone-parented mesh) and review renders."""
import bpy, bmesh, sys, math, json, os
from mathutils import Vector, Matrix

rigged, items_dir, loadout_path, out = sys.argv[sys.argv.index("--") + 1:][:4]
L = json.load(open(loadout_path))
os.makedirs(out, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=rigged)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
body = next(o for o in bpy.data.objects if o.type == "MESH" and o.parent == arm)
for o in list(bpy.data.objects):
    if o.type == "MESH" and o.parent != arm:
        bpy.data.objects.remove(o)
body.name = "Body"
MW = body.matrix_world
WP = [MW @ v.co for v in body.data.vertices]
ZMIN = min(p.z for p in WP)
H = max(p.z for p in WP) - ZMIN
R = lambda deg, ax: Matrix.Rotation(math.radians(deg), 4, ax)


def bw(name, tail=False):
    b = arm.data.bones[name]
    return arm.matrix_world @ (b.tail_local if tail else b.head_local)


def weights(groups):
    idx = {body.vertex_groups[g].index for g in groups if g in body.vertex_groups}
    return [sum(g.weight for g in v.groups if g.group in idx) for v in body.data.vertices]


def bbox(pts):
    lo = Vector([min(p[i] for p in pts) for i in range(3)])
    hi = Vector([max(p[i] for p in pts) for i in range(3)])
    return lo, hi


def region(groups, thr=0.5, pred=None):
    w = weights(groups)
    return bbox([p for p, x in zip(WP, w) if x > thr and (pred is None or pred(p))])


def apply_mod(ob, m):
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.modifier_apply(modifier=m.name)


def smooth_weights(ob, iters, factor=0.5, limit=4):
    """Laplacian-blend every vertex group over the mesh edges, keep the `limit` strongest
    influences per vertex and normalise them."""
    import numpy as np
    me = ob.data; nv = len(me.vertices); ng = len(ob.vertex_groups)
    if ng == 0 or nv == 0:
        return
    W_ = np.zeros((nv, ng))
    for v in me.vertices:
        for g in v.groups:
            W_[v.index, g.group] = g.weight
    e = np.empty(len(me.edges) * 2, dtype=np.int64); me.edges.foreach_get("vertices", e); e = e.reshape(-1, 2)
    deg = np.bincount(e.ravel(), minlength=nv).astype(float)
    for _ in range(iters):
        acc = np.zeros_like(W_)
        np.add.at(acc, e[:, 0], W_[e[:, 1]]); np.add.at(acc, e[:, 1], W_[e[:, 0]])
        has = deg > 0
        W_[has] = W_[has] * (1 - factor) + acc[has] / deg[has, None] * factor
    if ng > limit:
        cut = np.sort(W_, axis=1)[:, -limit][:, None]
        W_[W_ < cut] = 0.0
    W_ /= np.maximum(W_.sum(axis=1, keepdims=True), 1e-9)
    for gi, g in enumerate(ob.vertex_groups):
        col = W_[:, gi]
        g.remove(list(range(nv)))
        for w_ in np.unique(np.round(col[col > 1e-4], 3)):
            g.add([int(i) for i in np.nonzero(np.abs(np.round(col, 3) - w_) < 1e-9)[0]], float(w_), "REPLACE")


def skin(ob, smooth=0):
    """Copy the body's bone weights onto ob and bind it to the armature."""
    for g in list(ob.vertex_groups):
        ob.vertex_groups.remove(g)
    for m in list(ob.modifiers):
        ob.modifiers.remove(m)
    dt = ob.modifiers.new("w", "DATA_TRANSFER")
    dt.object = body
    dt.use_vert_data = True
    dt.data_types_verts = {"VGROUP_WEIGHTS"}
    dt.vert_mapping = "POLYINTERP_NEAREST"
    dt.layers_vgroup_select_src = "ALL"
    dt.layers_vgroup_select_dst = "NAME"
    with bpy.context.temp_override(object=ob, active_object=ob):
        bpy.ops.object.datalayout_transfer(modifier=dt.name)
    apply_mod(ob, dt)
    if smooth:
        # Nearest-face weights change abruptly wherever the cloth stands off the skin (a friar's
        # trousers, a sleeve's armpit): one vertex follows the thigh, its neighbour the calf, and
        # the bend shows as lumps and a crease across the knee and elbow. Blend them over the
        # garment's own surface, then keep 4 influences for game engines.
        smooth_weights(ob, smooth)
    mw = ob.matrix_world.copy()
    ob.parent = arm
    ob.parent_type = "OBJECT"
    ob.matrix_world = mw
    ob.modifiers.new("Armature", "ARMATURE").object = arm


_SEGS = [(bw(b.name), bw(b.name, True)) for b in arm.data.bones
         if "Twist" not in b.name and b.name not in ("Root", "Hip") and (bw(b.name, True) - bw(b.name)).length > 1e-4]


_TRUNK = [(bw(b.name), bw(b.name, True)) for b in arm.data.bones
          if b.name in ("Waist", "Spine01", "Spine02", "Pelvis", "L_Thigh", "R_Thigh", "L_Calf", "R_Calf")]


def axis_point(p, segs=None):
    best = None
    for a, b in (segs or _SEGS):
        ab = b - a
        t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
        c = a + ab * t
        d = (p - c).length
        if best is None or d < best[0]:
            best = (d, c)
    return best[1]


# Collision layers: (mesh, world matrix) of everything already worn, innermost first.
COLL = [(body.data, MW.copy())]
CLOTH = []  # indices into COLL of the body-derived garments (open shells, normals out)
SOFT = []  # indices into COLL of fitted Tripo garments (tabard, cape, boots)


def _world_bm(me, M):
    b = bmesh.new(); b.from_mesh(me); b.transform(M); b.normal_update()
    return b


def ray_out(bvh, p, reach, segs=None):
    """First surface of bvh met going out from the bone axis through p: (hit, dist from axis, dir, |p - axis|)."""
    c = axis_point(p, segs)
    v = p - c
    r = v.length
    if r < 1e-6:
        return None, 0, v, r
    d = v / r
    hit, nrm, idx, dist = bvh.ray_cast(c, d, r + reach)
    return hit, dist, d, r


def exit_beyond(bvh, p, below, reach):
    """Along the line from the bone axis through p: the first surface at or past |p| - below.
    Returns (dist from axis, r, dir) if the line leaves a volume through that surface
    (so p is inside, or within `below` of the outside), else (None, r, dir)."""
    c = axis_point(p)
    v = p - c
    r = v.length
    if r < 1e-6:
        return None, r, v
    d = v / r
    t0 = max(0.0, r - below)
    hit, nrm, idx, dist = bvh.ray_cast(c + d * t0, d, below + reach)
    if hit is None or d.dot(nrm) <= 0:
        return None, r, d
    return t0 + dist, r, d


def coll_bm(entries=None, no_head=False):
    """Outer envelope of the worn layers: geometry already covered by a later layer is dropped,
    so queries always find the outermost surface. no_head drops the head and hair from the body,
    so a cape or collar lies under long hair instead of ballooning out over it."""
    from mathutils.bvhtree import BVHTree
    entries = entries or COLL
    parts = [_world_bm(me, M) for me, M in entries]
    if no_head and entries[0][0] is body.data:
        hw = weights(["Head", "NeckTwist02"])
        parts[0].verts.ensure_lookup_table()
        bmesh.ops.delete(parts[0], geom=[v for v in parts[0].verts if hw[v.index] > 0.3], context="VERTS")
    for k in range(1, len(parts)):
        bvh = BVHTree.FromBMesh(parts[k])
        for j in range(k):
            kill = [v for v in parts[j].verts if ray_out(bvh, v.co, 0.08 * H)[0] is not None]
            if kill:
                bmesh.ops.delete(parts[j], geom=kill, context="VERTS")
    bm = bmesh.new()
    for b in parts:
        me = bpy.data.meshes.new("_t"); b.to_mesh(me); b.free(); bm.from_mesh(me); bpy.data.meshes.remove(me)
    bm.normal_update()
    return bm


def collider(entries=None):
    bm = coll_bm(entries)
    me = bpy.data.meshes.new("Collider"); bm.to_mesh(me); bm.free()
    old = bpy.data.objects.get("Collider")
    if old:
        bpy.data.objects.remove(old)
    ob = bpy.data.objects.new("Collider", me); bpy.context.collection.objects.link(ob)
    ob.hide_render = True
    return ob


def inside_count(me, M, bvh, margin=0.0, step=1):
    """How many of me's vertices (world matrix M) are under / within margin of the worn layers."""
    n = 0
    vs = me.vertices
    for i in range(0, len(vs), step):
        if exit_beyond(bvh, M @ vs[i].co, max(margin, 0.0005 * H), 0.12 * H)[0] is not None:
            n += 1
    return n


def wrap_out(ob, offset, mode="OUTSIDE", group=None, target=None):
    sw = ob.modifiers.new("wrap", "SHRINKWRAP")
    if group:
        sw.vertex_group = group
    sw.target = target or body
    sw.wrap_method = "NEAREST_SURFACEPOINT"
    sw.wrap_mode = mode
    sw.offset = offset
    apply_mod(ob, sw)


# ── baked fabric for garments cut from the body ──────────────────────────
scn = bpy.context.scene
scn.render.engine = "CYCLES"
scn.cycles.samples = 16
scn.cycles.device = "CPU"


def fabric(ob, name, c1, c2, weave=True, rough=0.85, size=1024):
    me = ob.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    me.uv_layers.new(name="UVMap")
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.01)
    bpy.ops.object.mode_set(mode="OBJECT")
    img = bpy.data.images.new(f"{name}_col", size, size)
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    n = nt.nodes.new
    out_n = n("ShaderNodeOutputMaterial")
    emit = n("ShaderNodeEmission")
    tc = n("ShaderNodeTexCoord")
    noise = n("ShaderNodeTexNoise"); noise.inputs["Scale"].default_value = 3.0; noise.inputs["Detail"].default_value = 6
    ramp = n("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (*c1, 1); ramp.color_ramp.elements[1].color = (*c2, 1)
    ramp.color_ramp.elements[0].position = 0.35; ramp.color_ramp.elements[1].position = 0.65
    nt.links.new(tc.outputs["Object"], noise.inputs["Vector"])
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    col = ramp.outputs["Color"]
    grain = n("ShaderNodeTexNoise"); grain.inputs["Scale"].default_value = 220 if weave else 90
    grain.inputs["Detail"].default_value = 2
    nt.links.new(tc.outputs["Object"], grain.inputs["Vector"])
    mx = n("ShaderNodeMix"); mx.data_type = "RGBA"; mx.blend_type = "OVERLAY"; mx.inputs["Factor"].default_value = 0.35
    nt.links.new(col, mx.inputs["A"]); nt.links.new(grain.outputs["Color"], mx.inputs["B"])
    col = mx.outputs["Result"]
    # no baked AO: on the remeshed cloth it printed as blotches along the UV seams (knees, seat)
    # and it bakes in the rest pose, wrong as soon as the joints bend. The engine shades folds.
    nt.links.new(col, emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_n.inputs["Surface"])
    tex = n("ShaderNodeTexImage"); tex.image = img
    nt.nodes.active = tex
    me.materials.clear(); me.materials.append(m)
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    scn.render.bake.margin = 8
    bpy.ops.object.bake(type="EMIT")
    img.pack()
    # final PBR material
    nt.nodes.clear()
    out_n = n("ShaderNodeOutputMaterial"); p = n("ShaderNodeBsdfPrincipled"); tex = n("ShaderNodeTexImage"); tex.image = img
    p.inputs["Roughness"].default_value = rough
    nt.links.new(tex.outputs["Color"], p.inputs["Base Color"]); nt.links.new(p.outputs["BSDF"], out_n.inputs["Surface"])


def declump(bm, groups, ratio=1.12):
    """Pull in bits that stick out from the limb/torso (drawstring knots, ties)."""
    from statistics import median
    segs = []
    for gname in groups:
        if gname in arm.data.bones and "Twist" not in gname:
            a, b = bw(gname), bw(gname, True)
            if (b - a).length > 1e-4:
                segs.append((gname, a, b))
    inv = MW.inverted()
    info = []
    for v in bm.verts:
        p = MW @ v.co
        best = None
        for gname, a, b in segs:
            ab = b - a
            t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
            c = a + ab * t
            d = (p - c).length
            if best is None or d < best[0]:
                best = (d, gname, t, c, ab)
        d, gname, t, c, ab = best
        u = ab.normalized()
        ref = Vector((1, 0, 0)) if abs(u.x) < 0.9 else Vector((0, 1, 0))
        e1 = (ref - u * ref.dot(u)).normalized(); e2 = u.cross(e1)
        r = p - c
        ang = math.atan2(r.dot(e2), r.dot(e1))
        info.append((v, gname, int(t * 12), int((ang + math.pi) / (2 * math.pi) * 16) % 16, d, c))
    buckets = {}
    for v, gname, tb, ab_, d, c in info:
        buckets.setdefault((gname, tb, ab_), []).append(d)
    n = 0
    for v, gname, tb, ab_, d, c in info:
        near = []
        for k in range(-3, 4):
            near += buckets.get((gname, tb, (ab_ + k) % 16), [])
        m = median(near)
        if d > m * ratio:
            p = MW @ v.co
            v.co = inv @ (c + (p - c).normalized() * m * ratio); n += 1
    print("DECLUMP moved", n)


COVER = set()


def leg_center(side, z):
    """xy of a leg's bone axis at height z (hip joint, knee, ankle), clamped at the ends."""
    pts = [bw(f"{side}_Thigh"), bw(f"{side}_Calf"), bw(f"{side}_Foot")]
    if z >= pts[0].z:
        return pts[0].xy
    for a, b in zip(pts, pts[1:]):
        if b.z <= z <= a.z:
            t = (a.z - z) / max(1e-6, a.z - b.z)
            return a.xy.lerp(b.xy, t)
    return pts[-1].xy


def drape_legs(ob, slope=0.35, nang=72, dz=0.01, ramp=0.06):
    """Cloth hangs: going down a leg, the trouser can narrow only gradually. Below the seat or a
    bulge in the smallclothes it falls straight instead of hugging back in, which is what made
    the crease under the seat."""
    M = ob.matrix_world; inv = M.inverted()
    top = (bw("L_Thigh").z + bw("R_Thigh").z) / 2 + 0.10 * H  # from above the seat, fading in
    knee_z = (bw("L_Calf").z + bw("R_Calf").z) / 2
    cy = (bw("L_Thigh").y + bw("R_Thigh").y) / 2
    info = []
    rmax = {}
    for v in ob.data.vertices:
        p = M @ v.co
        if p.z > top or p.z < knee_z:  # below the knee trousers taper into the boots
            info.append(None); continue
        side = "L" if p.y > cy else "R"
        c = leg_center(side, p.z)
        d = p.xy - c
        r = d.length
        a = int((math.atan2(d.y, d.x) + math.pi) / (2 * math.pi) * nang) % nang
        zb = int((top - p.z) / (dz * H))
        info.append((side, a, zb, r, d))
        k = (side, a, zb)
        rmax[k] = max(rmax.get(k, 0.0), r)
    nz = max((k[2] for k in rmax), default=0) + 1
    allow = {}
    for side in "LR":
        for a in range(nang):
            cur = 0.0
            for zb in range(nz):
                cur = max(rmax.get((side, a, zb), 0.0), cur - slope * dz * H)
                allow[(side, a, zb)] = cur
    pushed = 0
    for v, inf in zip(ob.data.vertices, info):
        if inf is None:
            continue
        side, a, zb, r, d = inf
        want = allow[(side, a, zb)]
        if want > r + 1e-6 and r > 1e-6:
            p = M @ v.co
            # fade in below the top (no step where the drape starts) and out near the line
            # between the legs (no flaps where the two legs meet)
            t = min(1.0, (top - p.z) / (ramp * H))
            f = t * t * (3 - 2 * t) * min(1.0, abs(p.y - cy) / (0.03 * H))
            q = p.xy + d / r * (want - r) * f
            p.x, p.y = q.x, q.y
            v.co = inv @ p; pushed += 1
    ob.data.update()
    print("DRAPE", ob.name, "pushed", pushed)


def body_colors():
    """Per-vertex base colour of the body, sampled from its texture."""
    import numpy as np
    me = body.data
    img = None
    for m in me.materials:
        if m and m.use_nodes:
            for n in m.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image:
                    img = n.image; break
    if img is None:
        return None
    w_, h_ = img.size
    px = np.empty(w_ * h_ * 4, dtype=np.float32); img.pixels.foreach_get(px); px = px.reshape(h_, w_, 4)
    uv = me.uv_layers.active.data
    acc = np.zeros((len(me.vertices), 3)); cnt = np.zeros(len(me.vertices))
    for lp in me.loops:
        u, v = uv[lp.index].uv
        x = min(w_ - 1, max(0, int((u % 1.0) * w_))); y = min(h_ - 1, max(0, int((v % 1.0) * h_)))
        acc[lp.vertex_index] += px[y, x, :3]; cnt[lp.vertex_index] += 1
    return acc / np.maximum(cnt, 1)[:, None]


def smallclothes_upper(zmin):
    """Upper-body vertices painted as cloth (an undershirt: neckline, sleeves), not skin. The shirt
    must cover them whatever their bone weights. Skin colour comes from the hands, always bare;
    head, upper neck and forearms are left out so hair and bare forearms are never swallowed."""
    import numpy as np
    col = body_colors()
    if col is None:
        return set()
    hand = weights(["L_Hand", "R_Hand"])
    skin = np.median(col[[i for i, x in enumerate(hand) if x > 0.8]], axis=0)
    head = weights(["Head"]); top = weights(["NeckTwist02", "Head"])
    fore = weights([f"{s_}_{b}" for s_ in "LR" for b in ("Forearm", "ForearmTwist01", "ForearmTwist02", "Hand")])
    d = np.linalg.norm(col - skin, axis=1)
    out = {i for i in range(len(WP)) if WP[i].z > zmin and d[i] > 0.12 and head[i] < 0.3
           and top[i] < 0.5 and fore[i] < 0.5}
    print("UNDERSHIRT verts", len(out), "skin", skin.round(3))
    return out


def body_garment(name, groups, offset, zmin=None, zmax=None, thr=0.45, hem=0.0, flare=0.0, drape=False,
                 neck_cap=None, extra=(), cuts=()):
    """cuts: (point, normal) planes; everything on the normal side is cut off. Hems (waist, ankle,
    sleeve end, shirt bottom) are cut along planes, not along bone-weight thresholds: a weight cut
    on the voxel hull leaves a saw-tooth hem with skin showing through the notches."""
    from mathutils.kdtree import KDTree
    cuts = list(cuts)
    if zmin is not None:
        cuts.append((Vector((0, 0, zmin)), Vector((0, 0, -1))))
    if zmax is not None:
        cuts.append((Vector((0, 0, zmax)), Vector((0, 0, 1))))
    inside = lambda p, m=0.0: all((p - c).dot(n) <= -m for c, n in cuts)
    wb = weights(groups)
    ob = HULL.copy(); ob.data = HULL.data.copy(); ob.name = name
    ob.hide_render = False
    bpy.context.collection.objects.link(ob)
    kd = KDTree(len(WP))
    for i, p in enumerate(WP):
        kd.insert(p, i)
    kd.balance()
    HM = HULL.matrix_world
    near = [kd.find(HM @ v.co)[1] for v in ob.data.vertices]
    w = [wb[i] for i in near]
    if neck_cap is not None:
        # a collar: neck skin is covered only up to neck_cap; shoulders and sleeves are untouched
        wn = weights(["NeckTwist02", "Head"])
        w = [0.0 if wn[i] > 0.3 and (HM @ v.co).z > neck_cap else x
             for x, i, v in zip(w, near, ob.data.vertices)]
        wb = [0.0 if wn[i] > 0.3 and WP[i].z > neck_cap else x for i, x in enumerate(wb)]
    if extra:  # body vertices the garment must cover whatever their bone weights say
        ex = set(extra)
        # any of the 6 nearest: next to hair, the single nearest body vertex may be a hair one
        w = [1.0 if any(j in ex for _, j, _ in kd.find_n(HM @ v.co, 6)) else x
             for x, v in zip(w, ob.data.vertices)]
        wb = [1.0 if i in ex else x for i, x in enumerate(wb)]
    # skin within 1% of height of a hem stays visible: the hem itself covers it
    COVER.update(i for i, x in enumerate(wb) if x > thr and inside(WP[i], 0.01 * H))
    for m in list(ob.modifiers):
        ob.modifiers.remove(m)
    bm = bmesh.new(); bm.from_mesh(ob.data); bm.verts.ensure_lookup_table()
    # cut generously by weight (one ring of hull faces past the hem planes survives), then cut
    # the hems clean along their planes
    kill = [v for v in bm.verts if not (w[v.index] > thr and inside(MW @ v.co, -0.03 * H))]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    bm.transform(MW)
    for c, n in cuts:
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-6, plane_co=c, plane_no=n, clear_outer=True)
    bm.transform(MW.inverted())
    bm.verts.ensure_lookup_table()
    # glTF splits vertices at UV seams: weld them, or smoothing tears the garment apart
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    # keep only big connected pieces: drops drawstring ties and other dangly bits
    seen, islands = set(), []
    for v0 in bm.verts:
        if v0 in seen:
            continue
        stack, isl = [v0], []
        seen.add(v0)
        while stack:
            v = stack.pop(); isl.append(v)
            for e in v.link_edges:
                o = e.other_vert(v)
                if o not in seen:
                    seen.add(o); stack.append(o)
        islands.append(isl)
    islands.sort(key=len, reverse=True)
    print("ISLANDS", name, [len(i) for i in islands[:8]])
    big = len(islands[0])
    drop = [v for isl in islands if len(isl) < 0.15 * big for v in isl]
    bmesh.ops.delete(bm, geom=drop, context="VERTS")
    # fill small interior holes (weight speckle near ties and knots): the waist, ankle, neck and
    # sleeve openings are far longer than 60 edges and stay open
    holes = bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary
                                            and all(inside(MW @ v.co, 0.01 * H) for v in e.verts)], sides=60)
    if holes["faces"]:
        bmesh.ops.triangulate(bm, faces=holes["faces"])
    print("HOLES filled", name, len(holes["faces"]))
    # drop tiny islands (fingers of weight noise)
    bm.verts.ensure_lookup_table()
    if hem > 0:
        # extrude the lowest boundary loop down + out into a skirt
        edges = [e for e in bm.edges if e.is_boundary and all((MW @ v.co).z < (zmin or 0) + 0.06 * H for v in e.verts)]
        if edges:
            r = bmesh.ops.extrude_edge_only(bm, edges=edges)
            new = [g for g in r["geom"] if isinstance(g, bmesh.types.BMVert)]
            ctr = sum(((MW @ v.co) for v in new), Vector()) / len(new)
            inv = MW.inverted()
            for v in new:
                p = MW @ v.co
                d = Vector((p.x - ctr.x, p.y - ctr.y, 0))
                p2 = p + Vector((0, 0, -hem * H)) + d * flare
                v.co = inv @ p2
    bm.to_mesh(ob.data); bm.free()
    # snap everything but the hem onto the skin, smooth out the linen wrinkles, snap again
    for gname in [g.name for g in ob.vertex_groups]:
        ob.vertex_groups.remove(ob.vertex_groups[gname])
    vg = ob.vertex_groups.new(name="snap")
    lim = (zmin if zmin is not None else -1e9) - 0.002 * H
    vg.add([v.index for v in ob.data.vertices if (MW @ v.co).z >= lim], 1.0, "REPLACE")
    # wrap over the hull plus whatever is already worn. Only push out what is inside: snapping
    # every vertex to the nearest surface point folds the cloth into a line along concave creases
    # (the fold under the seat).
    col = collider([(HULL.data, HULL.matrix_world.copy())] + COLL[1:])
    wrap_out(ob, offset, "OUTSIDE_SURFACE", "snap", target=col)
    for it in range(4):
        sm = ob.modifiers.new("smooth", "SMOOTH"); sm.factor = 1.0; sm.iterations = 10
        apply_mod(ob, sm)
        wrap_out(ob, offset, "OUTSIDE", "snap", target=col)
    if drape:
        drape_legs(ob)
        sm = ob.modifiers.new("smooth", "SMOOTH"); sm.factor = 0.5; sm.iterations = 6
        apply_mod(ob, sm)
    wrap_out(ob, offset * 0.7, "OUTSIDE", target=col)
    # smoothing rounds the hems off their planes: put every open edge back on the plane it was cut on
    bm = bmesh.new(); bm.from_mesh(ob.data); inv = MW.inverted(); flat = 0
    for v in bm.verts:
        if not v.is_boundary or not cuts:
            continue
        p = MW @ v.co
        c, n = min(cuts, key=lambda cn: abs((p - cn[0]).dot(cn[1])))
        dd = (p - c).dot(n)
        if abs(dd) < 0.03 * H:
            v.co = inv @ (p - n * dd); flat += 1
    bm.to_mesh(ob.data); bm.free()
    print("HEMS flattened", name, flat)
    COLL.append((ob.data.copy(), ob.matrix_world.copy()))  # outer surface, normals out
    CLOTH.append(len(COLL) - 1)
    so = ob.modifiers.new("thick", "SOLIDIFY"); so.thickness = 0.003 * H; so.offset = -1
    apply_mod(ob, so)
    skin(ob, smooth=12)
    return ob


# ── Tripo items ───────────────────────────────────────────────────────────
def import_item(item_id):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(items_dir, item_id, "model.glb"))
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    for o in meshes:
        mw = o.matrix_world.copy(); o.parent = None; o.matrix_world = mw
    if len(meshes) > 1:
        with bpy.context.temp_override(selected_editable_objects=meshes, active_object=meshes[0],
                                       object=meshes[0], selected_objects=meshes):
            bpy.ops.object.join()
    ob = meshes[0]
    for o in new:
        if o != ob and o.name in bpy.data.objects:
            bpy.data.objects.remove(o)
    ob.name = item_id
    ob.data.transform(ob.matrix_world); ob.matrix_world = Matrix()
    lo, hi = bbox([v.co for v in ob.data.vertices])
    ob.data.transform(Matrix.Translation(-(lo + hi) / 2))
    return ob, hi - lo


def attach(ob, bone, world):
    ob.parent = arm; ob.parent_type = "BONE"; ob.parent_bone = bone
    ob.matrix_world = world


def fit_box(ob, d, lo, hi, keep_depth=False):
    t = hi - lo
    sx = t.x / d.x
    sy, sz = t.y / d.y, t.z / d.z
    if keep_depth:
        sx = (sy + sz) / 2
    ob.data.transform(Matrix.Diagonal((sx, sy, sz, 1)))
    ob.matrix_world = Matrix.Translation((lo + hi) / 2)


FRONT = 1 if bw("L_ToeBase").x > bw("L_Foot").x else -1
SPINE = ["Waist", "Spine01", "Spine02"]
neck, pelvis, waist = bw("NeckTwist01").z, bw("Pelvis").z, bw("Spine01").z
knee, ankle = bw("L_Calf").z, bw("L_Foot").z
tlo, thi = region(SPINE + ["L_Clavicle", "R_Clavicle"], 0.4)
hlo, hhi = region(["Head"], 0.5)
# Tripo sometimes weights hair/crown to the neck (gw-char-002), so the weight box misses the top of
# the skull and the coif sinks into it. Raise only the top to the highest point above the Head
# joint; widening x/y too scales the coif up until it drapes over the face.
hhi.z = max(hhi.z, max(p.z for p in WP if p.z > bw("Head").z))
made = []
SPRING = []  # cloth chains to add: hanging parts of fitted garments
GEAR = []  # (item, belt point, item centre): rigid gear that swings from the belt
plo, phi = bbox([p for p in WP if abs(p.z - (pelvis - 0.03 * H)) < 0.03 * H])


def cut_armholes(ob):
    """Generated vests and capes often close their armholes with a membrane (a mannequin's
    shoulder baked in) that the fit then balloons around the arm and the sleeve punches through.
    A vest ends at the shoulder joint: cut whatever lies further out to the side."""
    M = ob.matrix_world
    cy = (bw("L_Upperarm").y + bw("R_Upperarm").y) / 2
    reach = max(abs(bw("L_Upperarm").y - cy), abs(bw("R_Upperarm").y - cy)) + 0.015 * H
    bm = bmesh.new(); bm.from_mesh(ob.data)
    kill = [v for v in bm.verts if abs((M @ v.co).y - cy) > reach]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    bm.to_mesh(ob.data); bm.free()
    print("ARMHOLES cut", ob.name, len(kill))


def fit_soft(ob, offset, add=True, cap=0.08, no_head=False):
    """Push a Tripo garment (a closed shell with thickness) out over every layer already worn.
    Each vertex gets the push it needs, pushes are spread over neighbours so both skins of the
    shell move together, and everything moves out from the bone axis. Repeats until clear."""
    from mathutils.bvhtree import BVHTree
    from mathutils.kdtree import KDTree
    bm = coll_bm(no_head=no_head); bvh = BVHTree.FromBMesh(bm); bm.free()
    M = ob.matrix_world.copy(); inv = M.inverted()
    vs = ob.data.vertices
    for rnd in range(4):
        P = [M @ v.co for v in vs]
        need, dirs = [], []
        for p in P:
            ex, r, d = exit_beyond(bvh, p, offset, 0.12 * H)
            n_ = max(0.0, ex + offset - r) if ex is not None else 0.0
            need.append(n_ if n_ <= cap * H else 0.0)
            dirs.append(d)
        kd = KDTree(len(P))
        for i, p in enumerate(P):
            kd.insert(p, i)
        kd.balance()
        mx = [max(need[j] for _, j, _ in kd.find_range(p, 0.02 * H)) for p in P]
        sm = []
        for p in P:
            nb = kd.find_range(p, 0.03 * H)
            sm.append(sum(mx[j] for _, j, _ in nb) / max(1, len(nb)))
        for i, v in enumerate(vs):
            v.co = inv @ (P[i] + dirs[i] * max(sm[i], need[i]))
        ob.data.update()
        print(f"  fit {ob.name} round {rnd}: {sum(1 for x in need if x > 0)} verts pushed, max {max(need) / H:.3f}H")
        if max(need) < 0.002 * H:
            break
    if add:
        COLL.append((ob.data.copy(), ob.matrix_world.copy())); SOFT.append(len(COLL) - 1)
    skin(ob, smooth=6)


def sunk_fraction(ob):
    """Share of a piece's vertices under the body's skin (nearest-surface normal test).
    Catches a piece swallowed by the body, which layer clip counts cannot see."""
    from mathutils.bvhtree import BVHTree
    bm = bmesh.new(); bm.from_mesh(body.data); bm.transform(MW)
    bvh = BVHTree.FromBMesh(bm); bm.free()
    M = ob.matrix_world; vs = ob.data.vertices; step = max(1, len(vs) // 3000); n = k = 0
    for v in (vs[i] for i in range(0, len(vs), step)):
        p = M @ v.co; loc, nrm, _, _ = bvh.find_nearest(p)
        k += 1; n += loc is not None and (p - loc).dot(nrm) < 0
    return n / max(1, k)


def conform(ob, offset, pull=0.05, zmin=None, no_head=False):
    """Pull a fitted Tripo garment in where it stands off the worn layers, so it hugs the body
    instead of hanging like a board. Each vertex moves along the ray to its bone axis by the
    smallest gap in its neighbourhood (both skins of the shell move together, thickness kept)."""
    from mathutils.bvhtree import BVHTree
    from mathutils.kdtree import KDTree
    bm = coll_bm(no_head=no_head); bvh = BVHTree.FromBMesh(bm); bm.free()
    M = ob.matrix_world.copy(); inv = M.inverted()
    vs = ob.data.vertices
    P = [M @ v.co for v in vs]
    gap, dirs = [], []
    for p in P:
        c = axis_point(p); v = p - c; r = v.length
        if r < 1e-6 or (zmin is not None and p.z < zmin):
            gap.append(0.0); dirs.append(Vector()); continue
        d = v / r
        # Outermost surface before the vertex, not the first hit: heads carry inner shells
        # (eyes, mouth) that would pull the garment into the skull (gw-char-002's coif).
        dist, t = None, 0.0
        while t < r:
            hit, nrm, idx, dd = bvh.ray_cast(c + d * t, d, r - t)
            if hit is None:
                break
            dist = t + dd; t = dist + 1e-5 * H
        g = (r - dist - offset) if dist is not None else 0.0
        gap.append(min(max(g, 0.0), pull * H)); dirs.append(d)
    kd = KDTree(len(P))
    for i, p in enumerate(P):
        kd.insert(p, i)
    kd.balance()
    mn = [min(gap[j] for _, j, _ in kd.find_range(p, 0.02 * H)) for p in P]
    n = 0
    for i, v in enumerate(vs):
        nb = kd.find_range(P[i], 0.03 * H)
        g = sum(mn[j] for _, j, _ in nb) / max(1, len(nb))
        if zmin is not None and P[i].z < zmin + 0.04 * H:  # fade out towards the free hem
            g *= max(0.0, (P[i].z - zmin) / (0.04 * H))
        if g > 0.0005 * H:
            v.co = inv @ (P[i] - dirs[i] * g); n += 1
    ob.data.update()
    print(f"CONFORM {ob.name}: {n} verts pulled in, max {max(gap) / H:.3f}H")


def side_mount(ob, d, sgn, ztop, size, margin=0.003):
    """Hang a rigid item from the belt on one side (sgn +1 = +y): it follows the slope of the
    hip/thigh outline, turns its flat (or concave) face to the body, starts half sunk in and
    steps out until it just clears, so it rests on the body instead of floating."""
    s = size / max(d)
    bm = coll_bm(); pts = [v.co.copy() for v in bm.verts]; bm.free()
    cy = (bw("L_Thigh").y + bw("R_Thigh").y) / 2
    hx = (plo.x + phi.x) / 2
    Lz = d.z * s

    def prof(z):
        c = [(p.y - cy) * sgn for p in pts if abs(p.z - z) < 0.012 * H and abs(p.x - hx) < 0.05 * H and (p.y - cy) * sgn > 0]
        return max(c) if c else 0.08 * H
    z0, z1 = ztop - 0.15 * Lz, ztop - 0.85 * Lz
    q0 = Vector((hx, cy + sgn * prof(z0), z0)); q1 = Vector((hx, cy + sgn * prof(z1), z1))
    u = (q1 - q0).normalized()
    n = Vector((0, sgn, 0)); n = (n - u * n.dot(u)).normalized()
    thin = 0 if d.x < d.y else 1; wide = 1 - thin
    co = [v.co for v in ob.data.vertices]
    edge = [c[thin] for c in co if abs(c[wide]) > 0.35 * d[wide]]
    allm = sum(c[thin] for c in co) / len(co)
    em = sum(edge) / len(edge) if edge else allm
    f = Vector((1, 0, 0) if thin == 0 else (0, 1, 0)) * (1 if em >= allm else -1)  # side the rim curls toward
    z = Vector((0, 0, 1))
    Lb = Matrix((f, z.cross(f), z)).transposed()
    a, c = -n, -u
    Wb = Matrix((a, c.cross(a), c)).transposed()
    Rm = (Wb @ Lb.transposed()).to_4x4()
    center = q0 + u * ((z0 - (ztop - Lz / 2)) / max(1e-6, -u.z))
    M = Matrix.Translation(center) @ Rm @ Matrix.Scale(s, 4)
    M = push_clear(ob, M, n, margin * H)
    GEAR.append((ob, M @ Vector((0, 0, d.z / 2)), M @ Vector((0, 0, 0))))
    return M


def push_clear(ob, M, direction, margin):
    """Slide a rigid item along direction until it is clear of every layer."""
    from mathutils.bvhtree import BVHTree
    bm = coll_bm(); bvh = BVHTree.FromBMesh(bm); bm.free()
    step = max(1, len(ob.data.vertices) // 3000)
    tot = len(range(0, len(ob.data.vertices), step))
    d = direction.normalized()
    moved = 0.0
    for k in range(160):
        if inside_count(ob.data, M, bvh, margin, step) <= 0.004 * tot:
            break
        M = Matrix.Translation(d * 0.002 * H) @ M; moved += 0.002
    ob.matrix_world = M
    COLL.append((ob.data, M.copy()))
    print(f"PUSH {ob.name} moved {moved:.3f}H")
    return M


def place(slot, iid):
    ob, d = import_item(iid)
    if slot == "head":
        s = max((hhi - hlo).x / d.x, (hhi - hlo).y / d.y) * 1.12
        top = hhi.z + 0.012 * H
        ob.matrix_world = Matrix.Translation(Vector(((hlo.x + hhi.x) / 2 - 0.005 * H * FRONT, (hlo.y + hhi.y) / 2, top - d.z * s / 2))) @ Matrix.Scale(s, 4)
        ob.data.transform(ob.matrix_world); ob.matrix_world = Matrix()
        # hoods and coifs reach the shoulders: fit them over the shirt like a garment
        placed = ob.data.copy()
        conform(ob, 0.005 * H, pull=0.03)
        fit_soft(ob, 0.005 * H, cap=0.06)
        sunk = sunk_fraction(ob)
        if sunk > 0.05:  # swallowed by the head: keep the plain placement, only push out
            print(f"HEAD fallback {iid}: {sunk:.0%} under the skin after conform")
            old = ob.data; ob.data = placed; bpy.data.meshes.remove(old)
            fit_soft(ob, 0.005 * H, cap=0.06)
            sunk = sunk_fraction(ob)
        print(f"SUNK {iid}: {sunk:.1%}")
        made.append(ob)
        return
    elif slot == "torso":  # front panel/tabard over chest to hip
        lo = Vector(((tlo.x + thi.x) / 2, tlo.y - 0.01 * H, pelvis - 0.12 * H))
        hi = Vector((thi.x + 0.02 * H, thi.y + 0.01 * H, neck - 0.03 * H))
        if FRONT < 0:
            lo.x, hi.x = tlo.x - 0.02 * H, (tlo.x + thi.x) / 2
        fit_box(ob, d, lo, hi)
        cut_armholes(ob)
        ob.data.transform(ob.matrix_world); ob.matrix_world = Matrix()
        conform(ob, 0.008 * H, zmin=pelvis, no_head=True)
        fit_soft(ob, 0.008 * H, no_head=True)
        SPRING.append(dict(ob=ob, root="Spine01", ztop=pelvis + 0.02 * H, nch=3, nseg=2, stiff=0.55, drag=0.35))
    elif slot == "back":  # cape over shoulders, sized from the real torso surface (shoulders included)
        sh_y = max(abs(bw("L_Upperarm").y), abs(bw("R_Upperarm").y)) + 0.03 * H
        cy = (bw("L_Upperarm").y + bw("R_Upperarm").y) / 2
        blo, bhi = bbox([p for p in WP if waist - 0.02 * H < p.z < neck + 0.02 * H and abs(p.y - cy) < sh_y])
        lo = Vector((blo.x - 0.025 * H, blo.y - 0.02 * H, waist - 0.02 * H))
        hi = Vector((bhi.x + 0.025 * H, bhi.y + 0.02 * H, neck + 0.03 * H))
        fit_box(ob, d, lo, hi)
        cut_armholes(ob)
        ob.data.transform(ob.matrix_world); ob.matrix_world = Matrix()
        conform(ob, 0.010 * H, no_head=True)
        fit_soft(ob, 0.010 * H, no_head=True)
        SPRING.append(dict(ob=ob, root="Spine02", ztop=(waist + neck) / 2, nch=3, nseg=2, stiff=0.6, drag=0.4))
    elif slot == "feet":  # one boot, mirrored onto both feet
        for side, sgn in (("R", 1), ("L", -1)):
            o2 = ob if side == "R" else ob.copy()
            if side == "L":
                o2.data = ob.data.copy(); bpy.context.collection.objects.link(o2)
                o2.data.transform(Matrix.Diagonal((1, -1, 1, 1))); o2.data.flip_normals()
                o2.name = iid + "_L"
            cy = (bw("L_Foot").y + bw("R_Foot").y) / 2
            flo, fhi = bbox([p for p in WP if p.z < ankle + 0.03 * H and ((p.y - cy) * (1 if side == "L" else -1)) > 0
                             and (bw(f"{side}_Foot") - p).length < 0.2 * H])
            lo = Vector((flo.x - 0.012 * H, flo.y - 0.012 * H, ZMIN - 0.004 * H))
            hi = Vector((fhi.x + 0.012 * H, fhi.y + 0.012 * H, (knee + ankle) / 2))
            dd = bbox([v.co for v in o2.data.vertices]); dd = dd[1] - dd[0]
            fit_box(o2, dd, lo, hi)
            fit_soft(o2, 0.006 * H, add=False, cap=0.035)  # boots fit the body, not each other
            made.append(o2)
        # if the fitted boots still reach past the line between the feet, slide each one outward
        for o2, sgn in ((made[-2], -1), (made[-1], 1)):  # R then L; L is the +y side
            M = o2.matrix_world
            inner = min(((M @ v.co).y - cy) * sgn for v in o2.data.vertices)
            if inner < 0.003 * H:
                o2.matrix_world = Matrix.Translation((0, sgn * (0.003 * H - inner), 0)) @ M
                print("BOOT slide", o2.name, f"{(0.003 * H - inner) / H:.4f}H")
        for o2 in made[-2:]:
            COLL.append((o2.data.copy(), o2.matrix_world.copy())); SOFT.append(len(COLL) - 1)
        return
    elif slot == "main_hand":  # sheathed at the right hip
        attach(ob, "Pelvis", side_mount(ob, d, -1, pelvis + 0.03 * H, 0.24 * H))
    elif slot == "quiver":  # satchel on the left hip
        attach(ob, "Pelvis", side_mount(ob, d, 1, pelvis + 0.025 * H, 0.16 * H))
    elif slot == "off_hand":  # shield on the back
        s = 0.40 * H / max(d)
        back = Vector(((tlo.x if FRONT > 0 else thi.x), (tlo.y + thi.y) / 2, (waist + neck) / 2 - 0.02 * H))
        M = Matrix.Translation(back) @ R(180, "Z") @ Matrix.Scale(s, 4)
        attach(ob, "Spine02", push_clear(ob, M, Vector((-FRONT, 0, 0)), 0.005 * H))
    elif slot == "ranged":  # crossbow/bow slung diagonally across the back
        s = 0.42 * H / max(d)
        back = Vector(((tlo.x if FRONT > 0 else thi.x), (tlo.y + thi.y) / 2, (waist + neck) / 2))
        M = Matrix.Translation(back) @ R(40, "X") @ R(-90 * FRONT, "Y") @ Matrix.Scale(s, 4)
        attach(ob, "Spine02", push_clear(ob, M, Vector((-FRONT, 0, 0)), 0.005 * H))
    made.append(ob)


TORSO = SPINE + ["L_Clavicle", "R_Clavicle", "L_Upperarm", "R_Upperarm", "L_UpperarmTwist01",
                 "L_UpperarmTwist02", "R_UpperarmTwist01", "R_UpperarmTwist02"]
LEG = ["Root", "Pelvis", "Hip", "Waist", "Spine01"] + [f"{s}_{b}" for s in "LR" for b in
                                    ("Thigh", "ThighTwist01", "ThighTwist02", "Calf", "CalfTwist01", "CalfTwist02")]
FEET = [f"{s}_{b}" for s in "LR" for b in ("Foot", "ToeBase", "Calf", "CalfTwist01", "CalfTwist02")]

# Clothes sit on a smoothed hull of the body, not the raw surface: the bunched smallclothes,
# their leg-hole ridges and the seat cleft would otherwise print through as creases.
VOXEL = 0.010  # hull voxel size, fraction of body height
CLOSE = 0.004  # closing radius: cavities narrower than twice this are filled (0.008 webbed close thighs)


def make_hull():
    hull = body.copy(); hull.data = body.data.copy(); hull.name = "Hull"
    bpy.context.collection.objects.link(hull)
    for m in list(hull.modifiers):
        hull.modifiers.remove(m)
    bm = bmesh.new(); bm.from_mesh(hull.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(hull.data); bm.free()
    # voxel remesh: a clean, even surface. The raw body has folded, overlapping triangles in the
    # bunched smallclothes, and clothes cut from that topology kept the crumples whatever the smoothing.
    def remesh():
        rm = hull.modifiers.new("remesh", "REMESH"); rm.mode = "VOXEL"; rm.voxel_size = VOXEL * H
        rm.adaptivity = 0.0
        apply_mod(hull, rm)

    def grow(d):
        bm = bmesh.new(); bm.from_mesh(hull.data); bm.normal_update()
        for v in bm.verts:
            v.co += v.normal * d
        bm.to_mesh(hull.data); bm.free()

    # morphological closing: grow, remesh (gaps narrower than 2*CLOSE fuse), shrink back.
    # Fills drawstring slots, tie pits, undercuts and the seat cleft; broad shapes are kept.
    remesh()
    if CLOSE > 0:
        grow(CLOSE * H); remesh(); grow(-CLOSE * H)
    hull.data.shade_smooth()
    # the coarse voxel shell fills undercuts (an overhanging smallclothes hem) and swallows thin
    # dangling bits (drawstring ties): cloth falls straight from an edge instead of tucking under it
    shell = hull.copy(); shell.data = hull.data.copy(); shell.name = "Shell"
    bpy.context.collection.objects.link(shell)
    print("HULL verts", len(hull.data.vertices))
    for _ in range(3):
        sm = hull.modifiers.new("smooth", "SMOOTH"); sm.factor = 1.0; sm.iterations = 12
        apply_mod(hull, sm)
        wrap_out(hull, -0.004 * H, "OUTSIDE", target=shell)
    bpy.data.objects.remove(shell)
    hull.hide_render = True
    return hull


HULL = make_hull()

g = L["garments"]
if "trousers" in g:
    o = body_garment("Trousers", LEG, 0.010 * H, zmin=ankle + 0.01 * H, zmax=waist + 0.07 * H, thr=0.3, drape=True)
    fabric(o, "trousers", *[tuple(c) for c in g["trousers"]["colors"]]); made.append(o)
if "shirt" in g:
    # short sleeves end at 80% of the upper arm: a hem on the elbow folds into the bend
    sleeves = [(bw(f"{s_}_Upperarm").lerp(bw(f"{s_}_Forearm"), 0.8),
                (bw(f"{s_}_Forearm") - bw(f"{s_}_Upperarm")).normalized()) for s_ in "LR"]
    o = body_garment("Shirt", TORSO + ["NeckTwist01", "L_Forearm", "R_Forearm"], 0.013 * H,
                     zmin=pelvis - 0.02 * H, zmax=None, cuts=sleeves,
                     neck_cap=bw("NeckTwist01").z + 0.04 * H,  # a collar
                     extra=smallclothes_upper(waist),  # and over any undershirt neckline or sleeve
                     hem=0, flare=0)
    fabric(o, "shirt", *[tuple(c) for c in g["shirt"]["colors"]]); made.append(o)
if "boots" in g:
    o = body_garment("Boots", FEET, 0.012 * H, zmax=(knee + ankle) / 2 + 0.02 * H)
    fabric(o, "boots", *[tuple(c) for c in g["boots"]["colors"]], weave=False, rough=0.55); made.append(o)
ORDER = ["feet", "torso", "back", "head", "main_hand", "quiver", "off_hand", "ranged"]
for slot in sorted(L["items"], key=lambda k: ORDER.index(k) if k in ORDER else 99):
    place(slot, L["items"][slot])


def tuck(gap):
    """Body shape key 'Dressed': covered skin sits just under the innermost layer over it."""
    from mathutils.bvhtree import BVHTree
    bm = bmesh.new()
    for me, M in COLL[1:]:
        t = _world_bm(me, M); tm = bpy.data.meshes.new("_t"); t.to_mesh(tm); t.free(); bm.from_mesh(tm); bpy.data.meshes.remove(tm)
    bvh = BVHTree.FromBMesh(bm); bm.free()
    if not body.data.shape_keys:
        body.shape_key_add(name="Basis")
    sk = body.shape_key_add(name="Dressed")
    inv = MW.inverted(); moved = 0
    bare = weights(["Head", "NeckTwist01", "NeckTwist02", "L_Hand", "R_Hand"])
    arms = weights([b.name for b in arm.data.bones if any(k in b.name for k in ("Clavicle", "Upperarm", "Forearm"))])
    for i, p in enumerate(WP):
        if bare[i] > 0.3:
            continue
        # the trunk fallback is only for trunk/leg skin: from the trunk axis an arm vertex
        # would be pulled across the gap onto the torso
        for segs in ((None, _TRUNK) if arms[i] < 0.2 else (None,)):
            hit, dist, d, r = ray_out(bvh, p, 0.06 * H, segs)
            if hit is not None and r > dist - gap:
                new = axis_point(p, segs) + d * max(dist - gap, 0.3 * dist)
                if (new - p).length > 0.04 * H:
                    continue
                sk.data[i].co = inv @ new; moved += 1
                break
    sk.value = 1.0
    print("TUCK moved", moved)


def hide_covered():
    """Faces of skin fully covered by cloth go to an invisible copy of their material, so bunched
    smallclothes and knots can never poke through. The body stays whole: a game swapping outfits
    just shows those faces again (rigged.glb is the bare body)."""
    from mathutils.bvhtree import BVHTree
    bm = bmesh.new()
    for k in CLOTH + SOFT:
        me, M = COLL[k]
        t = _world_bm(me, M); tm = bpy.data.meshes.new("_t"); t.to_mesh(tm); t.free(); bm.from_mesh(tm); bpy.data.meshes.remove(tm)
    bvh = BVHTree.FromBMesh(bm); bm.free()
    bare = weights(["Head", "NeckTwist02", "L_Hand", "R_Hand"])
    arms = weights([b.name for b in arm.data.bones if any(k in b.name for k in ("Clavicle", "Upperarm", "Forearm"))])
    cov = [False] * len(WP)
    for i, p in enumerate(WP):
        if bare[i] > 0.3:
            continue
        if i in COVER:  # inside the region a shirt or trousers was cut from
            cov[i] = True
            continue
        for segs in ((None, _TRUNK) if arms[i] < 0.2 else (None,)):
            if ray_out(bvh, p, 0.10 * H, segs)[0] is not None:
                cov[i] = True
                break
    me = body.data
    fc = [all(cov[v] for v in f.vertices) for f in me.polygons]
    # erode once: keep skin visible on a margin of faces next to anything uncovered
    for _ in range(1):
        edge = set()
        for f, c in zip(me.polygons, fc):
            if not c:
                edge.update(f.vertices)
        fc = [c and not any(v in edge for v in f.vertices) for f, c in zip(me.polygons, fc)]
    slot = {}
    for f, c in zip(me.polygons, fc):
        if not c:
            continue
        if f.material_index not in slot:
            src = me.materials[f.material_index]
            m = src.copy(); m.name = src.name + "_covered"
            bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
            for l in list(bsdf.inputs["Alpha"].links):
                m.node_tree.links.remove(l)
            bsdf.inputs["Alpha"].default_value = 0.0
            m.surface_render_method = "DITHERED"
            me.materials.append(m); slot[f.material_index] = len(me.materials) - 1
        f.material_index = slot[f.material_index]
    print("HIDE covered faces", sum(fc), "of", len(fc))


tuck(0.006 * H)
hide_covered()

# clip report: each layer against everything inside it
from mathutils.bvhtree import BVHTree
for k in range(1, len(COLL)):
    bm = coll_bm(COLL[:k]); bvh = BVHTree.FromBMesh(bm); bm.free()
    me, M = COLL[k]
    tot = len(me.vertices); stp = max(1, tot // 4000)
    print(f"CLIP layer {k}: {inside_count(me, M, bvh, 0.0005 * H, stp)} of {len(range(0, tot, stp))} sampled verts inside inner layers")
# ── secondary motion: cloth chains and swinging gear ─────────────────────
# Extra bones the game's spring simulation drives (scripts/greenwood-models/spring-bones.js):
# the hanging part of tabards and capes is re-weighted onto chains of bones, and belt gear
# hangs from one bone each. The chains and the body capsules they collide with are written to
# the armature's glTF extras as "greenwood_springs".
def smoothstep(x):
    x = max(0.0, min(1.0, x)); return x * x * (3 - 2 * x)


def build_springs():
    ainv = arm.matrix_world.inverted()
    plans = []
    for sp in SPRING:
        ob = sp["ob"]; Mo = ob.matrix_world
        P = [Mo @ v.co for v in ob.data.vertices]
        hang = [p for p in P if p.z < sp["ztop"]]
        if len(hang) < 50:
            continue
        zb = min(p.z for p in hang)
        ys = sorted(p.y for p in hang)
        cols = [ys[int((c + 0.5) / sp["nch"] * (len(ys) - 1))] for c in range(sp["nch"])]
        zs = [sp["ztop"] - (sp["ztop"] - zb) * k / sp["nseg"] for k in range(sp["nseg"] + 1)]
        chains = []
        for c, y in enumerate(cols):
            joints = []
            for z in zs:
                near = [p for p in hang + P if abs(p.y - y) < 0.03 * H and abs(p.z - z) < 0.03 * H]
                x = sum(p.x for p in near) / len(near) if near else sum(p.x for p in hang) / len(hang)
                joints.append(Vector((x, y, z)))
            names = [f"Cloth_{ob.name[:18]}_{c}_{k}" for k in range(sp["nseg"])]
            chains.append((names, joints))
        plans.append((sp, ob, P, cols, zs, chains))
    gear = []
    for ob, top, ctr in GEAR:
        nm = f"Gear_{ob.name[:20]}"
        tail = top + (ctr - top) * 2 if (ctr - top).length > 1e-4 else top - Vector((0, 0, 0.1 * H))
        gear.append((ob, nm, top, tail))
    if not plans and not gear:
        return
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    arm.hide_set(False); arm.select_set(True); bpy.context.view_layer.objects.active = arm
    if True:
        bpy.ops.object.mode_set(mode="EDIT")
        eb = arm.data.edit_bones
        print("EDIT bones", len(eb))
        for sp, ob, P, cols, zs, chains in plans:
            for names, joints in chains:
                par = eb[sp["root"]]
                for k, nm in enumerate(names):
                    b = eb.new(nm); b.head = ainv @ joints[k]; b.tail = ainv @ joints[k + 1]
                    b.parent = par; b.use_deform = True; par = b
        for ob, nm, top, tail in gear:
            b = eb.new(nm); b.head = ainv @ top; b.tail = ainv @ tail
            b.parent = eb["Pelvis"]; b.use_deform = True
        bpy.ops.object.mode_set(mode="OBJECT")
    meta = {"chains": [], "colliders": []}
    for sp, ob, P, cols, zs, chains in plans:
        nseg = sp["nseg"]; ztop = sp["ztop"]; zb = zs[-1]
        groups = {nm: ob.vertex_groups.get(nm) or ob.vertex_groups.new(name=nm) for names, _ in chains for nm in names}
        idx2name = {g.index: g.name for g in ob.vertex_groups}
        for i, v in enumerate(ob.data.vertices):
            p = P[i]
            f = smoothstep((ztop - p.z) / (0.04 * H))
            if f <= 0:
                continue
            # chain columns: blend the two nearest
            dc = sorted(((abs(p.y - y), c) for c, y in enumerate(cols)))
            if len(dc) > 1:
                d0, c0 = dc[0]; d1, c1 = dc[1]; wc = [(c0, d1 / (d0 + d1 + 1e-9)), (c1, d0 / (d0 + d1 + 1e-9))]
            else:
                wc = [(dc[0][1], 1.0)]
            t = max(0.0, min(nseg - 1e-4, (ztop - p.z) / max(1e-6, ztop - zb) * nseg))
            k = int(t); fr = t - k
            seg = [(k, 1.0)] if (fr >= 0.3 or k == 0) else [(k, 0.5 + fr / 0.6), (k - 1, 0.5 - fr / 0.6)]
            new = {}
            for c, w1 in wc:
                for kk, w2 in seg:
                    nm = chains[c][0][kk]; new[nm] = new.get(nm, 0) + w1 * w2 * f
            old = [(idx2name[g.group], g.weight) for g in v.groups]
            tot = sum(w for _, w in old) or 1
            for nm, w in old:
                ob.vertex_groups[nm].add([i], w / tot * (1 - f), "REPLACE")
            for nm, w in new.items():
                groups[nm].add([i], w, "ADD")
        for names, _ in chains:
            meta["chains"].append({"bones": names, "stiffness": sp["stiff"], "drag": sp["drag"],
                                   "gravity": 0.6, "radius": round(0.012 * H, 4)})
        print("SPRING chains", ob.name, len(chains), "x", nseg)
    for ob, nm, top, tail in gear:
        mw = ob.matrix_world.copy(); ob.parent = arm; ob.parent_type = "BONE"; ob.parent_bone = nm; ob.matrix_world = mw
        meta["chains"].append({"bones": [nm], "stiffness": 0.8, "drag": 0.4, "gravity": 0.8, "radius": round(0.02 * H, 4)})
        print("SPRING gear", ob.name)
    # body capsules the cloth and gear collide with: bone head -> other bone head, radius from the skin
    for a_, b_ in (("Pelvis", "Spine01"), ("Spine01", "Spine02"), ("L_Thigh", "L_Calf"), ("R_Thigh", "R_Calf"),
                   ("L_Calf", "L_Foot"), ("R_Calf", "R_Foot")):
        A, B = bw(a_), bw(b_)
        w = weights([a_] + [g.name for g in body.vertex_groups if g.name.startswith(a_ + "Twist")])
        ds = []
        for p, x in zip(WP, w):
            if x > 0.5:
                ab = B - A; t = max(0.0, min(1.0, (p - A).dot(ab) / ab.length_squared)); ds.append((p - (A + ab * t)).length)
        ds.sort()
        r = ds[len(ds) // 2] * 0.9 if ds else 0.05 * H
        meta["colliders"].append({"a": a_, "b": b_, "r": round(r, 4)})
    arm["greenwood_springs"] = json.dumps(meta)
    print("SPRINGS", len(meta["chains"]), "chains,", len(meta["colliders"]), "colliders")


build_springs()

for nm in ("Collider", "Hull"):
    if bpy.data.objects.get(nm):
        bpy.data.objects.remove(bpy.data.objects[nm])
for m in bpy.data.materials:
    m.use_backface_culling = False

# ── export: all-in-one + each piece ──────────────────────────────────────
for o in list(bpy.data.objects):
    if o.name in ("Cube", "Camera", "Light", "Icosphere") or o.name.startswith("Icosphere"):
        bpy.data.objects.remove(o)
bpy.ops.export_scene.gltf(filepath=os.path.join(out, "dressed.glb"), export_format="GLB", export_skins=True,
                          export_image_format="WEBP", export_extras=True)

# ── screenshots ──────────────────────────────────────────────────────────
scn.render.engine = "BLENDER_EEVEE"
scn.render.resolution_x, scn.render.resolution_y = 700, 900
wd = bpy.data.worlds.new("w"); scn.world = wd; wd.use_nodes = True
wd.node_tree.nodes["Background"].inputs[0].default_value = (0.32, 0.36, 0.3, 1)
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN")); scn.collection.objects.link(sun)
sun.data.energy = 3.5; sun.rotation_euler = (math.radians(45), 0, math.radians(20 if FRONT > 0 else 200))
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); scn.collection.objects.link(cam); scn.camera = cam
cam.data.lens = 60
center = Vector(((tlo.x + thi.x) / 2, 0, ZMIN + H * 0.5))


def shoot(name, ang, zoom=1.0):
    a = math.radians(ang) + (0 if FRONT > 0 else math.pi)
    cam.location = center + Vector((math.cos(a), math.sin(a), 0.06)) * 2.3 * H * zoom
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    scn.render.filepath = os.path.join(out, name)
    bpy.ops.render.render(write_still=True)


for i, ang in enumerate([0, 40, 180]):
    shoot(f"t{i}.png", ang)
# arms down: does everything follow the skeleton?
for side, sgn in (("L", 1), ("R", -1)):
    pb = arm.pose.bones[f"{side}_Upperarm"]
    h = pb.head.copy()
    ax = (arm.matrix_world.inverted().to_3x3() @ Vector((1, 0, 0))).normalized()
    pb.matrix = Matrix.Translation(h) @ Matrix.Rotation(math.radians(-70 * sgn * FRONT), 4, ax) @ Matrix.Translation(-h) @ pb.matrix
bpy.context.view_layer.update()
for i, ang in enumerate([0, 180]):
    shoot(f"p{i}.png", ang)
print("DONE front", FRONT, "pieces", [o.name for o in made])
