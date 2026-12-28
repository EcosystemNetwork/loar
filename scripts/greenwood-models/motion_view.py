"""Contact sheet or video of clips on a character, on the CPU (Cycles).

  blender -b --factory-startup --python motion_view.py -- <model.glb> <anims.glb> <clip> <out_dir> [every_n_frames] [size_px]
"""
import bpy, sys, math, os
from mathutils import Vector
a = sys.argv[sys.argv.index("--") + 1:]; model, anims, name, out = a[:4]; step = int(a[4]) if len(a) > 4 else 1; px = int(a[5]) if len(a) > 5 else 400
bpy.ops.wm.read_factory_settings(use_empty=True); sc = bpy.context.scene; sc.render.fps = 30
bpy.ops.import_scene.gltf(filepath=model); arm = next(o for o in sc.objects if o.type == "ARMATURE")
for o in list(sc.objects):
    if o.type == "MESH" and o.find_armature() != arm: bpy.data.objects.remove(o)
had = set(sc.objects); bpy.ops.import_scene.gltf(filepath=anims)
for o in [o for o in sc.objects if o not in had]: bpy.data.objects.remove(o)
act = bpy.data.actions[name]; arm.animation_data_create(); arm.animation_data.action = act
if act.slots: arm.animation_data.action_slot = act.slots[0]
bpy.ops.mesh.primitive_plane_add(size=60); m = bpy.data.materials.new("floor"); m.use_nodes = True
nt = m.node_tree; b = nt.nodes["Principled BSDF"]; ch = nt.nodes.new("ShaderNodeTexChecker"); ch.inputs["Scale"].default_value = 60
ch.inputs["Color1"].default_value = (.32, .33, .36, 1); ch.inputs["Color2"].default_value = (.22, .23, .26, 1)
co = nt.nodes.new("ShaderNodeTexCoord"); nt.links.new(co.outputs["Generated"], ch.inputs["Vector"]); nt.links.new(ch.outputs["Color"], b.inputs["Base Color"]); bpy.context.object.data.materials.append(m)
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True; w.node_tree.nodes["Background"].inputs[0].default_value = (.75, .8, .9, 1); w.node_tree.nodes["Background"].inputs[1].default_value = .7
s = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN")); s.data.energy = 3; s.rotation_euler = (math.radians(45), 0, math.radians(35)); sc.collection.objects.link(s)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(cam); sc.camera = cam; cam.data.lens = 45
sc.render.engine = "CYCLES"; sc.cycles.device = "CPU"; sc.cycles.samples = 12; sc.cycles.use_denoising = True; sc.render.threads_mode = "FIXED"; sc.render.threads = 6
sc.render.resolution_x = px; sc.render.resolution_y = int(px * 1.15); sc.render.use_persistent_data = True; os.makedirs(out, exist_ok=True)
hip = arm.pose.bones["Hip"]; k = 0
for f in range(int(act.frame_range[0]), int(act.frame_range[1]) + 1, step):
    sc.frame_set(f); h = arm.matrix_world @ hip.head; look = Vector((h.x, h.y, .92)); cam.location = look + Vector((2.3, -3.6, .55))
    cam.rotation_euler = (look - cam.location).to_track_quat("-Z", "Y").to_euler(); sc.render.filepath = os.path.join(out, f"{k:04d}.png"); bpy.ops.render.render(write_still=True); k += 1
print("VIEW", name, k)
