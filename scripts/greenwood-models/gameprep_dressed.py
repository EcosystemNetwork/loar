"""Make a dressed character (dress.py output) game-ready: one skinned mesh, one atlas, 3 LODs.

  blender -b --factory-startup -P gameprep_dressed.py -- <dressed.glb> <out_dir> <id> <height_m>

Drops body faces hidden under clothes, skins bone-parented gear to its bone (weight 1), decimates
each part to its own budget, packs all part textures into one Color/Normal/ORM atlas, and exports
the same files as gameprep.py: <id>_dressed_LOD{n}.glb, web/, <id>_dressed.fbx, textures/, icon, stats.
"""
import bpy, bmesh, sys, json, os, math
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

SRC, OUT, CID, HEIGHT = sys.argv[sys.argv.index("--") + 1:][:4]
HEIGHT = float(HEIGHT)
ID = f"{CID}_dressed"
ATLAS = [4096, 2048, 1024]
# Triangle budget per part and LOD, matched on the part name; DEFAULT for anything new.
BUDGET = {"Body": (9000, 3500, 1600), "Shirt": (4000, 1500, 800), "Trousers": (4000, 1500, 500),
          "coif": (5000, 1800, 900), "tabard": (5000, 1800, 600), "foot-cloths": (2500, 900, 300),
          "crossbow": (4000, 1500, 500), "shield": (3000, 1000, 350), "quiver": (3000, 1000, 350),
          "dagger": (1500, 500, 150)}
DEFAULT = (3000, 1000, 350)
for d in ("web", "textures"):
    os.makedirs(os.path.join(OUT, d), exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
scene = bpy.context.scene
arm = next(o for o in scene.objects if o.type == "ARMATURE")
for pb in arm.pose.bones:  # rigid gear is placed by the pose, so pose must equal rest
    d = pb.matrix - pb.bone.matrix_local
    assert max(abs(v) for r in d for v in r) < 1e-3, f"{pb.name} is posed"
parts = []
for o in [o for o in scene.objects if o.type == "MESH"]:
    if len(o.data.polygons) > 500 and o.data.materials:
        parts.append(o)
    else:
        bpy.data.objects.remove(o)


def tris(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)


def bbox(o):
    a = np.empty(len(o.data.vertices) * 3); o.data.vertices.foreach_get("co", a)
    a = a.reshape(-1, 3); return a.min(0), a.max(0)


# 1. Everything into world space; bone-parented gear becomes skinned to that bone.
src_tris = sum(tris(o) for o in parts)
for o in parts:
    o.data = o.data.copy()
    bone = o.parent_bone if o.parent_type == "BONE" else None
    mw = o.matrix_world.copy()
    for m in list(o.modifiers):
        o.modifiers.remove(m)
    o.parent = None
    o.matrix_world = Matrix.Identity(4)
    if o.data.shape_keys:  # dress.py's "Dressed" key tucks the skin under the cloth: bake it in
        assert all(abs(k.value - 1) < 1e-3 for k in o.data.shape_keys.key_blocks[1:]), o.name
        o.shape_key_add(name="mix", from_mix=True)
        co = np.empty(len(o.data.vertices) * 3, np.float32)
        o.data.shape_keys.key_blocks["mix"].data.foreach_get("co", co)
        o.shape_key_clear(); o.data.vertices.foreach_set("co", co); o.data.update()
    o.data.transform(mw)
    if mw.determinant() < 0:
        o.data.flip_normals()
    if not o.vertex_groups:
        assert bone, f"{o.name}: no weights and no bone"
        o.vertex_groups.new(name=bone).add(range(len(o.data.vertices)), 1.0, "REPLACE")
    # hidden skin
    cov = [i for i, m in enumerate(o.data.materials) if m.name.split(".")[0].endswith("_covered")]
    bm = bmesh.new(); bm.from_mesh(o.data)
    if cov:
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index in cov], context="FACES")
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(o.data); bm.free()

