"""Multi-angle review renders of a dressed character.
blender -b --factory-startup --python review.py -- <dressed.glb> <out_dir>"""
import bpy, sys, math, os
from mathutils import Vector
args = sys.argv[sys.argv.index("--") + 1:]
src, out = args[:2]
ONLY = args[2] if len(args) > 2 else None  # e.g. "c" renders only the c* shots
os.makedirs(out, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
for ob in bpy.data.objects:
    if ob.type == "MESH" and ob.data.shape_keys:
        for kb in ob.data.shape_keys.key_blocks:
            if kb.name == "Dressed":
                kb.value = 1.0
sc = bpy.context.scene
sc.render.engine = "BLENDER_EEVEE"
sc.render.resolution_x = sc.render.resolution_y = 520
sc.render.film_transparent = False
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True
w.node_tree.nodes["Background"].inputs[0].default_value = (0.55, 0.57, 0.6, 1)
w.node_tree.nodes["Background"].inputs[1].default_value = 0.9
for e, a in ((50, 30), (30, 210)):
    L = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN")); sc.collection.objects.link(L)
    L.data.energy = 3.0; L.rotation_euler = (math.radians(e), 0, math.radians(a))
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam); sc.camera = cam
cam.data.lens = 50
pts = [ob.matrix_world @ v.co for ob in bpy.data.objects if ob.type == "MESH" for v in list(ob.data.vertices)[::7]]
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
bz = sorted((arm.matrix_world @ b.head_local).z for b in arm.data.bones)
foot = [arm.matrix_world @ b.head_local for b in arm.data.bones if "Foot" in b.name or "ToeBase" in b.name]
head = next(arm.matrix_world @ b.tail_local for b in arm.data.bones if b.name == "Head")
zmin = min(p.z for p in foot) - 0.03 * (head.z - min(p.z for p in foot)); Hh = (head.z - zmin) * 1.08
hip = next(arm.matrix_world @ b.head_local for b in arm.data.bones if b.name == "Hip")
cx, cy = hip.x, hip.y

HIDE = os.environ.get("HIDE", "")
for ob in bpy.data.objects:
    if HIDE and ob.type == "MESH" and any(h and h in ob.name for h in HIDE.split(",")):
        ob.hide_render = True


def shot(name, tgt, dist, az, el):
    if ONLY and not name.startswith(ONLY):
        return
    t = Vector(tgt)
    d = Vector((math.cos(math.radians(el)) * math.cos(math.radians(az)),
                math.cos(math.radians(el)) * math.sin(math.radians(az)), math.sin(math.radians(el))))
    cam.location = t + d * dist * Hh
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    sc.render.filepath = os.path.join(out, name + ".png")
    bpy.ops.render.render(write_still=True)

mid = (cx, cy, zmin + 0.5 * Hh)
for i in range(8):
    shot(f"a{i}", mid, 2.4, i * 45, 8)
for i, az in enumerate((0, 90, 180, 270)):
    shot(f"w{i}", (cx, cy, zmin + 0.52 * Hh), 0.75, az, 5)
for i, az in enumerate((30, 150, 270)):
    shot(f"s{i}", (cx, cy, zmin + 0.78 * Hh), 0.7, az, 15)
for i, az in enumerate((20, 110, 200)):
    shot(f"f{i}", (cx, cy, zmin + 0.06 * Hh), 0.6, az, 20)
shot("up", mid, 2.2, 45, -30)
for i, (az, el) in enumerate(((0, -25), (180, -25))):  # crotch / seat, from below
    shot(f"c{i}", (cx, cy, zmin + 0.47 * Hh), 0.4, az, el)
for i, (az, el) in enumerate(((180, 0), (135, 5), (225, 5))):  # seat at eye level from behind
    shot(f"b{i}", (cx, cy, zmin + 0.47 * Hh), 0.5, az, el)
shot("g0", (cx, cy, zmin + 0.05 * Hh), 0.35, 0, 10)  # between the feet, front
shot("g1", (cx, cy, zmin + 0.05 * Hh), 0.35, 180, 10)  # between the feet, back
for i, (az, el) in enumerate(((90, 5), (270, 5), (60, 25), (300, 25), (120, 10), (240, 10))):  # hips and belt gear
    shot(f"h{i}", (cx, cy, zmin + 0.50 * Hh), 0.6, az, el)
for i, (az, el) in enumerate(((90, 0), (270, 0), (0, 10))):  # neck and shoulders: hood/helmet rim
    shot(f"n{i}", (cx, cy, zmin + 0.84 * Hh), 0.45, az, el)
