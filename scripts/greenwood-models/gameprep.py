"""Make Greenwood models game-ready (Blender 5.2, headless).

  blender -b -P gameprep.py -- <src.glb> <out_dir> <spec.json>

spec.json (written by gameprep_all.py):
  {id, kind: character|item, slot, size_m, axis: height|longest, pivot: feet|bottom|center,
   lods: [tris...], tex: [px per LOD], collision: none|hull|box}

Writes to out_dir:
  <id>_LOD{n}.glb       portable glTF (no compression extensions), Y-up, +Z forward, metres
  web/<id>_LOD{n}.glb   Draco + WebP for browsers (three.js DRACOLoader)
  <id>.fbx              all LODs as <id>_LOD{n} (Unity LODGroup / Unreal LOD import),
                        UCX_<id> collision for props, textures beside it in textures/
  icon.png              512px transparent inventory icon (3/4 view)
  stats.json            measured output: tris per LOD, bbox, file sizes
"""
import bpy, bmesh, sys, json, os, math
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index("--") + 1:]
SRC, OUT, SPEC = argv[0], argv[1], json.load(open(argv[2]))
ID = SPEC["id"]
os.makedirs(os.path.join(OUT, "web"), exist_ok=True)
os.makedirs(os.path.join(OUT, "textures"), exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
scene = bpy.context.scene

meshes = [o for o in scene.objects if o.type == "MESH"]
arm = next((o for o in scene.objects if o.type == "ARMATURE"), None)
# The importer adds a small bone-display shape for rigs; the asset is the big mesh.
meshes.sort(key=lambda o: len(o.data.polygons), reverse=True)
assert meshes and len(meshes[0].data.polygons) > 500, "no asset mesh"
mesh = meshes[0]
for extra in meshes[1:]:
    bpy.data.objects.remove(extra)
roots = [o for o in scene.objects if o.parent is None]


def world_bbox(obs):
    pts = [o.matrix_world @ Vector(c) for o in obs for c in o.bound_box]
    lo = Vector((min(p[i] for p in pts) for i in range(3)))
    hi = Vector((max(p[i] for p in pts) for i in range(3)))
    return lo, hi


def apply_all(obs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


# 1. Orientation. Tripo assets face +X (glTF) = Blender +X; glTF wants +Z forward = Blender -Y.
rot = Matrix.Rotation(math.radians(-90), 4, "Z")
for r in roots:
    r.matrix_world = rot @ r.matrix_world
bpy.context.view_layer.update()

# 2. Scale to real-world metres.
lo, hi = world_bbox([mesh])
dims = hi - lo
measure = dims.z if SPEC["axis"] == "height" else max(dims)
s = SPEC["size_m"] / measure
for r in roots:
    r.matrix_world = Matrix.Scale(s, 4) @ r.matrix_world
bpy.context.view_layer.update()

# 3. Pivot.
lo, hi = world_bbox([mesh])
c = (lo + hi) / 2
off = {"feet": Vector((c.x, c.y, lo.z)), "bottom": Vector((c.x, c.y, lo.z)),
       "center": c}[SPEC["pivot"]]
if SPEC["pivot"] == "feet":  # keep the rig's own root on the floor, centre only in XY
    off = Vector((c.x, c.y, lo.z))
for r in roots:
    r.matrix_world = Matrix.Translation(-off) @ r.matrix_world
bpy.context.view_layer.update()

# Bake transforms into data (armature first, then the skinned mesh).
if arm:
    apply_all([arm])
    bpy.ops.object.select_all(action="DESELECT")
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = mesh
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
else:
    apply_all([mesh])
bpy.context.view_layer.update()
mesh.name = f"{ID}_LOD0"
mesh.data.name = f"{ID}_LOD0"
if arm:
    arm.name = f"{ID}_rig"

# Items: remember Tripo's shading normals. The normal map was baked against them, and welding loses them
# (large flat faces then shade in dark streaks).
shading = None
if not arm:
    shading = mesh.copy(); shading.data = mesh.data.copy(); shading.name = "shading_source"
    scene.collection.objects.link(shading)

# 4. Clean mesh: merge seams that Tripo splits, recalc normals outward.
bm = bmesh.new(); bm.from_mesh(mesh.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bm.to_mesh(mesh.data); bm.free()

# 4b. Grip socket for hand items, found from the mesh's shape along its long axis.
#     The socket's local +Z (Blender) = glTF +Y points from the hand toward the business end.
grip = None
rule = SPEC.get("grip")
if rule:
    vs = [v.co.copy() for v in mesh.data.vertices]
    lo, hi = world_bbox([mesh]); dims = hi - lo
    if rule["mode"] == "shield":
        # Strap at the centre of the back face (front faces -Y in Blender).
        back = [v for v in vs if v.y > hi.y - dims.y * 0.35]
        pos = Vector((sum(v.x for v in back) / len(back), hi.y, (lo.z + hi.z) / 2))
        grip = {"pos": pos, "axis": Vector((0, 0, 1)), "mode": "shield"}
    else:
        ax = max(range(3), key=lambda i: dims[i])
        N = 40
        bins = [[] for _ in range(N)]
        for v in vs:
            bins[min(N - 1, int((v[ax] - lo[ax]) / dims[ax] * N))].append(v)

        def width(b):
            if not b:
                return 0.0
            o = [i for i in range(3) if i != ax]
            return max(max(v[i] for v in b) - min(v[i] for v in b) for i in o)

        w = [width(b) for b in bins]
        q = N // 4
        head_hi = max(w[-q:]) >= max(w[:q])  # the wider end is the head
        if rule["mode"] == "blade":
            # Handle is on the shorter side of the guard (widest slice).
            g = max(range(N), key=lambda i: w[i])
            short_hi = (N - 1 - g) < g
            head_hi = not short_hi
            lo_i, hi_i = (g + 1, N) if short_hi else (0, g)
            t_bin = (lo_i + hi_i) // 2
        else:
            t = rule["t"]  # fraction from the butt toward the head
            t_bin = int((t if head_hi else 1 - t) * (N - 1))
        sl = [v for i in range(max(0, t_bin - 1), min(N, t_bin + 2)) for v in bins[i]]
        if not sl:  # a plain shaft can have no vertices here: cut its edges at that height instead
            cut = lo[ax] + dims[ax] * (t_bin + 0.5) / N
            for e in mesh.data.edges:
                p, r = (vs[i] for i in e.vertices)
                if (p[ax] - cut) * (r[ax] - cut) < 0:
                    sl.append(p.lerp(r, (cut - p[ax]) / (r[ax] - p[ax])))
        pos = sum(sl, Vector()) / len(sl)
        axis = Vector((0, 0, 0)); axis[ax] = 1 if head_hi else -1
        grip = {"pos": pos, "axis": axis, "mode": rule["mode"]}


def tris(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


# 5. LODs by collapse-decimation (keeps UVs and vertex groups/skin weights).
def make_lod(src, target, n):
    o = src.copy(); o.data = src.data.copy()
    scene.collection.objects.link(o)
    o.name = o.data.name = f"{ID}_LOD{n}"
    ratio = min(1.0, target / max(1, tris(src)))
    if ratio < 0.999:
        m = o.modifiers.new("dec", "DECIMATE")
        m.decimate_type = "COLLAPSE"; m.ratio = ratio; m.use_collapse_triangulate = True
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_move_to_index(modifier="dec", index=0)
        bpy.ops.object.modifier_apply(modifier="dec")
    return o


mesh.name = mesh.data.name = f"{ID}_src"
base = make_lod(mesh, SPEC["lods"][0], 0)  # LOD0 may also be reduced
bpy.data.objects.remove(mesh)
lods = [base] + [make_lod(base, t, i) for i, t in enumerate(SPEC["lods"][1:], 1)]

if shading:
    for o in lods:
        m = o.modifiers.new("normals", "DATA_TRANSFER")
        m.object = shading; m.use_loop_data = True; m.data_types_loops = {"CUSTOM_NORMAL"}
        m.loop_mapping = "NEAREST_POLYNOR"  # nearest corner on the same side, so thin cloth keeps its two sides
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True); bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier="normals")
    bpy.data.objects.remove(shading)

# 6. Materials: one material per LOD so each LOD can carry its own texture size.
src_mat = base.data.materials[0]
src_imgs = {n.name: n.image for n in src_mat.node_tree.nodes if n.type == "TEX_IMAGE" and n.image}
for img in src_imgs.values():
    img.pack() if not img.packed_file else None


def lod_material(px, n):
    m = src_mat.copy(); m.name = f"{ID}_M_LOD{n}"
    for node in m.node_tree.nodes:
        if node.type == "TEX_IMAGE" and node.image:
            src = node.image
            im = src.copy(); im.name = f"{ID}_{src.name}_{px}"
            if im.size[0] > px:
                im.scale(px, px)
            im.pack()
            node.image = im
    return m


for i, o in enumerate(lods):
    o.data.materials.clear()
    o.data.materials.append(lod_material(SPEC["tex"][i], i))

# 7. Collision (props): convex hull, Unreal UCX_ naming (Unity: use as MeshCollider).
col = None
if SPEC.get("collision") in ("hull", "box"):
    lo, hi = world_bbox([base])
    bm = bmesh.new()
    if SPEC["collision"] == "box":
        bmesh.ops.create_cube(bm, size=1.0)
        for v in bm.verts:
            v.co = Vector(((v.co.x + .5) * (hi.x - lo.x) + lo.x, (v.co.y + .5) * (hi.y - lo.y) + lo.y,
                           (v.co.z + .5) * (hi.z - lo.z) + lo.z))
    else:
        src = lods[-1]
        for v in src.data.vertices:
            bm.verts.new(v.co)
        bmesh.ops.convex_hull(bm, input=bm.verts)
        loose = [v for v in bm.verts if not v.link_faces]
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
        if len(bm.faces) > 255:  # keep under engine hull limits
            bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(8), verts=bm.verts, edges=bm.edges)
    me = bpy.data.meshes.new(f"UCX_{ID}_LOD0"); bm.to_mesh(me); bm.free()
    col = bpy.data.objects.new(f"UCX_{ID}_LOD0", me)
    scene.collection.objects.link(col)
    col.display_type = "WIRE"


sock = None
if grip:
    sock = bpy.data.objects.new("SOCKET_grip", None)  # Unreal reads SOCKET_ empties as sockets
    sock.empty_display_type = "ARROWS"; sock.empty_display_size = 0.05
    sock.matrix_world = Matrix.Translation(grip["pos"]) @ grip["axis"].to_track_quat("Z", "Y" if abs(grip["axis"].y) < 0.9 else "X").to_matrix().to_4x4()
    scene.collection.objects.link(sock)


def select(obs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]


def export_glb(path, objs, web):
    select(objs + ([arm] if arm else []) + ([sock] if sock else []))
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True,
        export_apply=False, export_skins=bool(arm), export_animations=False,
        export_image_format="WEBP" if web else "JPEG", export_jpeg_quality=90,
        export_draco_mesh_compression_enable=web, export_draco_mesh_compression_level=6,
        export_draco_position_quantization=14, export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12)


