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


def skin(ob):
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


def coll_bm(entries=None):
    """Outer envelope of the worn layers: geometry already covered by a later layer is dropped,
    so queries always find the outermost surface."""
    from mathutils.bvhtree import BVHTree
    entries = entries or COLL
    parts = [_world_bm(me, M) for me, M in entries]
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


def collider():
    bm = coll_bm()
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
    ao = n("ShaderNodeAmbientOcclusion"); ao.inputs["Distance"].default_value = 0.04 * H
    mx2 = n("ShaderNodeMix"); mx2.data_type = "RGBA"; mx2.blend_type = "MULTIPLY"; mx2.inputs["Factor"].default_value = 0.65
    nt.links.new(col, mx2.inputs["A"]); nt.links.new(ao.outputs["AO"], mx2.inputs["B"])
    nt.links.new(mx2.outputs["Result"], emit.inputs["Color"])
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


def body_garment(name, groups, offset, zmin=None, zmax=None, thr=0.45, hem=0.0, flare=0.0):
    w = weights(groups)
    ob = body.copy(); ob.data = body.data.copy(); ob.name = name
    bpy.context.collection.objects.link(ob)
    for m in list(ob.modifiers):
        ob.modifiers.remove(m)
    bm = bmesh.new(); bm.from_mesh(ob.data); bm.verts.ensure_lookup_table()
    COVER.update(i for i, x in enumerate(w) if x > thr and (zmin is None or WP[i].z >= zmin) and (zmax is None or WP[i].z <= zmax))
    kill = [v for v in bm.verts if not (w[v.index] > thr and (zmin is None or (MW @ v.co).z >= zmin)
                                        and (zmax is None or (MW @ v.co).z <= zmax))]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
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
    declump(bm, groups, 1.08)
    declump(bm, groups, 1.05)
    bm.to_mesh(ob.data); bm.free()
    # snap everything but the hem onto the skin, smooth out the linen wrinkles, snap again
    for gname in [g.name for g in ob.vertex_groups]:
        ob.vertex_groups.remove(ob.vertex_groups[gname])
    vg = ob.vertex_groups.new(name="snap")
    lim = (zmin if zmin is not None else -1e9) - 0.002 * H
    vg.add([v.index for v in ob.data.vertices if (MW @ v.co).z >= lim], 1.0, "REPLACE")
    col = collider()
    for it in range(3):
        sm = ob.modifiers.new("smooth", "SMOOTH"); sm.factor = 1.0; sm.iterations = 10
        apply_mod(ob, sm)
        wrap_out(ob, offset, "OUTSIDE_SURFACE", "snap", target=col)
    wrap_out(ob, offset * 0.7, "OUTSIDE", target=col)
    COLL.append((ob.data.copy(), ob.matrix_world.copy()))  # outer surface, normals out
    so = ob.modifiers.new("thick", "SOLIDIFY"); so.thickness = 0.003 * H; so.offset = -1
    apply_mod(ob, so)
    skin(ob)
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
made = []
plo, phi = bbox([p for p in WP if abs(p.z - (pelvis - 0.03 * H)) < 0.03 * H])


def fit_soft(ob, offset, add=True):
    """Push a Tripo garment (a closed shell with thickness) out over every layer already worn.
    Each vertex gets the push it needs, pushes are spread over neighbours so both skins of the
    shell move together, and everything moves out from the bone axis. Repeats until clear."""
    from mathutils.bvhtree import BVHTree
    from mathutils.kdtree import KDTree
    bm = coll_bm(); bvh = BVHTree.FromBMesh(bm); bm.free()
    M = ob.matrix_world.copy(); inv = M.inverted()
    vs = ob.data.vertices
    for rnd in range(4):
        P = [M @ v.co for v in vs]
        need, dirs = [], []
        for p in P:
            ex, r, d = exit_beyond(bvh, p, offset, 0.12 * H)
            need.append(min(0.08 * H, max(0.0, ex + offset - r)) if ex is not None else 0.0)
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
        COLL.append((ob.data.copy(), ob.matrix_world.copy()))
    skin(ob)


