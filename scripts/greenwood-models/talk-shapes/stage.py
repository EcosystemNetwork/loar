import bpy, math
from mathutils import Vector
def light():
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_EEVEE" if "BLENDER_EEVEE" in [e.identifier for e in type(sc.render).bl_rna.properties["engine"].enum_items] else "BLENDER_EEVEE_NEXT"
    sc.eevee.taa_render_samples = 16; sc.view_settings.view_transform = "Standard"
    w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True; b = w.node_tree.nodes.get("Background") or w.node_tree.nodes.new("ShaderNodeBackground")
    b.inputs[0].default_value = (.20, .20, .26, 1); b.inputs[1].default_value = 1.2
    for n, e, r in (("key", 3.2, (55, 0, -35)), ("fill", 1.2, (65, 0, 50)), ("rim", 2.0, (-60, 0, 20))):
        l = bpy.data.lights.new(n, "SUN"); l.energy = e; l.angle = .2; q = bpy.data.objects.new(n, l); q.rotation_euler = [math.radians(a) for a in r]; sc.collection.objects.link(q)
def cam(c, scale, yaw):
    sc = bpy.context.scene; q = sc.camera
    if not q:
        q = sc.camera = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); sc.collection.objects.link(q); q.data.type = "ORTHO"
    a = math.radians(yaw); v = Vector((math.sin(a), -math.cos(a), .03)); q.data.ortho_scale = scale; q.location = c + v * 3; q.rotation_euler = (-v).to_track_quat("-Z", "Y").to_euler()
