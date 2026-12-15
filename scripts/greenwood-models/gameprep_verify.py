"""QA render: blender -b -P gameprep_verify.py -- out.png a.glb [b.glb ...]  (front view from +Z, rigs posed, 1.8 m pole)"""
# blender -b -P verify.py -- out.png file.glb [file.glb...]  : lay out side by side, pose rigs, front view from +Z
import bpy, sys, math
from mathutils import Vector
a=sys.argv[sys.argv.index('--')+1:]; out=a[0]
bpy.ops.wm.read_factory_settings(use_empty=True); sc=bpy.context.scene
x=0
for f in a[1:]:
    before=set(sc.objects); bpy.ops.import_scene.gltf(filepath=f); new=[o for o in sc.objects if o not in before]
    roots=[o for o in new if o.parent is None]
    for o in new:
        if o.type=='ARMATURE':
            pb=o.pose.bones
            pb['L_Upperarm'].rotation_mode='XYZ'; pb['L_Upperarm'].rotation_euler=(0,0,math.radians(-50))
            pb['R_Calf'].rotation_mode='XYZ'; pb['R_Calf'].rotation_euler=(math.radians(60),0,0)
    ms=[o for o in new if o.type=='MESH']
    pts=[o.matrix_world@Vector(c) for o in ms for c in o.bound_box]; w=max(p.x for p in pts)-min(p.x for p in pts)
    for r in roots: r.location.x+=x-min(p.x for p in pts)
    x+=w+0.25
# 1.8m reference pole + floor
bpy.ops.mesh.primitive_cylinder_add(radius=0.02,depth=1.8,location=(x,0,0.9))
bpy.ops.mesh.primitive_plane_add(size=50,location=(0,0,0))
cam=bpy.data.objects.new('c',bpy.data.cameras.new('c'));sc.collection.objects.link(cam);sc.camera=cam
cam.data.type='ORTHO';cam.data.ortho_scale=max(x+0.4,2.2)*1.05
cam.location=(x/2,-10,1.0);cam.rotation_euler=(math.radians(90),0,0)
L=bpy.data.objects.new('l',bpy.data.lights.new('l','SUN'));L.data.energy=3;L.rotation_euler=(0.7,0.2,0.4);sc.collection.objects.link(L)
w=bpy.data.worlds.new('w');sc.world=w;w.use_nodes=True;w.node_tree.nodes['Background'].inputs[1].default_value=0.5
sc.render.engine='BLENDER_EEVEE';sc.render.resolution_x=1600;sc.render.resolution_y=int(1600*2.3/ (cam.data.ortho_scale)) if cam.data.ortho_scale>2.3 else 1600
sc.render.filepath=out;bpy.ops.render.render(write_still=True)