# 1a. Trousers: solve the weights around the crotch again (see crotch_weights.py).
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import crotch_weights
trousers = next((o for o in parts if o.name.startswith("Trousers")), None)
if trousers:
    crotch_weights.relax(trousers, [o for o in parts if o.name.startswith("Shirt") or "tabard" in o.name], arm)

# 1b. Headgear crown. Fitting stretches the dark inner lining out through the shell, so drop the
#     lining there (never visible when worn), then pull any skull vertex inside the shell.
MARGIN, MAX_PULL = 0.008, 0.05  # in source units (body height = 1)
body = next(o for o in parts if o.name == "Body")
base = arm.matrix_world @ arm.data.bones["Head"].head_local


def weighted(o, group):
    g = o.vertex_groups.get(group)
    return [v for v in o.data.vertices if g and any(x.group == g.index and x.weight > .5 for x in v.groups)]


def face_brightness(o):
    img = next(n.image for n in o.data.materials[0].node_tree.nodes
               if n.type == "TEX_IMAGE" and n.image and not n.image.name.startswith(("Normal", "ORM")))
    w, h = img.size
    px = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(h, w, 4)
    uv = o.data.uv_layers[0].data
    out = []
    for p in o.data.polygons:
        u = sum((uv[l].uv for l in p.loop_indices), Vector((0, 0))) / len(p.loop_indices)
        out.append(px[min(h - 1, max(0, int(u.y * h))), min(w - 1, max(0, int(u.x * w))), :3].max())
    return out


skull = weighted(body, "Head")
top = max(v.co.z for v in skull)
c = Vector((base.x, base.y, (base.z + top) / 2))
lining = tucked = 0
for hat in [o for o in parts if o is not body]:
    if len(weighted(hat, "Head")) < len(hat.data.vertices) / 2:
        continue
    lum = face_brightness(hat)
    dead = {p.index for p in hat.data.polygons
            if p.center.z > c.z + .35 * (top - c.z) and lum[p.index] < .3
            and p.normal.dot((p.center - c).normalized()) < -.2}
    bm = bmesh.new(); bm.from_mesh(hat.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.index in dead], context="FACES")
    bm.to_mesh(hat.data); bm.free(); lining += len(dead)
    tree = BVHTree.FromPolygons([v.co for v in hat.data.vertices], [p.vertices for p in hat.data.polygons])
    for v in skull:
        d = v.co - c; r = d.length
        if d.z < 0:  # only the crown: the jaw and neck sit in the opening
            continue
        hit = tree.ray_cast(c, d.normalized())[3]
        if hit is not None and hit - MARGIN < r < hit + MAX_PULL:
            v.co = c + d * ((hit - MARGIN) / r); tucked += 1
print("lining", lining, "tucked", tucked)

# 2. Face +Z (glTF), real height, feet on the floor. The scale comes from the full body, as for
#    the undressed asset, so the bare and dressed versions line up.
rig_mw = arm.matrix_world.copy()
import struct
raw = open(SRC, "rb").read(); g = json.loads(raw[20:20 + struct.unpack("<I", raw[12:16])[0]])
body_mesh = next(m for m in g["meshes"] for n in g["nodes"] if n.get("name") == "Body" and g["meshes"][n["mesh"]] is m)
acc = [g["accessors"][p["attributes"]["POSITION"]] for p in body_mesh["primitives"]]
lo = [min(a["min"][i] for a in acc) for i in range(3)]; hi = [max(a["max"][i] for a in acc) for i in range(3)]
s = HEIGHT / (hi[1] - lo[1])
centre = Vector(((lo[0] + hi[0]) / 2, -(lo[2] + hi[2]) / 2, lo[1]))  # glTF -> Blender axes
M = Matrix.Rotation(math.radians(-90), 4, "Z") @ Matrix.Scale(s, 4) @ Matrix.Translation(-centre)
for o in parts:
    o.data.transform(M)
arm.matrix_world = M @ rig_mw
bpy.ops.object.select_all(action="DESELECT")
arm.select_set(True); bpy.context.view_layer.objects.active = arm
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
arm.name = f"{ID}_rig"


