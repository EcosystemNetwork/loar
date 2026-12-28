"""Hand-made heads often have a mouth cavity, teeth or tongue hidden behind closed lips. talk.py puts its own mouth
there, so take the hidden one out first. Only faces that cannot be seen from the front, right behind the lips, go.

  blender -b --factory-startup --python clean_mouth.py -- <std_dir> <id> <qa_dir>
"""
import bpy, bmesh, json, os, sys
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
STD, ID, QA = sys.argv[sys.argv.index("--") + 1:]
L = np.array(json.load(open(QA + "/face.json"))["line"]); xc = (L[0, 0] + L[-1, 0]) / 2; hw = (L[-1, 0] - L[0, 0]) / 2
zm = lambda x: float(np.interp(x, L[:, 0], L[:, 1])); gone = []
for n in range(3):
    p = f"{STD}/{ID}_LOD{n}.glb"; bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=p, merge_vertices=True)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE"); o = next(o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm)
    bm = bmesh.new(); bm.from_mesh(o.data); bm.transform(o.matrix_world); tree = BVHTree.FromBMesh(bm); ahead = Vector((0, 1, 0))
    front = tree.ray_cast(Vector((xc, -5, zm(xc) - .1 * hw)), ahead)[0].y; dead = []
    for f in bm.faces:
        c = f.calc_center_median()
        if abs(c.x - xc) < 1.15 * hw and abs(c.z - zm(c.x)) < 1.1 * hw and front - .1 * hw < c.y < front + 3 * hw:
            pts = [c] + [c.lerp(v.co, .8) for v in f.verts]  # hidden: at its middle and most corners something else is in front
            back = [q.y - h[0].y if (h := tree.ray_cast(Vector((q.x, -5, q.z)), ahead))[0] else 0 for q in pts]
            if back[0] > .04 * hw and sum(b > .04 * hw for b in back) > len(back) / 2: dead.append(f)
    gone.append(len(dead))
    if not dead: continue
    bmesh.ops.delete(bm, geom=dead, context="FACES"); bm.transform(o.matrix_world.inverted()); bm.to_mesh(o.data); bm.free()
    for x in list(bpy.data.objects):
        if x not in (o, arm): bpy.data.objects.remove(x)
    bpy.ops.object.select_all(action="DESELECT"); o.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
    bpy.ops.export_scene.gltf(filepath=p, export_format="GLB", use_selection=True, export_yup=True, export_skins=True, export_animations=False)
json.dump(gone, open(QA + "/cavity.json", "w")); print("CAVITY", gone)