stats = {"id": ID, "lods": []}
for i, o in enumerate(lods):
    for web in (False, True):
        p = os.path.join(OUT, "web" if web else "", f"{ID}_LOD{i}.glb")
        export_glb(p, [o], web)
    lo, hi = world_bbox([o])
    stats["lods"].append({"lod": i, "tris": tris(o), "tex": SPEC["tex"][i],
                          "glb_bytes": os.path.getsize(os.path.join(OUT, f"{ID}_LOD{i}.glb")),
                          "web_bytes": os.path.getsize(os.path.join(OUT, "web", f"{ID}_LOD{i}.glb"))})
lo, hi = world_bbox([lods[0]])
stats["bbox_m"] = {"min": [round(v, 4) for v in lo], "max": [round(v, 4) for v in hi],
                   "size": [round(v, 4) for v in (hi - lo)]}

# FBX: all LODs + rig + collision; textures copied out (2K LOD0 set).
# FBX uses the LOD0 material on every LOD (engines mip it down); write its textures out.
fbx_mat = lods[0].data.materials[0]
for node in fbx_mat.node_tree.nodes:
    if node.type == "TEX_IMAGE" and node.image:
        img = node.image
        kind = img.name[len(ID) + 1:].split("_")[0]  # Color / NormalGL / ORM
        img.name = f"{ID}_{kind}"
        ext, fmt = (".png", "PNG") if kind.startswith("Normal") else (".jpg", "JPEG")  # lossless normals only
        img.filepath_raw = os.path.join(OUT, "textures", f"{ID}_{kind}{ext}")
        img.file_format = fmt; img.save()