# 3. Atlas: body gets a 2x2 block of the 4x4 grid, every other texture set one cell.
def images(mat):
    out = {}
    for n in mat.node_tree.nodes:
        if n.type == "TEX_IMAGE" and n.image:
            k = n.image.name
            out["Normal" if k.startswith("Normal") else "ORM" if k.startswith("ORM") else "Color"] = n.image
    return out


cells = [(x, y) for y in range(4) for x in range(4) if not (x < 2 and y < 2)]
tiles, sets = {}, {}
PAD = 0.006  # UV inset inside a cell, so mips do not bleed between parts
for o in sorted(parts, key=lambda o: o.name != "Body"):
    used = {p.material_index for p in o.data.polygons}
    assert len(used) == 1, f"{o.name}: {len(used)} materials left"
    im = images(o.data.materials[used.pop()]); key = im["Color"].name
    if key not in tiles:
        tiles[key] = (0, 0, 2) if o.name == "Body" else (*cells.pop(0), 1)
        sets[key] = im
    x, y, n = tiles[key]
    uvl = o.data.uv_layers[0]; uv = np.empty(len(uvl.data) * 2, np.float32); uvl.data.foreach_get("uv", uv)
    assert uv.min() > -0.01 and uv.max() < 1.01, f"{o.name}: tiling UVs {uv.min():.2f}..{uv.max():.2f}"
    uv = np.clip(uv, 0, 1).reshape(-1, 2) * (1 - 2 * PAD) + PAD
    uv = (uv * n + (x, y)) / 4
    uvl.data.foreach_set("uv", uv.astype(np.float32).ravel()); uvl.name = "UVMap"
    for extra in list(o.data.uv_layers)[1:]:
        o.data.uv_layers.remove(extra)


for key, im in sets.items():  # generated cloth has a black background; fill it so seams never show it
    if key.startswith(("shirt_col", "trousers_col")):
        img = im["Color"]; w, h = img.size
        a = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(a); a = a.reshape(-1, 4)
        empty = a[:, :3].max(1) < 0.12
        a[empty, :3] = np.median(a[~empty, :3], axis=0)
        img.pixels.foreach_set(a.ravel()); img.update(); img.pack()  # copy() reads the packed data


def atlas(kind, px):
    fill = {"Color": (.5, .5, .5, 1), "Normal": (.5, .5, 1, 1), "ORM": (1, .85, 0, 1)}[kind]
    buf = np.empty((px, px, 4), np.float32); buf[:] = fill
    for key, (x, y, n) in tiles.items():
        im = sets[key].get(kind)
        if not im:
            continue
        w = px // 4 * n; p = int(round(w * PAD)); inner = w - 2 * p
        c = im.copy(); c.scale(inner, inner)
        a = np.empty(inner * inner * 4, np.float32); c.pixels.foreach_get(a); bpy.data.images.remove(c)
        a = np.pad(a.reshape(inner, inner, 4), ((p, p), (p, p), (0, 0)), "edge")
        a[..., 3] = 1
        X, Y = x * px // 4, y * px // 4
        buf[Y:Y + w, X:X + w] = a
    img = bpy.data.images.new(f"{ID}_{kind}_{px}", px, px, alpha=False)
    img.colorspace_settings.name = "sRGB" if kind == "Color" else "Non-Color"
    img.pixels.foreach_set(buf.ravel()); img.update(); img.pack()
    return img


def material(n):
    m = bpy.data.materials.new(f"{ID}_M_LOD{n}"); m.use_nodes = True; m.use_backface_culling = False
    nt = m.node_tree; b = next(x for x in nt.nodes if x.type == "BSDF_PRINCIPLED")
    tex = {}
    for k in ("Color", "Normal", "ORM"):
        tex[k] = nt.nodes.new("ShaderNodeTexImage"); tex[k].image = atlas(k, ATLAS[n])
    nt.links.new(tex["Color"].outputs[0], b.inputs["Base Color"])
    nm = nt.nodes.new("ShaderNodeNormalMap"); nt.links.new(tex["Normal"].outputs[0], nm.inputs["Color"])
    nt.links.new(nm.outputs[0], b.inputs["Normal"])
    sep = nt.nodes.new("ShaderNodeSeparateColor"); nt.links.new(tex["ORM"].outputs[0], sep.inputs[0])
    nt.links.new(sep.outputs["Green"], b.inputs["Roughness"]); nt.links.new(sep.outputs["Blue"], b.inputs["Metallic"])
    return m


