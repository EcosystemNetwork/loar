"""Contact renders of every mouth shape: poses.py -- <glb> <qa_dir> <outdir>"""
import bpy, sys, json, math, os
from mathutils import Vector
glb, qa, out = sys.argv[sys.argv.index("--") + 1:]; os.makedirs(out, exist_ok=True)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from shapes import SHAPES
bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=glb)
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE"); o = next(o for o in bpy.data.objects if o.type == "MESH" and o.find_armature() == arm)
K = o.data.shape_keys.key_blocks; f = json.load(open(f"{qa}/face.json")); sc = bpy.context.scene
from stage import light, cam
light(); L = f["line"]; c = Vector(((L[0][0] + L[-1][0]) / 2, 0, L[5][1] + .02))
sc.render.resolution_x = sc.render.resolution_y = 360
P = {**SHAPES, "blink": {"eyeBlinkLeft": 1, "eyeBlinkRight": 1}, "halfblink": {"eyeBlinkLeft": .5, "eyeBlinkRight": .5}}
B = lambda **k: {a + s: v for a, v in k.items() for s in ("Left", "Right")}
if "--moods" in sys.argv or os.environ.get("MOODS"): P = {"rest": {}, "browsup": {"browInnerUp": 1, **B(browOuterUp=1)}, "inner": {"browInnerUp": 1}, "down": B(browDown=1), "smile": B(mouthSmile=1), "frown": B(mouthFrown=1),
  "friendlytalk": {**SHAPES["C"], **B(mouthSmile=.6, browOuterUp=.6), "browInnerUp": .4}, "angrytalk": {**SHAPES["D"], **B(browDown=1, mouthFrown=.4)}, "worriedtalk": {**SHAPES["E"], "browInnerUp": 1, **B(mouthFrown=.4)}}
for yaw in (0, 40):
    cam(c + Vector((0, 0, .02)), .21, yaw)
    for n, w in P.items():
        for k in K[1:]: k.value = w.get(k.name, 0)
        sc.render.filepath = f"{out}/{yaw:02d}_{n}.png"; bpy.ops.render.render(write_still=True)