for o in lods[1:]:
    o.data.materials[0] = fbx_mat
if sock:  # FBX sockets must be children of the mesh
    sock.parent = lods[0]
select(lods + ([col] if col else []) + ([arm] if arm else []) + ([sock] if sock else []))
bpy.ops.export_scene.fbx(
    filepath=os.path.join(OUT, f"{ID}.fbx"), use_selection=True, apply_unit_scale=True,
    apply_scale_options="FBX_SCALE_UNITS", axis_forward="-Z", axis_up="Y",
    add_leaf_bones=False, bake_anim=False, path_mode="RELATIVE", mesh_smooth_type="FACE",
    use_mesh_modifiers=True)
stats["fbx_bytes"] = os.path.getsize(os.path.join(OUT, f"{ID}.fbx"))
if col:
    stats["collision_tris"] = sum(len(p.vertices) - 2 for p in col.data.polygons)
if grip:
    g2 = lambda v: [round(v.x, 4), round(v.z, 4), round(-v.y, 4)]  # Blender -> glTF axes
    stats["grip"] = {"position": g2(grip["pos"]), "axis": g2(grip["axis"]), "method": grip["mode"],
                     "node": "SOCKET_grip"}
if arm:
    stats["bones"] = [b.name for b in arm.data.bones]
    stats["bone_parents"] = {b.name: (b.parent.name if b.parent else None) for b in arm.data.bones}