# 4. LODs: decimate each part, then join into one mesh.
def budget(name):
    return next((v for k, v in BUDGET.items() if k in name), DEFAULT)


def make_lod(n):
    obs = []
    for src in parts:
        o = src.copy(); o.data = src.data.copy(); scene.collection.objects.link(o)
        r = budget(src.name)[n] / tris(o)
        if r < 0.999:
            m = o.modifiers.new("dec", "DECIMATE"); m.ratio = r; m.use_collapse_triangulate = True
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier="dec")
        o.data.materials.clear()
        for p in o.data.polygons:
            p.material_index = 0
        obs.append(o)
    select(obs); bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = o.data.name = f"{ID}_LOD{n}"
    o.data.materials.clear(); o.data.materials.append(material(n))
    o.data.shade_smooth()
    bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    o.parent = arm
    o.modifiers.new("Armature", "ARMATURE").object = arm
    return o


def select(obs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]


lods = [make_lod(n) for n in range(3)]
for o in parts:
    bpy.data.objects.remove(o)

stats = {"id": ID, "character": CID, "source_tris": src_tris, "parts": len(tiles), "lods": []}
for i, o in enumerate(lods):
    sizes = []
    for web in (False, True):
        p = os.path.join(OUT, "web" if web else "", f"{ID}_LOD{i}.glb")
        select([o, arm])
        bpy.ops.export_scene.gltf(
            filepath=p, export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
            export_skins=True, export_animations=False, export_image_format="WEBP" if web else "JPEG",
            export_jpeg_quality=90, export_draco_mesh_compression_enable=web,
            export_draco_mesh_compression_level=6, export_draco_position_quantization=14,
            export_draco_normal_quantization=10, export_draco_texcoord_quantization=12)
        sizes.append(os.path.getsize(p))
    stats["lods"].append({"lod": i, "tris": tris(o), "tex": ATLAS[i], "glb_bytes": sizes[0], "web_bytes": sizes[1]})
a, b = bbox(lods[0])
stats["bbox_m"] = {"min": a.round(4).tolist(), "max": b.round(4).tolist(), "size": (b - a).round(4).tolist()}
stats["bones"] = [x.name for x in arm.data.bones]

# 5. FBX: all LODs share the LOD0 atlas, written beside it.
mat = lods[0].data.materials[0]
for node in mat.node_tree.nodes:
    if node.type == "TEX_IMAGE":
        kind = node.image.name[len(ID) + 1:].split("_")[0]
        ext, fmt = (".png", "PNG") if kind == "Normal" else (".jpg", "JPEG")
        node.image.filepath_raw = os.path.join(OUT, "textures", f"{ID}_{kind}{ext}")
        node.image.file_format = fmt; node.image.save()
for o in lods[1:]:
    o.data.materials[0] = mat
select(lods + [arm])
bpy.ops.export_scene.fbx(
    filepath=os.path.join(OUT, f"{ID}.fbx"), use_selection=True, apply_unit_scale=True,
    apply_scale_options="FBX_SCALE_UNITS", axis_forward="-Z", axis_up="Y", add_leaf_bones=False,
    bake_anim=False, path_mode="RELATIVE", mesh_smooth_type="FACE", use_mesh_modifiers=True)
stats["fbx_bytes"] = os.path.getsize(os.path.join(OUT, f"{ID}.fbx"))
json.dump(stats, open(os.path.join(OUT, "stats.json"), "w"), indent=1)
print("GAMEPREP OK", ID, json.dumps(stats["lods"]))