def push_clear(ob, M, direction, margin):
    """Slide a rigid item along direction until it is clear of every layer."""
    from mathutils.bvhtree import BVHTree
    bm = coll_bm(); bvh = BVHTree.FromBMesh(bm); bm.free()
    step = max(1, len(ob.data.vertices) // 3000)
    tot = len(range(0, len(ob.data.vertices), step))
    d = direction.normalized()
    moved = 0.0
    for k in range(80):
        if inside_count(ob.data, M, bvh, margin, step) <= 0.004 * tot:
            break
        M = Matrix.Translation(d * 0.004 * H) @ M; moved += 0.004
    ob.matrix_world = M
    COLL.append((ob.data, M.copy()))
    print(f"PUSH {ob.name} moved {moved:.3f}H")
    return M


def place(slot, iid):
    ob, d = import_item(iid)
    if slot == "head":
        s = max((hhi - hlo).x / d.x, (hhi - hlo).y / d.y) * 1.12
        top = hhi.z + 0.012 * H
        attach(ob, "Head", Matrix.Translation(Vector(((hlo.x + hhi.x) / 2 - 0.005 * H * FRONT, (hlo.y + hhi.y) / 2, top - d.z * s / 2))) @ Matrix.Scale(s, 4))
    elif slot == "torso":  # front panel/tabard over chest to hip
        lo = Vector(((tlo.x + thi.x) / 2, tlo.y - 0.01 * H, pelvis - 0.12 * H))
        hi = Vector((thi.x + 0.02 * H, thi.y + 0.01 * H, neck - 0.03 * H))
        if FRONT < 0:
            lo.x, hi.x = tlo.x - 0.02 * H, (tlo.x + thi.x) / 2
        fit_box(ob, d, lo, hi)
        fit_soft(ob, 0.008 * H)
    elif slot == "back":  # cape over shoulders, sized from the real torso surface (shoulders included)
        sh_y = max(abs(bw("L_Upperarm").y), abs(bw("R_Upperarm").y)) + 0.03 * H
        cy = (bw("L_Upperarm").y + bw("R_Upperarm").y) / 2
        blo, bhi = bbox([p for p in WP if waist - 0.02 * H < p.z < neck + 0.02 * H and abs(p.y - cy) < sh_y])
        lo = Vector((blo.x - 0.025 * H, blo.y - 0.02 * H, waist - 0.02 * H))
        hi = Vector((bhi.x + 0.025 * H, bhi.y + 0.02 * H, neck + 0.03 * H))
        fit_box(ob, d, lo, hi)
        fit_soft(ob, 0.010 * H)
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
            fit_soft(o2, 0.006 * H, add=False)  # boots fit the body, not each other
            made.append(o2)
        for o2 in made[-2:]:
            COLL.append((o2.data.copy(), o2.matrix_world.copy()))
        return
    elif slot == "main_hand":  # sheathed at the right hip
        s = 0.24 * H / max(d)
        hip = Vector(((plo.x + phi.x) / 2, plo.y - 0.022 * H, pelvis - 0.04 * H))
        M = Matrix.Translation(hip) @ R(-12 * FRONT, "Y") @ Matrix.Scale(s, 4)
        attach(ob, "Pelvis", push_clear(ob, M, Vector((0, -1, 0)), 0.004 * H))
    elif slot == "quiver":  # satchel on the left hip
        s = 0.16 * H / max(d)
        p = Vector(((plo.x + phi.x) / 2, phi.y + 0.03 * H, pelvis - 0.05 * H))
        M = Matrix.Translation(p) @ R(-90 * FRONT, "Z") @ Matrix.Scale(s, 4)
        attach(ob, "Pelvis", push_clear(ob, M, Vector((0, 1, 0)), 0.004 * H))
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

g = L["garments"]
if "trousers" in g:
    o = body_garment("Trousers", LEG, 0.010 * H, zmin=ankle + 0.01 * H, zmax=waist + 0.07 * H, thr=0.3)
    fabric(o, "trousers", *[tuple(c) for c in g["trousers"]["colors"]]); made.append(o)
if "shirt" in g:
    o = body_garment("Shirt", TORSO, 0.013 * H, zmin=pelvis - 0.02 * H, zmax=None,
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
    for i, p in enumerate(WP):
        if bare[i] > 0.3:
            continue
        for segs in (None, _TRUNK):
            hit, dist, d, r = ray_out(bvh, p, 0.06 * H, segs)
            if hit is not None and r > dist - gap:
                sk.data[i].co = inv @ (axis_point(p, segs) + d * max(dist - gap, 0.3 * dist)); moved += 1
                break
    sk.value = 1.0
    print("TUCK moved", moved)


tuck(0.006 * H)

# clip report: each layer against everything inside it
from mathutils.bvhtree import BVHTree
for k in range(1, len(COLL)):
    bm = coll_bm(COLL[:k]); bvh = BVHTree.FromBMesh(bm); bm.free()
    me, M = COLL[k]
    tot = len(me.vertices); stp = max(1, tot // 4000)
    print(f"CLIP layer {k}: {inside_count(me, M, bvh, 0.0005 * H, stp)} of {len(range(0, tot, stp))} sampled verts inside inner layers")
if bpy.data.objects.get("Collider"):
    bpy.data.objects.remove(bpy.data.objects["Collider"])
for m in bpy.data.materials:
    m.use_backface_culling = False

# ── export: all-in-one + each piece ──────────────────────────────────────
bpy.ops.export_scene.gltf(filepath=os.path.join(out, "dressed.glb"), export_format="GLB", export_skins=True,
                          export_image_format="WEBP")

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