# 8. Inventory icon: transparent 3/4 view of LOD0, framed to fit.
for o in lods[1:] + ([col] if col else []):
    o.hide_render = True
cam_d = bpy.data.cameras.new("icon"); cam_d.type = "ORTHO"
cam = bpy.data.objects.new("icon", cam_d); scene.collection.objects.link(cam); scene.camera = cam
lo, hi = world_bbox([lods[0]]); ctr = (lo + hi) / 2; size = max(hi - lo)
d = Vector((0.55, -1.0, 0.45)).normalized()  # front-right-above (+Z fwd = Blender -Y)
cam.location = ctr + d * size * 3
cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
cam_d.ortho_scale = size * 1.25
for name, rot_e, e in (("key", (0.8, 0.2, 0.6), 3.5), ("fill", (1.1, 0, -2.2), 1.2), ("rim", (2.4, 0, 3.0), 2.0)):
    L = bpy.data.lights.new(name, "SUN"); L.energy = e
    lo_ = bpy.data.objects.new(name, L); lo_.rotation_euler = rot_e; scene.collection.objects.link(lo_)
w = bpy.data.worlds.new("w"); scene.world = w; w.use_nodes = True
w.node_tree.nodes["Background"].inputs[1].default_value = 0.6
scene.render.engine = "BLENDER_EEVEE"
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = 512
scene.render.image_settings.file_format = "PNG"; scene.render.image_settings.color_mode = "RGBA"
scene.render.filepath = os.path.join(OUT, "icon.png")
bpy.ops.render.render(write_still=True)

json.dump(stats, open(os.path.join(OUT, "stats.json"), "w"), indent=1)
print("GAMEPREP OK", ID, json.dumps(stats["lods"]))
